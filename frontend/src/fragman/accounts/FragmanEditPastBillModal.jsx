import React, { useState, useEffect } from 'react';
import { X, Plus, Trash2, Save, AlertCircle } from 'lucide-react';
import { fetchFragmanPresets, editFragmanSaleOrder, deleteFragmanSaleOrder } from '../api/fragmanApi';

export default function FragmanEditPastBillModal({ order, onClose, onSaved }) {
  const [presets, setPresets] = useState([]);
  const [customerName, setCustomerName] = useState(order?.customer_name || '');
  const [customerPhone, setCustomerPhone] = useState(order?.customer_phone || '');
  const [paymentMethod, setPaymentMethod] = useState(order?.payment_method || 'cash');
  const [discountAmount, setDiscountAmount] = useState(String(order?.discount_amount || '0'));
  const [amountPaid, setAmountPaid] = useState(String(order?.amount_paid || order?.total_amount || '0'));
  const [status, setStatus] = useState(order?.status || 'completed');
  const [notes, setNotes] = useState(order?.notes || '');
  const [reason, setReason] = useState('');
  const [items, setItems] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetchFragmanPresets().then((res) => {
      setPresets(Array.isArray(res) ? res : res?.results || []);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!order) return;
    setItems(
      (order.items || []).map((it) => ({
        preset_id: it.preset ? String(it.preset) : '',
        batch_id: it.batch ? String(it.batch) : '',
        bottle_size_ml: String(Number(it.bottle_size_ml_snapshot || 50)),
        quantity: String(it.quantity || 1),
        unit_selling_price: String(it.unit_selling_price || 0),
        item_name: it.item_name,
      }))
    );
  }, [order]);

  if (!order) return null;

  const subtotal = items.reduce(
    (sum, it) => sum + (parseFloat(it.unit_selling_price) || 0) * (parseInt(it.quantity, 10) || 0),
    0
  );
  const grandTotal = Math.max(0, subtotal - (parseFloat(discountAmount) || 0));

  const handleSave = async (e) => {
    e.preventDefault();
    if (!reason.trim()) {
      setError('Please enter a reason for editing this sale (required for audit log).');
      return;
    }
    if (items.length === 0) {
      setError('Bill must contain at least one item.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const payload = {
        customer_name: customerName,
        customer_phone: customerPhone,
        payment_method: paymentMethod,
        discount_amount: parseFloat(discountAmount || 0).toFixed(2),
        amount_paid: parseFloat(amountPaid || grandTotal).toFixed(2),
        status,
        notes,
        reason: reason.trim(),
        items: items.map((it) => ({
          preset_id: it.preset_id ? Number(it.preset_id) : null,
          batch_id: it.batch_id ? Number(it.batch_id) : null,
          bottle_size_ml: Number(it.bottle_size_ml),
          quantity: Number(it.quantity),
          unit_selling_price: parseFloat(it.unit_selling_price || 0).toFixed(2),
          item_name: it.item_name || '',
        })),
      };
      const updated = await editFragmanSaleOrder(order.id, payload);
      onSaved?.(updated);
      onClose();
    } catch (err) {
      setError(err.message || 'Failed to update sale.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteBill = async () => {
    if (!window.confirm(`Permanently delete invoice ${order.invoice_number}? Active batch ml (if still present) will be restored and Accounts & Finance will update immediately.`)) {
      return;
    }
    setSaving(true);
    setError('');
    try {
      await deleteFragmanSaleOrder(order.id);
      onSaved?.({ deleted: true, id: order.id });
      onClose();
    } catch (err) {
      setError(err.message || 'Failed to delete sale.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.78)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
      <form onSubmit={handleSave} className="glass-panel" style={{ width: '100%', maxWidth: '720px', maxHeight: '90vh', overflowY: 'auto', padding: '24px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h3 style={{ margin: 0, fontWeight: 800 }}>Edit Past Sale: {order.invoice_number}</h3>
            <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
              Supersedes original bill, adjusts batch ml, updates Accounts &amp; Finance, and records an immutable Audit Log.
            </div>
          </div>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}><X size={18} /></button>
        </div>

        {error && (
          <div style={{ padding: '10px 12px', borderRadius: 'var(--radius-md)', background: 'rgba(239,68,68,0.16)', color: '#FCA5A5', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.84rem' }}>
            <AlertCircle size={15} />
            <span>{error}</span>
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px' }}>
          <div>
            <label style={{ fontSize: '0.76rem', fontWeight: 600 }}>Customer Name</label>
            <input className="form-input" value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
          </div>
          <div>
            <label style={{ fontSize: '0.76rem', fontWeight: 600 }}>Customer Phone</label>
            <input className="form-input" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} />
          </div>
          <div>
            <label style={{ fontSize: '0.76rem', fontWeight: 600 }}>Bill Status</label>
            <select className="form-select" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="completed">Completed</option>
              <option value="partial">Partial (Due)</option>
              <option value="cancelled">Cancelled (Void)</option>
            </select>
          </div>
        </div>

        {/* Items */}
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <label style={{ fontSize: '0.8rem', fontWeight: 700 }}>Line Items</label>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ fontSize: '0.75rem', padding: '4px 9px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
              onClick={() => setItems([...items, { preset_id: presets[0] ? String(presets[0].id) : '', batch_id: '', bottle_size_ml: '50', quantity: '1', unit_selling_price: '0' }])}
            >
              <Plus size={13} /> Add Item
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {items.map((it, idx) => (
              <div key={idx} style={{ display: 'grid', gridTemplateColumns: '2fr 0.9fr 0.8fr 1fr auto', gap: '8px', alignItems: 'center' }}>
                <select
                  className="form-select"
                  required={status !== 'cancelled' && !it.item_name}
                  value={it.preset_id}
                  onChange={(e) => {
                    const next = [...items];
                    next[idx].preset_id = e.target.value;
                    next[idx].batch_id = '';
                    setItems(next);
                  }}
                >
                  <option value="">
                    {it.item_name ? `${it.item_name} (Deleted Preset)` : 'Select Fragrance...'}
                  </option>
                  {presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <input
                  type="number"
                  step="0.1"
                  className="form-input"
                  placeholder="ml"
                  value={it.bottle_size_ml}
                  onChange={(e) => {
                    const next = [...items];
                    next[idx].bottle_size_ml = e.target.value;
                    setItems(next);
                  }}
                />
                <input
                  type="number"
                  min="1"
                  className="form-input"
                  placeholder="Qty"
                  value={it.quantity}
                  onChange={(e) => {
                    const next = [...items];
                    next[idx].quantity = e.target.value;
                    setItems(next);
                  }}
                />
                <input
                  type="number"
                  step="0.01"
                  className="form-input"
                  placeholder="Price ₹"
                  value={it.unit_selling_price}
                  onChange={(e) => {
                    const next = [...items];
                    next[idx].unit_selling_price = e.target.value;
                    setItems(next);
                  }}
                />
                <button type="button" className="btn btn-secondary" style={{ color: '#F87171', padding: '6px 8px' }} onClick={() => setItems(items.filter((_, i) => i !== idx))}>
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px' }}>
          <div>
            <label style={{ fontSize: '0.76rem', fontWeight: 600 }}>Payment Mode</label>
            <select className="form-select" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
              <option value="cash">Cash</option>
              <option value="upi">UPI</option>
              <option value="card">Card</option>
              <option value="partial">Partial (Due)</option>
            </select>
          </div>
          <div>
            <label style={{ fontSize: '0.76rem', fontWeight: 600 }}>Discount (₹)</label>
            <input type="number" step="0.01" className="form-input" value={discountAmount} onChange={(e) => setDiscountAmount(e.target.value)} />
          </div>
          <div>
            <label style={{ fontSize: '0.76rem', fontWeight: 600 }}>Amount Paid (₹)</label>
            <input type="number" step="0.01" className="form-input" value={amountPaid} onChange={(e) => setAmountPaid(e.target.value)} />
          </div>
        </div>

        <div>
          <label style={{ fontSize: '0.76rem', fontWeight: 700, color: '#FB7185' }}>Mandatory Audit Reason *</label>
          <input required className="form-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g., Corrected bottle size or customer discount" />
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '6px', borderTop: '1px solid var(--border-subtle)' }}>
          <div style={{ fontWeight: 800, fontSize: '1rem' }}>
            New Total: <span style={{ color: '#34D399' }}>₹{grandTotal.toFixed(2)}</span>
          </div>
          <div style={{ display: 'flex', gap: '10px' }}>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={saving}
              onClick={handleDeleteBill}
              style={{ color: '#F87171', borderColor: 'rgba(239,68,68,0.35)', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
              title="Permanently delete this bill (Admin Only)"
            >
              <Trash2 size={14} />
              <span>Delete Bill</span>
            </button>
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={saving} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <Save size={15} />
              <span>{saving ? 'Saving...' : 'Save Amended Bill'}</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
