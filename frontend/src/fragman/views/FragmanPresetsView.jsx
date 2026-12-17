import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  FlaskConical,
  Plus,
  Trash2,
  Edit3,
  Play,
  PackagePlus,
  AlertTriangle,
  CheckCircle2,
  X,
} from 'lucide-react';
import {
  fetchFragmanPresets,
  createFragmanPreset,
  updateFragmanPreset,
  fetchFragmanRawMaterials,
  createFragmanProduct,
  produceFragmanBatch,
} from '../api/fragmanApi';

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

  // Add Bottle Size SKU Modal
  const [bottleModalPreset, setBottleModalPreset] = useState(null);
  const [bottleForm, setBottleForm] = useState({
    name: '',
    bottle_size_ml: '50',
    selling_price: '',
    mrp: '',
    packaging_material: '',
    gst_rate: '18',
  });

  // Produce Batch Modal (Individual Bottles -> Separate Batch IDs)
  const [producePreset, setProducePreset] = useState(null);
  const [allocations, setAllocations] = useState({}); // { productId: bottlesCount }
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
    setPresetModalOpen(true);
  };

  const handleSavePreset = async (e) => {
    e.preventDefault();
    try {
      const payload = {
        name: presetForm.name,
        concentration_label: presetForm.concentration_label,
        description: presetForm.description,
        ingredients: presetForm.ingredients.map((i) => ({
          raw_material: Number(i.raw_material),
          percentage: Number(i.percentage).toFixed(2),
        })),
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

  const openAddBottleModal = (preset) => {
    setBottleModalPreset(preset);
    setBottleForm({
      name: `${preset.name} 50ml`,
      bottle_size_ml: '50',
      selling_price: '',
      mrp: '',
      packaging_material: '',
      gst_rate: '18',
    });
  };

  const handleSaveBottleSku = async (e) => {
    e.preventDefault();
    if (!bottleModalPreset) return;
    try {
      const sizeMl = parseFloat(bottleForm.bottle_size_ml || 50);
      const estCost = (parseFloat(bottleModalPreset.cost_per_ml || 0) * sizeMl).toFixed(2);
      await createFragmanProduct({
        preset: bottleModalPreset.id,
        name: bottleForm.name || `${bottleModalPreset.name} ${sizeMl}ml`,
        bottle_size_ml: sizeMl.toFixed(2),
        packaging_material: bottleForm.packaging_material ? Number(bottleForm.packaging_material) : null,
        cost_price: estCost,
        selling_price: Number(bottleForm.selling_price || 0).toFixed(2),
        mrp: bottleForm.mrp ? Number(bottleForm.mrp).toFixed(2) : null,
        gst_rate: Number(bottleForm.gst_rate || 18).toFixed(2),
      });
      setFeedback({ type: 'success', msg: `Added bottle SKU "${bottleForm.name}".` });
      setBottleModalPreset(null);
      loadData();
      onUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    }
  };

  const openProduceModal = (preset) => {
    setProducePreset(preset);
    const initial = {};
    (preset.bottle_products || []).forEach((bp) => {
      initial[bp.id] = '';
    });
    setAllocations(initial);
    setProduceNotes('');
  };

  // Live raw material deduction preview across selected bottle sizes
  const producePreview = useMemo(() => {
    if (!producePreset) return { totalMl: 0, rows: [], hasShortfall: false, activeAllocations: [] };
    const products = producePreset.bottle_products || [];
    let totalMl = 0;
    const activeAllocations = [];
    const pkgCounts = new Map();

    products.forEach((p) => {
      const cnt = parseInt(allocations[p.id] || '0', 10);
      if (cnt > 0) {
        totalMl += cnt * parseFloat(p.bottle_size_ml || 0);
        activeAllocations.push({ product: p, bottles_count: cnt });
        if (p.packaging_material) {
          pkgCounts.set(p.packaging_material, (pkgCounts.get(p.packaging_material) || 0) + cnt);
        }
      }
    });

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

    pkgCounts.forEach((cnt, pkgId) => {
      const rm = rmMap.get(String(pkgId));
      if (rm) {
        const avail = parseFloat(rm.stock_qty || 0);
        const short = cnt > avail;
        if (short) hasShortfall = true;
        rows.push({
          name: rm.name,
          percentage: 'Packaging',
          required: cnt,
          available: avail,
          unit: rm.unit || 'pcs',
          short,
        });
      }
    });

    return { totalMl, rows, hasShortfall, activeAllocations };
  }, [producePreset, allocations, rmMap]);

  const handleProduceSubmit = async (e) => {
    e.preventDefault();
    if (!producePreset || producePreview.activeAllocations.length === 0) return;
    setProducing(true);
    try {
      const payload = {
        allocations: producePreview.activeAllocations.map((a) => ({
          product_id: a.product.id,
          bottles_count: a.bottles_count,
        })),
        notes: produceNotes,
      };
      const res = await produceFragmanBatch(producePreset.id, payload);
      const batchNames = (res.batches || []).map((b) => `${b.batch_number} (${b.product_name_snapshot} × ${b.bottles_produced})`).join(', ');
      setFeedback({ type: 'success', msg: `Produced ${res.created_count} batch(es): ${batchNames}` });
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
          <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800 }}>Perfume Presets &amp; Bottle Batch Blending</h2>
          <p style={{ margin: '4px 0 0', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            Define oil &amp; alcohol % formulas, add individual bottle sizes (e.g. 50ml, 100ml, 10ml), and produce separate tracked batches.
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
          No perfume presets yet. Click <strong>New Perfume Preset</strong> to define e.g. IceFresh (15% Oil 1 + 85% Alcohol).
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
                    {p.code} • Formula Cost: ₹{Number(p.cost_per_ml || 0).toFixed(2)}/ml
                  </div>
                </div>
                <button type="button" className="btn btn-secondary" style={{ padding: '5px 8px' }} onClick={() => openEditPreset(p)} title="Edit Formula">
                  <Edit3 size={14} />
                </button>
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

              {/* Individual Bottle Sizes */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <span style={{ fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>Bottle Sizes</span>
                  <button type="button" onClick={() => openAddBottleModal(p)} className="btn btn-secondary" style={{ padding: '3px 9px', fontSize: '0.74rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <PackagePlus size={12} />
                    <span>Add Size</span>
                  </button>
                </div>
                {(p.bottle_products || []).length === 0 ? (
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', fontStyle: 'italic' }}>
                    Add bottle sizes (e.g. 50ml, 100ml) to produce &amp; sell this perfume.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {p.bottle_products.map((bp) => (
                      <div key={bp.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '7px 10px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', fontSize: '0.82rem' }}>
                        <div>
                          <strong>{bp.name}</strong> ({Number(bp.bottle_size_ml)}ml)
                          <span style={{ marginLeft: '8px', color: 'var(--text-muted)', fontSize: '0.74rem' }}>₹{Number(bp.selling_price).toFixed(0)}</span>
                        </div>
                        <span style={{ fontWeight: 700, color: bp.stock_qty > 0 ? '#34D399' : '#F87171' }}>
                          {bp.stock_qty} btl
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                className="btn btn-primary"
                disabled={(p.bottle_products || []).length === 0}
                onClick={() => openProduceModal(p)}
                style={{ marginTop: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}
              >
                <Play size={15} />
                <span>Make / Produce Batch</span>
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Create / Edit Preset Modal */}
      {presetModalOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
          <form onSubmit={handleSavePreset} className="glass-panel" style={{ width: '100%', maxWidth: '580px', maxHeight: '90vh', overflowY: 'auto', padding: '24px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '14px' }}>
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
                    onClick={() => {
                      setPresetForm({
                        ...presetForm,
                        ingredients: presetForm.ingredients.filter((_, i) => i !== idx),
                      });
                    }}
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

              <div style={{ marginTop: '10px', padding: '10px 12px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)', fontSize: '0.82rem' }}>
                Estimated Formula Cost: <strong>₹{formulaCostPerMl.toFixed(2)} / ml</strong> (50ml ≈ ₹{(formulaCostPerMl * 50).toFixed(2)} • 100ml ≈ ₹{(formulaCostPerMl * 100).toFixed(2)})
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setPresetModalOpen(false)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={Math.abs(totalPct - 100) > 0.001}>Save Preset</button>
            </div>
          </form>
        </div>
      )}

      {/* Add Bottle Size SKU Modal */}
      {bottleModalPreset && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
          <form onSubmit={handleSaveBottleSku} className="glass-panel" style={{ width: '100%', maxWidth: '460px', padding: '24px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <h3 style={{ margin: 0, fontWeight: 800 }}>Add Bottle Size for {bottleModalPreset.name}</h3>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Bottle Size (ml) *</label>
                <input
                  type="number"
                  step="0.01"
                  required
                  className="form-input"
                  value={bottleForm.bottle_size_ml}
                  onChange={(e) => setBottleForm({
                    ...bottleForm,
                    bottle_size_ml: e.target.value,
                    name: `${bottleModalPreset.name} ${e.target.value}ml`,
                  })}
                />
              </div>
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>SKU Name *</label>
                <input required className="form-input" value={bottleForm.name} onChange={(e) => setBottleForm({ ...bottleForm, name: e.target.value })} />
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px' }}>
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Selling Price (₹) *</label>
                <input type="number" step="0.01" required className="form-input" value={bottleForm.selling_price} onChange={(e) => setBottleForm({ ...bottleForm, selling_price: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>MRP (₹)</label>
                <input type="number" step="0.01" className="form-input" value={bottleForm.mrp} onChange={(e) => setBottleForm({ ...bottleForm, mrp: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>GST %</label>
                <input type="number" step="0.01" className="form-input" value={bottleForm.gst_rate} onChange={(e) => setBottleForm({ ...bottleForm, gst_rate: e.target.value })} />
              </div>
            </div>
            <div>
              <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Optional Empty Bottle Packaging (auto-deducted per bottle)</label>
              <select className="form-select" value={bottleForm.packaging_material} onChange={(e) => setBottleForm({ ...bottleForm, packaging_material: e.target.value })}>
                <option value="">None (Liquids only)</option>
                {rawMaterials.filter((r) => r.material_type === 'packaging').map((r) => (
                  <option key={r.id} value={r.id}>{r.name} ({Number(r.stock_qty)} pcs)</option>
                ))}
              </select>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setBottleModalPreset(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary">Add Bottle SKU</button>
            </div>
          </form>
        </div>
      )}

      {/* Produce Batch Modal */}
      {producePreset && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
          <form onSubmit={handleProduceSubmit} className="glass-panel" style={{ width: '100%', maxWidth: '580px', maxHeight: '90vh', overflowY: 'auto', padding: '24px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: 0, fontWeight: 800 }}>Make / Produce Batch: {producePreset.name}</h3>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  Each bottle size gets its own separate Batch ID and inventory credit.
                </div>
              </div>
              <button type="button" onClick={() => setProducePreset(null)} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}><X size={18} /></button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <label style={{ fontSize: '0.82rem', fontWeight: 700 }}>Enter Bottles Made Per Size:</label>
              {(producePreset.bottle_products || []).map((bp) => {
                const cnt = parseInt(allocations[bp.id] || '0', 10) || 0;
                return (
                  <div key={bp.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px', borderRadius: 'var(--radius-lg)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>
                    <div>
                      <div style={{ fontWeight: 700 }}>{bp.name}</div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                        {Number(bp.bottle_size_ml)}ml per bottle • Total: {(cnt * Number(bp.bottle_size_ml)).toFixed(1)} ml
                      </div>
                    </div>
                    <input
                      type="number"
                      min="0"
                      className="form-input"
                      style={{ width: '110px', textAlign: 'right', fontWeight: 700 }}
                      placeholder="0 bottles"
                      value={allocations[bp.id] ?? ''}
                      onChange={(e) => setAllocations({ ...allocations, [bp.id]: e.target.value })}
                    />
                  </div>
                );
              })}
            </div>

            {/* Deduction Preview */}
            <div style={{ padding: '12px 14px', borderRadius: 'var(--radius-lg)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px', fontSize: '0.82rem', fontWeight: 700 }}>
                <span>Raw Material Deduction Preview</span>
                <span>Total Volume: {producePreview.totalMl.toFixed(1)} ml</span>
              </div>
              {producePreview.rows.map((r, idx) => (
                <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', padding: '4px 0', color: r.short ? '#F87171' : 'var(--text-primary)' }}>
                  <span>{r.name} ({r.percentage}{r.percentage !== 'Packaging' ? '%' : ''})</span>
                  <span style={{ fontWeight: 700 }}>
                    -{r.required.toFixed(r.unit === 'pcs' ? 0 : 2)} {r.unit} (Have: {r.available.toFixed(r.unit === 'pcs' ? 0 : 2)})
                  </span>
                </div>
              ))}
              {producePreview.hasShortfall && (
                <div style={{ marginTop: '8px', display: 'flex', alignItems: 'center', gap: '6px', color: '#F87171', fontSize: '0.8rem', fontWeight: 700 }}>
                  <AlertTriangle size={14} />
                  <span>Insufficient raw materials to produce this quantity.</span>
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
                disabled={producing || producePreview.hasShortfall || producePreview.activeAllocations.length === 0}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
              >
                <CheckCircle2 size={15} />
                <span>{producing ? 'Producing...' : 'Confirm & Deduct Raw Materials'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
