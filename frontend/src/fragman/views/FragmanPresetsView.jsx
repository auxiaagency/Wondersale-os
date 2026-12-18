import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  FlaskConical,
  Plus,
  Trash2,
  Edit3,
  Play,
  AlertTriangle,
  CheckCircle2,
  X,
  Store,
  Archive,
} from 'lucide-react';
import {
  fetchFragmanPresets,
  createFragmanPreset,
  updateFragmanPreset,
  deleteFragmanPreset,
  fetchFragmanRawMaterials,
  produceFragmanBatch,
} from '../api/fragmanApi';

const STANDARD_BOTTLE_SIZES = [10, 20, 30, 50, 100];

export default function FragmanPresetsView({ refreshTick, onUpdated }) {
  const [presets, setPresets] = useState([]);
  const [rawMaterials, setRawMaterials] = useState([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState(null);

  // Create/Edit Preset Modal
  const [presetModalOpen, setPresetModalOpen] = useState(false);
  const [editingPreset, setEditingPreset] = useState(null);
  const [presetForm, setPresetForm] = useState({
    name: '',
    concentration_label: 'EDP',
    description: '',
    ingredients: [{ raw_material: '', percentage: '' }],
  });

  // Smart Bottle-Size Pricing State (10ml, 20ml, 30ml, 50ml, 100ml + custom sizes)
  const [bottleSizes, setBottleSizes] = useState(STANDARD_BOTTLE_SIZES);
  const [selectedRawBottleId, setSelectedRawBottleId] = useState('');
  const [newBottleSize, setNewBottleSize] = useState('');
  const [bottlePrices, setBottlePrices] = useState({}); // { '10': '100', '20': '200', ... }
  const [bottlePackaging, setBottlePackaging] = useState({}); // { '10': rmId, ... }
  const [autoCalcActive, setAutoCalcActive] = useState(true);
  const [anchorSize, setAnchorSize] = useState(null);

  // Produce Bulk Batch Modal (in ml)
  const [producePreset, setProducePreset] = useState(null);
  const [volumeMl, setVolumeMl] = useState('500');
  const [produceLocation, setProduceLocation] = useState('store');
  const [produceNotes, setProduceNotes] = useState('');
  const [producing, setProducing] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [pr, rms] = await Promise.all([
        fetchFragmanPresets(),
        fetchFragmanRawMaterials(),
      ]);
      setPresets(Array.isArray(pr) ? pr : pr?.results || []);
      setRawMaterials(Array.isArray(rms) ? rms : rms?.results || []);
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData, refreshTick]);

  const totalPct = useMemo(
    () => presetForm.ingredients.reduce((acc, row) => acc + (parseFloat(row.percentage) || 0), 0),
    [presetForm.ingredients]
  );

  const rmMap = useMemo(() => new Map(rawMaterials.map((r) => [String(r.id), r])), [rawMaterials]);

  const formulaCostPerMl = useMemo(() => {
    return presetForm.ingredients.reduce((acc, row) => {
      const rm = rmMap.get(String(row.raw_material));
      if (!rm) return acc;
      return acc + ((parseFloat(row.percentage) || 0) / 100) * parseFloat(rm.cost_per_unit || 0);
    }, 0);
  }, [presetForm.ingredients, rmMap]);

  const openCreatePreset = () => {
    setEditingPreset(null);
    const defaultOil = rawMaterials.find((r) => r.material_type === 'oil');
    const defaultAlc = rawMaterials.find((r) => r.material_type === 'alcohol');
    setPresetForm({
      name: '',
      concentration_label: 'EDP',
      description: '',
      ingredients: [
        { raw_material: defaultOil ? String(defaultOil.id) : '', percentage: '15' },
        { raw_material: defaultAlc ? String(defaultAlc.id) : '', percentage: '85' },
      ],
    });
    const emptyPrices = {};
    const emptyPkg = {};
    STANDARD_BOTTLE_SIZES.forEach((sz) => {
      emptyPrices[String(sz)] = '';
      const matchedBottle = rawMaterials.find(
        (r) => r.material_type === 'packaging' && Number(r.capacity_ml) === sz
      );
      emptyPkg[String(sz)] = matchedBottle ? String(matchedBottle.id) : '';
    });
    setBottleSizes(STANDARD_BOTTLE_SIZES);
    setSelectedRawBottleId('');
    setNewBottleSize('');
    setBottlePrices(emptyPrices);
    setBottlePackaging(emptyPkg);
    setAutoCalcActive(true);
    setAnchorSize(null);
    setPresetModalOpen(true);
  };

  const openEditPreset = (p) => {
    setEditingPreset(p);
    setPresetForm({
      name: p.name,
      concentration_label: p.concentration_label || 'EDP',
      description: p.description || '',
      ingredients: (p.ingredients || []).map((ing) => ({
        raw_material: String(ing.raw_material),
        percentage: String(ing.percentage),
      })),
    });
    const mergedSizes = new Set(STANDARD_BOTTLE_SIZES);
    (p.bottle_prices || []).forEach((bp) => mergedSizes.add(Number(bp.bottle_size_ml)));
    const sortedSizes = Array.from(mergedSizes).sort((a, b) => a - b);
    const loadedPrices = {};
    const loadedPkg = {};
    sortedSizes.forEach((sz) => {
      loadedPrices[String(sz)] = '';
      loadedPkg[String(sz)] = '';
    });
    (p.bottle_prices || []).forEach((bp) => {
      const key = String(Number(bp.bottle_size_ml));
      loadedPrices[key] = String(Number(bp.selling_price));
      loadedPkg[key] = bp.packaging_material ? String(bp.packaging_material) : '';
    });
    setBottleSizes(sortedSizes);
    setNewBottleSize('');
    setBottlePrices(loadedPrices);
    setBottlePackaging(loadedPkg);
    setAutoCalcActive(false); // Custom mode for existing presets so saved discounts aren't overwritten
    setAnchorSize(null);
    setPresetModalOpen(true);
  };

  const handleAddBottleFromRaw = () => {
    let sz = parseFloat(newBottleSize);
    let pkgId = '';
    if (selectedRawBottleId) {
      const rm = rmMap.get(String(selectedRawBottleId));
      if (rm) {
        pkgId = String(rm.id);
        sz = rm.capacity_ml ? Number(rm.capacity_ml) : parseFloat((rm.name.match(/(\d+(?:\.\d+)?)\s*ml/i) || [])[1] || newBottleSize);
      }
    }
    if (!sz || isNaN(sz) || sz <= 0) return;
    const key = String(sz);
    if (!bottleSizes.includes(sz)) {
      const nextSizes = [...bottleSizes, sz].sort((a, b) => a - b);
      setBottleSizes(nextSizes);
      if (autoCalcActive && anchorSize && parseFloat(bottlePrices[anchorSize]) > 0) {
        const ratePerMl = parseFloat(bottlePrices[anchorSize]) / parseFloat(anchorSize);
        const calc = ratePerMl * sz;
        setBottlePrices((prev) => ({ ...prev, [key]: Number.isInteger(calc) ? String(calc) : calc.toFixed(2) }));
      } else {
        setBottlePrices((prev) => ({ ...prev, [key]: '' }));
      }
    }
    if (pkgId) {
      setBottlePackaging((prev) => ({ ...prev, [key]: pkgId }));
    }
    setSelectedRawBottleId('');
    setNewBottleSize('');
  };

  const handleRemoveBottleSize = (sz) => {
    const key = String(sz);
    setBottleSizes((prev) => prev.filter((s) => s !== sz));
    if (anchorSize === key) setAnchorSize(null);
  };

  // Smart First-Field Auto-Calculation -> Switches to Custom Mode on 2nd field edit
  const handleBottlePriceChange = (sizeMl, rawValue) => {
    const key = String(sizeMl);
    if (autoCalcActive && (anchorSize === null || anchorSize === key)) {
      setAnchorSize(key);
      const num = parseFloat(rawValue);
      if (!rawValue || isNaN(num) || num <= 0) {
        const cleared = {};
        bottleSizes.forEach((sz) => { cleared[String(sz)] = String(sz) === key ? rawValue : ''; });
        setBottlePrices(cleared);
        return;
      }
      const ratePerMl = num / sizeMl;
      const next = {};
      bottleSizes.forEach((sz) => {
        if (String(sz) === key) {
          next[key] = rawValue;
        } else {
          const calc = ratePerMl * sz;
          next[String(sz)] = Number.isInteger(calc) ? String(calc) : calc.toFixed(2);
        }
      });
      setBottlePrices(next);
    } else {
      // Second different field edited -> disable auto-calculation permanently for this edit session
      if (autoCalcActive) setAutoCalcActive(false);
      setBottlePrices((prev) => ({ ...prev, [key]: rawValue }));
    }
  };

  const handleSavePreset = async (e) => {
    e.preventDefault();
    try {
      const bottlePricesPayload = bottleSizes
        .filter((sz) => {
          const v = parseFloat(bottlePrices[String(sz)]);
          return !isNaN(v) && v > 0;
        })
        .map((sz) => ({
          bottle_size_ml: sz.toFixed(2),
          selling_price: parseFloat(bottlePrices[String(sz)]).toFixed(2),
          packaging_material: bottlePackaging[String(sz)] ? Number(bottlePackaging[String(sz)]) : null,
          is_active: true,
        }));

      const payload = {
        name: presetForm.name,
        concentration_label: presetForm.concentration_label,
        description: presetForm.description,
        ingredients: presetForm.ingredients.map((i) => ({
          raw_material: Number(i.raw_material),
          percentage: Number(i.percentage).toFixed(2),
        })),
        bottle_prices: bottlePricesPayload,
      };
      if (editingPreset) {
        await updateFragmanPreset(editingPreset.id, payload);
        setFeedback({ type: 'success', msg: `Updated perfume preset "${presetForm.name}".` });
      } else {
        await createFragmanPreset(payload);
        setFeedback({ type: 'success', msg: `Created perfume preset "${presetForm.name}".` });
      }
      setPresetModalOpen(false);
      loadData();
      onUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    }
  };

  const handleDeletePreset = async (p) => {
    if (!window.confirm(`Delete perfume preset "${p.name}"?`)) return;
    try {
      await deleteFragmanPreset(p.id);
      setFeedback({ type: 'success', msg: `Deleted perfume preset "${p.name}".` });
      loadData();
      onUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    }
  };

  const openProduceModal = (preset) => {
    setProducePreset(preset);
    setVolumeMl('500');
    setProduceLocation('store');
    setProduceNotes('');
  };

  const producePreview = useMemo(() => {
    if (!producePreset) return { totalMl: 0, rows: [], hasShortfall: false };
    const totalMl = Math.max(0, parseFloat(volumeMl) || 0);
    let hasShortfall = false;
    const rows = (producePreset.ingredients || []).map((ing) => {
      const reqMl = (totalMl * parseFloat(ing.percentage)) / 100;
      const avail = parseFloat(ing.raw_material_stock_qty || 0);
      const short = reqMl > avail;
      if (short) hasShortfall = true;
      return {
        name: ing.raw_material_name,
        percentage: ing.percentage,
        required: reqMl,
        available: avail,
        unit: ing.raw_material_unit || 'ml',
        short,
      };
    });
    return { totalMl, rows, hasShortfall };
  }, [producePreset, volumeMl]);

  const handleProduceSubmit = async (e) => {
    e.preventDefault();
    if (!producePreset || producePreview.totalMl <= 0) return;
    setProducing(true);
    try {
      const batch = await produceFragmanBatch(producePreset.id, {
        volume_ml: producePreview.totalMl,
        location: produceLocation,
        notes: produceNotes,
      });
      setFeedback({
        type: 'success',
        msg: `Blended ${Number(batch.volume_produced_ml).toFixed(0)} ml of ${producePreset.name} (${batch.batch_number}).`,
      });
      setProducePreset(null);
      loadData();
      onUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    } finally {
      setProducing(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
      {feedback && (
        <div
          className="glass-panel"
          style={{
            padding: '12px 16px',
            borderRadius: 'var(--radius-lg)',
            border: `1px solid ${feedback.type === 'error' ? '#EF4444' : '#10B981'}`,
            color: feedback.type === 'error' ? '#FCA5A5' : '#6EE7B7',
            display: 'flex',
            justifyContent: 'space-between',
          }}
        >
          <span>{feedback.msg}</span>
          <button type="button" onClick={() => setFeedback(null)} style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer' }}><X size={16} /></button>
        </div>
      )}

      {/* Header */}
      <div className="glass-panel" style={{ padding: '16px 20px', borderRadius: 'var(--radius-xl)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800 }}>Perfume Presets &amp; Bulk Blending</h2>
          <p style={{ margin: '4px 0 0', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            Configure oil &amp; alcohol % formulas, set bottle-size prices (10/20/30/50/100 ml) for POS, and blend bulk fragrance batches in ml.
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={openCreatePreset} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <Plus size={16} />
          <span>New Perfume Preset</span>
        </button>
      </div>

      {/* Presets Grid */}
      {loading ? (
        <div style={{ padding: '40px', textAlign: 'center', color: 'var(--text-muted)' }}>Loading perfume presets...</div>
      ) : presets.length === 0 ? (
        <div className="glass-panel" style={{ padding: '48px', textAlign: 'center', borderRadius: 'var(--radius-xl)', color: 'var(--text-muted)' }}>
          No perfume presets yet. Click <strong>New Perfume Preset</strong> to create IceFresh (15% Oil 1 + 85% Alcohol).
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))', gap: '16px' }}>
          {presets.map((p) => (
            <div key={p.id} className="glass-panel" style={{ padding: '20px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <FlaskConical size={18} color="#E11D48" />
                    <h3 style={{ margin: 0, fontWeight: 800, fontSize: '1.1rem' }}>{p.name}</h3>
                    <span style={{ padding: '2px 8px', borderRadius: '999px', fontSize: '0.7rem', fontWeight: 700, background: 'rgba(225,29,72,0.16)', color: '#FB7185' }}>
                      {p.concentration_label}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '3px', fontFamily: 'monospace' }}>
                    {p.uid || p.code} • Cost: ₹{Number(p.cost_per_ml || 0).toFixed(2)}/ml • Stock: <strong style={{ color: '#38BDF8' }}>{Number(p.total_available_ml || 0).toFixed(0)} ml</strong>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button type="button" className="btn btn-secondary" style={{ padding: '5px 8px' }} onClick={() => openEditPreset(p)} title="Edit Preset & Prices">
                    <Edit3 size={14} />
                  </button>
                  <button type="button" className="btn btn-secondary" style={{ padding: '5px 8px', color: '#F87171' }} onClick={() => handleDeletePreset(p)} title="Delete Preset">
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>

              {/* Formula Breakdown */}
              <div style={{ background: 'var(--bg-surface)', padding: '10px 12px', borderRadius: 'var(--radius-lg)', border: '1px solid var(--border-subtle)' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '6px', textTransform: 'uppercase' }}>Formula (100%)</div>
                {(p.ingredients || []).map((ing) => (
                  <div key={ing.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.83rem', padding: '3px 0' }}>
                    <span>{ing.raw_material_name}</span>
                    <span style={{ fontWeight: 700 }}>{Number(ing.percentage)}%</span>
                  </div>
                ))}
              </div>

              {/* POS Bottle-Size Pricing Chips */}
              <div>
                <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '6px', textTransform: 'uppercase' }}>POS Bottle Prices</div>
                {(p.bottle_prices || []).length === 0 ? (
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', fontStyle: 'italic' }}>No bottle prices set. Click Edit to configure 10–100ml prices.</div>
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    {p.bottle_prices.map((bp) => (
                      <span key={bp.id} style={{ padding: '4px 9px', borderRadius: '999px', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', fontSize: '0.76rem', fontWeight: 700 }}>
                        {Number(bp.bottle_size_ml)}ml: <span style={{ color: '#34D399' }}>₹{Number(bp.selling_price).toFixed(0)}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                className="btn btn-primary"
                onClick={() => openProduceModal(p)}
                style={{ marginTop: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}
              >
                <Play size={15} />
                <span>Blend Bulk Batch (ml)</span>
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Create / Edit Preset Modal */}
      {presetModalOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
          <form onSubmit={handleSavePreset} className="glass-panel" style={{ width: '100%', maxWidth: '620px', maxHeight: '90vh', overflowY: 'auto', padding: '24px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontWeight: 800 }}>{editingPreset ? 'Edit Perfume Preset' : 'New Perfume Preset'}</h3>
              <button type="button" onClick={() => setPresetModalOpen(false)} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}><X size={18} /></button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '12px' }}>
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Perfume Name *</label>
                <input className="form-input" required value={presetForm.name} onChange={(e) => setPresetForm({ ...presetForm, name: e.target.value })} placeholder="e.g., IceFresh" />
              </div>
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Type</label>
                <select className="form-select" value={presetForm.concentration_label} onChange={(e) => setPresetForm({ ...presetForm, concentration_label: e.target.value })}>
                  <option value="Parfum">Parfum</option>
                  <option value="EDP">EDP</option>
                  <option value="EDT">EDT</option>
                  <option value="Attar">Attar</option>
                  <option value="Body Mist">Body Mist</option>
                </select>
              </div>
            </div>

            {/* Formula Ingredients */}
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <label style={{ fontSize: '0.82rem', fontWeight: 700 }}>Ingredients (Must total 100%)</label>
                <span style={{ fontSize: '0.8rem', fontWeight: 800, color: Math.abs(totalPct - 100) < 0.001 ? '#34D399' : '#F87171' }}>
                  Total: {totalPct.toFixed(2)}%
                </span>
              </div>

              {presetForm.ingredients.map((row, idx) => (
                <div key={idx} style={{ display: 'grid', gridTemplateColumns: '2fr 1fr auto', gap: '8px', marginBottom: '8px', alignItems: 'center' }}>
                  <select
                    className="form-select"
                    required
                    value={row.raw_material}
                    onChange={(e) => {
                      const next = [...presetForm.ingredients];
                      next[idx].raw_material = e.target.value;
                      setPresetForm({ ...presetForm, ingredients: next });
                    }}
                  >
                    <option value="">Select Oil / Alcohol...</option>
                    {rawMaterials.filter((r) => r.material_type !== 'packaging').map((r) => (
                      <option key={r.id} value={r.id}>
                        [{r.material_type.toUpperCase()}] {r.name} ({Number(r.stock_qty).toFixed(1)} {r.unit})
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    step="0.01"
                    required
                    className="form-input"
                    placeholder="%"
                    value={row.percentage}
                    onChange={(e) => {
                      const next = [...presetForm.ingredients];
                      next[idx].percentage = e.target.value;
                      setPresetForm({ ...presetForm, ingredients: next });
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={presetForm.ingredients.length <= 1}
                    onClick={() => setPresetForm({ ...presetForm, ingredients: presetForm.ingredients.filter((_, i) => i !== idx) })}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}

              <button
                type="button"
                className="btn btn-secondary"
                style={{ fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
                onClick={() => setPresetForm({ ...presetForm, ingredients: [...presetForm.ingredients, { raw_material: '', percentage: '' }] })}
              >
                <Plus size={14} />
                <span>Add Ingredient</span>
              </button>

              <div style={{ marginTop: '8px', padding: '8px 12px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)', fontSize: '0.8rem' }}>
                Formula Cost: <strong>₹{formulaCostPerMl.toFixed(2)} / ml</strong> (50ml ≈ ₹{(formulaCostPerMl * 50).toFixed(2)} • 100ml ≈ ₹{(formulaCostPerMl * 100).toFixed(2)})
              </div>
            </div>

            {/* Smart Bottle-Size Pricing & Add Bottle */}
            <div style={{ padding: '12px 14px', borderRadius: 'var(--radius-lg)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '6px' }}>
                <label style={{ fontSize: '0.82rem', fontWeight: 700 }}>POS Bottle Selling Prices (₹)</label>
                <span style={{ fontSize: '0.72rem', fontWeight: 700, padding: '2px 8px', borderRadius: '999px', background: autoCalcActive ? 'rgba(56,189,248,0.16)' : 'rgba(245,158,11,0.16)', color: autoCalcActive ? '#38BDF8' : '#FBBF24' }}>
                  {autoCalcActive ? 'Auto-fill from 1st price' : 'Custom pricing mode'}
                </span>
              </div>
              <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginBottom: '10px' }}>
                Enter any 1st bottle price to auto-calculate all sizes proportionally; edit any 2nd size to customize discounted prices independently.
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(105px, 1fr))', gap: '8px' }}>
                {bottleSizes.map((sz) => (
                  <div key={sz} style={{ position: 'relative' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                      <label style={{ fontSize: '0.74rem', fontWeight: 700 }}>{sz} ml</label>
                      {!STANDARD_BOTTLE_SIZES.includes(sz) && (
                        <button
                          type="button"
                          onClick={() => handleRemoveBottleSize(sz)}
                          style={{ background: 'none', border: 'none', color: '#F87171', cursor: 'pointer', padding: 0, lineHeight: 1 }}
                          title="Remove custom bottle size"
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>
                    <input
                      type="number"
                      step="0.01"
                      className="form-input"
                      placeholder="₹"
                      value={bottlePrices[String(sz)] ?? ''}
                      onChange={(e) => handleBottlePriceChange(sz, e.target.value)}
                    />
                    {rawMaterials.some((r) => r.material_type === 'packaging') && (
                      <select
                        className="form-select"
                        style={{ marginTop: '4px', fontSize: '0.72rem', padding: '4px 24px 4px 6px' }}
                        value={bottlePackaging[String(sz)] ?? ''}
                        onChange={(e) => setBottlePackaging((prev) => ({ ...prev, [String(sz)]: e.target.value }))}
                        title="Optional empty bottle deducted on POS sale"
                      >
                        <option value="">No bottle link</option>
                        {rawMaterials.filter((r) => r.material_type === 'packaging').map((r) => (
                          <option key={r.id} value={r.id}>{r.name}</option>
                        ))}
                      </select>
                    )}
                  </div>
                ))}
              </div>

              {/* Add Bottle from Raw Materials */}
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', marginTop: '10px', paddingTop: '10px', borderTop: '1px solid var(--border-subtle)' }}>
                <select
                  className="form-select"
                  style={{ flex: 1, minWidth: '200px' }}
                  value={selectedRawBottleId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setSelectedRawBottleId(id);
                    const rm = rmMap.get(String(id));
                    if (rm?.capacity_ml) setNewBottleSize(String(Number(rm.capacity_ml)));
                  }}
                >
                  <option value="">Select bottle from Raw Materials...</option>
                  {rawMaterials.filter((r) => r.material_type === 'packaging').map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}{r.capacity_ml ? ` (${Number(r.capacity_ml)} ml)` : ''} — {Number(r.stock_qty)} pcs
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  step="0.1"
                  className="form-input"
                  style={{ width: '115px' }}
                  placeholder="Size (ml)"
                  value={newBottleSize}
                  onChange={(e) => setNewBottleSize(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddBottleFromRaw(); } }}
                />
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleAddBottleFromRaw}
                  style={{ fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
                >
                  <Plus size={14} />
                  <span>Add Bottle</span>
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setPresetModalOpen(false)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={Math.abs(totalPct - 100) > 0.001}>Save Preset</button>
            </div>
          </form>
        </div>
      )}

      {/* Blend Bulk Batch Modal (ml) */}
      {producePreset && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
          <form onSubmit={handleProduceSubmit} className="glass-panel" style={{ width: '100%', maxWidth: '520px', padding: '24px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: 0, fontWeight: 800 }}>Blend Bulk Batch: {producePreset.name}</h3>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  Creates 1 tracked bulk batch in ml. Bottles are selected at POS billing.
                </div>
              </div>
              <button type="button" onClick={() => setProducePreset(null)} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}><X size={18} /></button>
            </div>

            <div>
              <label style={{ fontSize: '0.8rem', fontWeight: 700, display: 'block', marginBottom: '6px' }}>Volume to Blend (ml) *</label>
              <div style={{ display: 'flex', gap: '8px', marginBottom: '8px', flexWrap: 'wrap' }}>
                {[100, 250, 500, 1000].map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setVolumeMl(String(v))}
                    className={Number(volumeMl) === v ? 'btn btn-primary' : 'btn btn-secondary'}
                    style={{ padding: '5px 10px', fontSize: '0.78rem' }}
                  >
                    {v} ml
                  </button>
                ))}
              </div>
              <input
                type="number"
                step="0.001"
                required
                className="form-input"
                value={volumeMl}
                onChange={(e) => setVolumeMl(e.target.value)}
                placeholder="Enter ml (e.g. 500)"
              />
            </div>

            <div>
              <label style={{ fontSize: '0.8rem', fontWeight: 700, display: 'block', marginBottom: '6px' }}>Initial Location</label>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button type="button" onClick={() => setProduceLocation('store')} className={produceLocation === 'store' ? 'btn btn-primary' : 'btn btn-secondary'} style={{ flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>
                  <Store size={15} /> In Store
                </button>
                <button type="button" onClick={() => setProduceLocation('storage')} className={produceLocation === 'storage' ? 'btn btn-primary' : 'btn btn-secondary'} style={{ flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>
                  <Archive size={15} /> In Storage
                </button>
              </div>
            </div>

            {/* Raw Material Deduction Preview */}
            <div style={{ padding: '12px 14px', borderRadius: 'var(--radius-lg)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px', fontSize: '0.82rem', fontWeight: 700 }}>
                <span>Raw Material Deduction</span>
                <span>{producePreview.totalMl.toFixed(0)} ml</span>
              </div>
              {producePreview.rows.map((r, idx) => (
                <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', padding: '4px 0', color: r.short ? '#F87171' : 'var(--text-primary)' }}>
                  <span>{r.name} ({r.percentage}%)</span>
                  <span style={{ fontWeight: 700 }}>
                    -{r.required.toFixed(2)} {r.unit} (Have: {r.available.toFixed(1)})
                  </span>
                </div>
              ))}
              {producePreview.hasShortfall && (
                <div style={{ marginTop: '8px', display: 'flex', alignItems: 'center', gap: '6px', color: '#F87171', fontSize: '0.8rem', fontWeight: 700 }}>
                  <AlertTriangle size={14} />
                  <span>Insufficient raw materials to blend {producePreview.totalMl} ml.</span>
                </div>
              )}
            </div>

            <div>
              <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Batch Notes (Optional)</label>
              <input className="form-input" value={produceNotes} onChange={(e) => setProduceNotes(e.target.value)} placeholder="e.g., Morning blend batch" />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setProducePreset(null)}>Cancel</button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={producing || producePreview.hasShortfall || producePreview.totalMl <= 0}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
              >
                <CheckCircle2 size={15} />
                <span>{producing ? 'Blending...' : 'Confirm & Deduct Raw Materials'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
