import React, { useState, useEffect, useCallback } from 'react';
import {
  Droplets,
  Plus,
  Search,
  Edit3,
  PackagePlus,
  SlidersHorizontal,
  History,
  X,
  AlertTriangle,
  Trash2,
} from 'lucide-react';
import {
  fetchFragmanRawMaterials,
  createFragmanRawMaterial,
  updateFragmanRawMaterial,
  deleteFragmanRawMaterial,
  restockFragmanRawMaterial,
  adjustFragmanRawMaterial,
  fetchFragmanRawMaterialMovements,
} from '../api/fragmanApi';

const TYPE_TABS = [
  { id: 'all', label: 'All Materials' },
  { id: 'oil', label: 'Fragrance Oils' },
  { id: 'alcohol', label: 'Alcohol / Base' },
  { id: 'additive', label: 'Additives / Fixatives' },
  { id: 'packaging', label: 'Bottles & Packaging' },
];

export default function FragmanRawMaterialsView({ refreshTick, onUpdated }) {
  const [materials, setMaterials] = useState([]);
  const [typeFilter, setTypeFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState(null);

  // Add/Edit Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [costEntryMode, setCostEntryMode] = useState('per_unit'); // 'per_unit' | 'total_batch'
  const [totalCostInput, setTotalCostInput] = useState('');
  const [form, setForm] = useState({
    name: '',
    material_type: 'oil',
    unit: 'ml',
    stock_qty: '0',
    cost_per_unit: '0',
    low_stock_threshold: '100',
    capacity_ml: '',
    supplier_name: '',
    notes: '',
  });

  // Restock / Adjust Modal
  const [restockTarget, setRestockTarget] = useState(null);
  const [restockForm, setRestockForm] = useState({ quantity: '', mode: 'total', total_cost: '', unit_cost: '', reference: '', notes: '' });
  const [adjustTarget, setAdjustTarget] = useState(null);
  const [adjustForm, setAdjustForm] = useState({ quantity_change: '', movement_type: 'wastage', notes: '' });

  // Movement History
  const [historyTarget, setHistoryTarget] = useState(null);
  const [movements, setMovements] = useState([]);

  const loadMaterials = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchFragmanRawMaterials({ material_type: typeFilter, search });
      setMaterials(Array.isArray(data) ? data : data?.results || []);
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    } finally {
      setLoading(false);
    }
  }, [typeFilter, search]);

  useEffect(() => {
    loadMaterials();
  }, [loadMaterials, refreshTick]);

  const openCreateModal = () => {
    setEditingItem(null);
    setCostEntryMode('per_unit');
    setTotalCostInput('');
    setForm({
      name: '',
      material_type: typeFilter === 'all' ? 'oil' : typeFilter,
      unit: typeFilter === 'packaging' ? 'pcs' : 'ml',
      stock_qty: '0',
      cost_per_unit: '0',
      low_stock_threshold: typeFilter === 'packaging' ? '20' : '100',
      capacity_ml: typeFilter === 'packaging' ? '50' : '',
      supplier_name: '',
      notes: '',
    });
    setModalOpen(true);
  };

  const openEditModal = (rm) => {
    setEditingItem(rm);
    setCostEntryMode('per_unit');
    setTotalCostInput('');
    setForm({
      name: rm.name,
      material_type: rm.material_type,
      unit: rm.unit,
      stock_qty: String(rm.stock_qty),
      cost_per_unit: String(rm.cost_per_unit),
      low_stock_threshold: String(rm.low_stock_threshold),
      capacity_ml: rm.capacity_ml ? String(rm.capacity_ml) : '',
      supplier_name: rm.supplier_name || '',
      notes: rm.notes || '',
    });
    setModalOpen(true);
  };

  const handleSaveMaterial = async (e) => {
    e.preventDefault();
    try {
      let computedCost = parseFloat(form.cost_per_unit || 0);
      const stockNum = parseFloat(form.stock_qty || 0);
      if (costEntryMode === 'total_batch' && stockNum > 0 && parseFloat(totalCostInput || 0) > 0) {
        computedCost = parseFloat(totalCostInput) / stockNum;
      }
      const payload = {
        ...form,
        capacity_ml: form.material_type === 'packaging' && form.capacity_ml ? Number(form.capacity_ml).toFixed(2) : null,
        cost_per_unit: computedCost.toFixed(4),
      };
      if (editingItem) {
        await updateFragmanRawMaterial(editingItem.id, payload);
        setFeedback({ type: 'success', msg: `Updated raw material "${form.name}".` });
      } else {
        await createFragmanRawMaterial(payload);
        setFeedback({ type: 'success', msg: `Added raw material "${form.name}".` });
      }
      setModalOpen(false);
      loadMaterials();
      onUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    }
  };

  const handleRestock = async (e) => {
    e.preventDefault();
    if (!restockTarget) return;
    try {
      const payload = {
        quantity: restockForm.quantity,
        reference: restockForm.reference,
        notes: restockForm.notes,
      };
      if (restockForm.mode === 'total') payload.total_cost = restockForm.total_cost;
      else payload.unit_cost = restockForm.unit_cost;

      await restockFragmanRawMaterial(restockTarget.id, payload);
      setFeedback({ type: 'success', msg: `Restocked ${restockForm.quantity} ${restockTarget.unit} of ${restockTarget.name}.` });
      setRestockTarget(null);
      loadMaterials();
      onUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    }
  };

  const handleAdjust = async (e) => {
    e.preventDefault();
    if (!adjustTarget) return;
    try {
      await adjustFragmanRawMaterial(adjustTarget.id, adjustForm);
      setFeedback({ type: 'success', msg: `Adjusted stock for ${adjustTarget.name}.` });
      setAdjustTarget(null);
      loadMaterials();
      onUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    }
  };

  const openHistory = async (rm) => {
    setHistoryTarget(rm);
    try {
      const data = await fetchFragmanRawMaterialMovements(rm.id);
      setMovements(Array.isArray(data) ? data : data?.results || []);
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    }
  };

  const handleDeleteMaterial = async (rm) => {
    if (!window.confirm(`Delete raw material "${rm.name}" (${rm.sku})? This will also remove its stock movement logs.`)) {
      return;
    }
    try {
      await deleteFragmanRawMaterial(rm.id);
      setFeedback({ type: 'success', msg: `Deleted raw material "${rm.name}".` });
      loadMaterials();
      onUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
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

      {/* Toolbar */}
      <div className="glass-panel" style={{ padding: '14px 18px', borderRadius: 'var(--radius-xl)', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px', alignItems: 'center' }}>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {TYPE_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTypeFilter(t.id)}
              className={typeFilter === t.id ? 'btn btn-primary' : 'btn btn-secondary'}
              style={{ fontSize: '0.82rem' }}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ position: 'relative' }}>
            <Search size={15} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input
              type="text"
              className="form-input"
              placeholder="Search oil, alcohol, SKU..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ paddingLeft: '32px', width: '220px' }}
            />
          </div>
          <button type="button" className="btn btn-primary" onClick={openCreateModal} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <Plus size={16} />
            <span>Add Raw Material</span>
          </button>
        </div>
      </div>

      {/* Raw Materials Table */}
      <div className="glass-panel" style={{ padding: '18px', borderRadius: 'var(--radius-xl)', overflowX: 'auto' }}>
        <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
              <th style={{ padding: '10px' }}>SKU</th>
              <th style={{ padding: '10px' }}>Material Name</th>
              <th style={{ padding: '10px' }}>Type</th>
              <th style={{ padding: '10px' }}>Available Stock</th>
              <th style={{ padding: '10px' }}>Cost / Unit</th>
              <th style={{ padding: '10px' }}>Stock Value</th>
              <th style={{ padding: '10px', textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)' }}>Loading raw materials...</td></tr>
            ) : materials.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ padding: '36px', textAlign: 'center', color: 'var(--text-muted)' }}>
                  No raw materials yet. Click <strong>Add Raw Material</strong> to add Fragrance Oils, Alcohol, or Bottles.
                </td>
              </tr>
            ) : (
              materials.map((rm) => (
                <tr key={rm.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                  <td style={{ padding: '10px', fontFamily: 'monospace', fontWeight: 700 }}>{rm.sku}</td>
                  <td style={{ padding: '10px' }}>
                    <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span>{rm.name}</span>
                      {rm.is_low_stock && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', padding: '2px 7px', borderRadius: '999px', fontSize: '0.68rem', background: 'rgba(245,158,11,0.16)', color: '#FBBF24' }}>
                          <AlertTriangle size={11} /> Low
                        </span>
                      )}
                    </div>
                    {rm.supplier_name && <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>Supplier: {rm.supplier_name}</div>}
                  </td>
                  <td style={{ padding: '10px', textTransform: 'capitalize', fontSize: '0.84rem' }}>{rm.material_type}</td>
                  <td style={{ padding: '10px', fontWeight: 800 }}>
                    {Number(rm.stock_qty).toFixed(rm.unit === 'pcs' ? 0 : 2)} {rm.unit}
                  </td>
                  <td style={{ padding: '10px' }}>₹{Number(rm.cost_per_unit).toFixed(4)} / {rm.unit}</td>
                  <td style={{ padding: '10px', fontWeight: 700 }}>₹{Number(rm.stock_value).toLocaleString('en-IN')}</td>
                  <td style={{ padding: '10px', textAlign: 'right' }}>
                    <div style={{ display: 'inline-flex', gap: '6px' }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        style={{ padding: '5px 9px', fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                        onClick={() => {
                          setRestockTarget(rm);
                          setRestockForm({ quantity: '', mode: 'total', total_cost: '', unit_cost: String(rm.cost_per_unit), reference: '', notes: '' });
                        }}
                      >
                        <PackagePlus size={13} />
                        <span>Restock</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ padding: '5px 9px', fontSize: '0.75rem' }}
                        onClick={() => {
                          setAdjustTarget(rm);
                          setAdjustForm({ quantity_change: '', movement_type: 'wastage', notes: '' });
                        }}
                        title="Wastage / Manual Adjust"
                      >
                        <SlidersHorizontal size={13} />
                      </button>
                      <button type="button" className="btn btn-secondary" style={{ padding: '5px 9px', fontSize: '0.75rem' }} onClick={() => openHistory(rm)} title="Movement History">
                        <History size={13} />
                      </button>
                      <button type="button" className="btn btn-secondary" style={{ padding: '5px 9px', fontSize: '0.75rem' }} onClick={() => openEditModal(rm)} title="Edit">
                        <Edit3 size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ padding: '5px 9px', fontSize: '0.75rem', color: '#F87171' }}
                        onClick={() => handleDeleteMaterial(rm)}
                        title="Delete Raw Material"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Add / Edit Modal */}
      {modalOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
          <form onSubmit={handleSaveMaterial} className="glass-panel" style={{ width: '100%', maxWidth: '500px', padding: '24px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontWeight: 800 }}>{editingItem ? 'Edit Raw Material' : 'Add Raw Material'}</h3>
              <button type="button" onClick={() => setModalOpen(false)} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}><X size={18} /></button>
            </div>

            <div>
              <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Material Name *</label>
              <input className="form-input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g., Oil 1, Perfumer's Alcohol, 50ml Bottle" />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Material Type</label>
                <select
                  className="form-select"
                  value={form.material_type}
                  onChange={(e) => {
                    const mt = e.target.value;
                    setForm({ ...form, material_type: mt, unit: mt === 'packaging' ? 'pcs' : 'ml' });
                  }}
                >
                  <option value="oil">Fragrance Oil</option>
                  <option value="alcohol">Alcohol / Base</option>
                  <option value="additive">Additive / Fixative</option>
                  <option value="packaging">Packaging / Bottle</option>
                </select>
              </div>
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Unit</label>
                <select className="form-select" value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })}>
                  <option value="ml">Milliliters (ml)</option>
                  <option value="g">Grams (g)</option>
                  <option value="pcs">Pieces (pcs)</option>
                </select>
              </div>
            </div>

            {form.material_type === 'packaging' && (
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Bottle Capacity (ml) — used in Presets &amp; POS</label>
                <input
                  type="number"
                  step="0.1"
                  className="form-input"
                  value={form.capacity_ml}
                  onChange={(e) => setForm({ ...form, capacity_ml: e.target.value })}
                  placeholder="e.g. 10, 20, 30, 50, 100"
                />
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Current Stock ({form.unit})</label>
                <input type="number" step="0.001" className="form-input" value={form.stock_qty} onChange={(e) => setForm({ ...form, stock_qty: e.target.value })} disabled={Boolean(editingItem)} />
              </div>
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Low Stock Alert ({form.unit})</label>
                <input type="number" step="0.001" className="form-input" value={form.low_stock_threshold} onChange={(e) => setForm({ ...form, low_stock_threshold: e.target.value })} />
              </div>
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Cost Entry</label>
                {!editingItem && (
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button type="button" onClick={() => setCostEntryMode('per_unit')} className={costEntryMode === 'per_unit' ? 'btn btn-primary' : 'btn btn-secondary'} style={{ padding: '3px 8px', fontSize: '0.72rem' }}>₹ / {form.unit}</button>
                    <button type="button" onClick={() => setCostEntryMode('total_batch')} className={costEntryMode === 'total_batch' ? 'btn btn-primary' : 'btn btn-secondary'} style={{ padding: '3px 8px', fontSize: '0.72rem' }}>Total Cost (₹)</button>
                  </div>
                )}
              </div>
              {costEntryMode === 'per_unit' || editingItem ? (
                <input type="number" step="0.0001" className="form-input" value={form.cost_per_unit} onChange={(e) => setForm({ ...form, cost_per_unit: e.target.value })} placeholder={`Cost per ${form.unit} in ₹`} />
              ) : (
                <div>
                  <input type="number" step="0.01" className="form-input" value={totalCostInput} onChange={(e) => setTotalCostInput(e.target.value)} placeholder={`Total purchase cost for ${form.stock_qty || 0} ${form.unit}`} />
                  {parseFloat(form.stock_qty || 0) > 0 && parseFloat(totalCostInput || 0) > 0 && (
                    <div style={{ fontSize: '0.75rem', color: '#34D399', marginTop: '4px' }}>
                      Calculated: ₹{(parseFloat(totalCostInput) / parseFloat(form.stock_qty)).toFixed(4)} / {form.unit}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div>
              <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Supplier Name (Optional)</label>
              <input className="form-input" value={form.supplier_name} onChange={(e) => setForm({ ...form, supplier_name: e.target.value })} />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '6px' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setModalOpen(false)}>Cancel</button>
              <button type="submit" className="btn btn-primary">{editingItem ? 'Save Changes' : 'Create Material'}</button>
            </div>
          </form>
        </div>
      )}

      {/* Restock Modal */}
      {restockTarget && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
          <form onSubmit={handleRestock} className="glass-panel" style={{ width: '100%', maxWidth: '440px', padding: '24px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <h3 style={{ margin: 0, fontWeight: 800 }}>Restock {restockTarget.name}</h3>
            <div>
              <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Quantity Added ({restockTarget.unit}) *</label>
              <input type="number" step="0.001" required className="form-input" value={restockForm.quantity} onChange={(e) => setRestockForm({ ...restockForm, quantity: e.target.value })} />
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button type="button" onClick={() => setRestockForm({ ...restockForm, mode: 'total' })} className={restockForm.mode === 'total' ? 'btn btn-primary' : 'btn btn-secondary'} style={{ fontSize: '0.78rem' }}>Total Purchase Cost</button>
              <button type="button" onClick={() => setRestockForm({ ...restockForm, mode: 'unit' })} className={restockForm.mode === 'unit' ? 'btn btn-primary' : 'btn btn-secondary'} style={{ fontSize: '0.78rem' }}>Cost per {restockTarget.unit}</button>
            </div>
            {restockForm.mode === 'total' ? (
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Total Purchase Cost (₹)</label>
                <input type="number" step="0.01" required className="form-input" value={restockForm.total_cost} onChange={(e) => setRestockForm({ ...restockForm, total_cost: e.target.value })} />
              </div>
            ) : (
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Cost per {restockTarget.unit} (₹)</label>
                <input type="number" step="0.0001" required className="form-input" value={restockForm.unit_cost} onChange={(e) => setRestockForm({ ...restockForm, unit_cost: e.target.value })} />
              </div>
            )}
            <div>
              <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Bill / Reference</label>
              <input className="form-input" value={restockForm.reference} onChange={(e) => setRestockForm({ ...restockForm, reference: e.target.value })} placeholder="Supplier bill #" />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setRestockTarget(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary">Confirm Restock</button>
            </div>
          </form>
        </div>
      )}

      {/* Adjust Modal */}
      {adjustTarget && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
          <form onSubmit={handleAdjust} className="glass-panel" style={{ width: '100%', maxWidth: '420px', padding: '24px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <h3 style={{ margin: 0, fontWeight: 800 }}>Adjust Stock: {adjustTarget.name}</h3>
            <div>
              <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Reason Type</label>
              <select className="form-select" value={adjustForm.movement_type} onChange={(e) => setAdjustForm({ ...adjustForm, movement_type: e.target.value })}>
                <option value="wastage">Wastage / Spillage</option>
                <option value="manual_adjustment">Manual Stock Adjustment</option>
              </select>
            </div>
            <div>
              <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Quantity Change ({adjustTarget.unit}, negative to deduct)</label>
              <input type="number" step="0.001" required className="form-input" value={adjustForm.quantity_change} onChange={(e) => setAdjustForm({ ...adjustForm, quantity_change: e.target.value })} placeholder="e.g., -15" />
            </div>
            <div>
              <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Notes</label>
              <input className="form-input" value={adjustForm.notes} onChange={(e) => setAdjustForm({ ...adjustForm, notes: e.target.value })} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setAdjustTarget(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary">Save Adjustment</button>
            </div>
          </form>
        </div>
      )}

      {/* Movement History Drawer */}
      {historyTarget && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
          <div className="glass-panel" style={{ width: '100%', maxWidth: '700px', maxHeight: '85vh', overflowY: 'auto', padding: '24px', borderRadius: 'var(--radius-xl)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <h3 style={{ margin: 0, fontWeight: 800 }}>Stock History: {historyTarget.name}</h3>
              <button type="button" onClick={() => setHistoryTarget(null)} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}><X size={18} /></button>
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
              <thead>
                <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)' }}>
                  <th style={{ padding: '8px' }}>Date</th>
                  <th style={{ padding: '8px' }}>Type</th>
                  <th style={{ padding: '8px' }}>Change</th>
                  <th style={{ padding: '8px' }}>Balance</th>
                  <th style={{ padding: '8px' }}>Reference</th>
                </tr>
              </thead>
              <tbody>
                {movements.map((mv) => (
                  <tr key={mv.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                    <td style={{ padding: '8px' }}>{new Date(mv.created_at).toLocaleString('en-IN')}</td>
                    <td style={{ padding: '8px', textTransform: 'capitalize' }}>{mv.movement_type.replace(/_/g, ' ')}</td>
                    <td style={{ padding: '8px', fontWeight: 700, color: Number(mv.quantity_change) >= 0 ? '#34D399' : '#F87171' }}>
                      {Number(mv.quantity_change) >= 0 ? '+' : ''}{Number(mv.quantity_change)} {historyTarget.unit}
                    </td>
                    <td style={{ padding: '8px' }}>{Number(mv.balance_after)} {historyTarget.unit}</td>
                    <td style={{ padding: '8px', fontFamily: 'monospace' }}>{mv.reference || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
