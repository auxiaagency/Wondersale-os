import React, { useState, useEffect, useCallback } from 'react';
import { Plus, CheckCircle2, Trash2 } from 'lucide-react';
import { fetchFragmanOwnerExpenses, createFragmanOwnerExpense, markFragmanOwnerExpensePaid, deleteFragmanOwnerExpense } from '../api/fragmanApi';

export default function FragmanOwnerExpenseLedger({ currentUser, refreshTick, onUpdated }) {
  const roleName = (currentUser?.role_details?.name || '').toLowerCase();
  const isAdminOrOwner = Boolean(
    currentUser?.is_owner ||
    currentUser?.role_details?.is_owner ||
    currentUser?.role_details?.is_admin ||
    roleName.includes('owner') ||
    roleName.includes('admin')
  );
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState({ title: '', vendor_name: '', amount: '', expense_date: new Date().toISOString().slice(0, 10), payment_status: 'paid', notes: '' });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchFragmanOwnerExpenses();
      setRecords(Array.isArray(res) ? res : res?.results || []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshTick]);

  const handleAdd = async (e) => {
    e.preventDefault();
    const fd = new FormData();
    Object.entries(form).forEach(([k, v]) => fd.append(k, v));
    await createFragmanOwnerExpense(fd);
    setForm({ title: '', vendor_name: '', amount: '', expense_date: new Date().toISOString().slice(0, 10), payment_status: 'paid', notes: '' });
    load();
    onUpdated?.();
  };

  const handleDelete = async (r) => {
    if (!window.confirm(`Delete owner expense ${r.record_number} (${r.title})?`)) return;
    try {
      await deleteFragmanOwnerExpense(r.id);
      load();
      onUpdated?.();
    } catch (err) {
      window.alert(err.message);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <form onSubmit={handleAdd} className="glass-panel" style={{ padding: '18px', borderRadius: 'var(--radius-xl)', display: 'grid', gridTemplateColumns: '2fr 1.5fr 1fr 1fr auto', gap: '10px', alignItems: 'end' }}>
        <div>
          <label style={{ fontSize: '0.76rem', fontWeight: 600 }}>Expense Title *</label>
          <input required className="form-input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Bottle Supplier Advance" />
        </div>
        <div>
          <label style={{ fontSize: '0.76rem', fontWeight: 600 }}>Vendor</label>
          <input className="form-input" value={form.vendor_name} onChange={(e) => setForm({ ...form, vendor_name: e.target.value })} />
        </div>
        <div>
          <label style={{ fontSize: '0.76rem', fontWeight: 600 }}>Amount (₹) *</label>
          <input type="number" step="0.01" required className="form-input" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
        </div>
        <div>
          <label style={{ fontSize: '0.76rem', fontWeight: 600 }}>Status</label>
          <select className="form-select" value={form.payment_status} onChange={(e) => setForm({ ...form, payment_status: e.target.value })}>
            <option value="paid">Paid</option>
            <option value="pending">Pending</option>
          </select>
        </div>
        <button type="submit" className="btn btn-primary" style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
          <Plus size={15} /> Add
        </button>
      </form>

      <div className="glass-panel" style={{ padding: '18px', borderRadius: 'var(--radius-xl)', overflowX: 'auto' }}>
        <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
              <th style={{ padding: '10px' }}>Ref #</th>
              <th style={{ padding: '10px' }}>Date</th>
              <th style={{ padding: '10px' }}>Title</th>
              <th style={{ padding: '10px' }}>Vendor</th>
              <th style={{ padding: '10px' }}>Amount</th>
              <th style={{ padding: '10px' }}>Status</th>
              <th style={{ padding: '10px', textAlign: 'right' }}>Action</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)' }}>Loading...</td></tr>
            ) : records.length === 0 ? (
              <tr><td colSpan={7} style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)' }}>No Fragman owner expenses yet.</td></tr>
            ) : (
              records.map((r) => (
                <tr key={r.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                  <td style={{ padding: '10px', fontFamily: 'monospace', fontWeight: 700 }}>{r.record_number}</td>
                  <td style={{ padding: '10px' }}>{r.expense_date}</td>
                  <td style={{ padding: '10px', fontWeight: 700 }}>{r.title}</td>
                  <td style={{ padding: '10px' }}>{r.vendor_name || '-'}</td>
                  <td style={{ padding: '10px', fontWeight: 800 }}>₹{Number(r.amount).toFixed(2)}</td>
                  <td style={{ padding: '10px' }}>{r.payment_status.toUpperCase()}</td>
                  <td style={{ padding: '10px', textAlign: 'right' }}>
                    <div style={{ display: 'inline-flex', gap: '6px', alignItems: 'center' }}>
                      {r.payment_status === 'pending' && (
                        <button type="button" className="btn btn-primary" style={{ padding: '4px 8px', fontSize: '0.75rem' }} onClick={() => markFragmanOwnerExpensePaid(r.id).then(() => { load(); onUpdated?.(); })}>
                          <CheckCircle2 size={13} /> Mark Paid
                        </button>
                      )}
                      {isAdminOrOwner && (
                        <button type="button" className="btn btn-secondary" style={{ padding: '4px 8px', color: '#F87171' }} onClick={() => handleDelete(r)} title="Delete Owner Expense (Admin)">
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
