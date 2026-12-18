import React, { useState, useEffect, useCallback } from 'react';
import { Trash2 } from 'lucide-react';
import { fetchFragmanCounterPayouts, deleteFragmanCounterPayout } from '../api/fragmanApi';

export default function FragmanCounterPayoutsLedgerView({ currentUser, refreshTick, onUpdated }) {
  const roleName = (currentUser?.role_details?.name || '').toLowerCase();
  const isAdminOrOwner = Boolean(
    currentUser?.is_owner ||
    currentUser?.role_details?.is_owner ||
    currentUser?.role_details?.is_admin ||
    roleName.includes('owner') ||
    roleName.includes('admin')
  );
  const [payouts, setPayouts] = useState([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchFragmanCounterPayouts();
      setPayouts(Array.isArray(res) ? res : res?.results || []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshTick]);

  const handleDelete = async (p) => {
    if (!window.confirm(`Delete counter payout ${p.payout_number} (₹${Number(p.amount).toFixed(2)})?`)) return;
    try {
      await deleteFragmanCounterPayout(p.id);
      load();
      onUpdated?.();
    } catch (err) {
      window.alert(err.message);
    }
  };

  return (
    <div className="glass-panel" style={{ padding: '18px', borderRadius: 'var(--radius-xl)' }}>
      <h3 style={{ margin: '0 0 12px', fontWeight: 800 }}>Fragman Counter Payouts Ledger</h3>
      <div style={{ overflowX: 'auto' }}>
        <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
              <th style={{ padding: '10px' }}>Voucher #</th>
              <th style={{ padding: '10px' }}>Date</th>
              <th style={{ padding: '10px' }}>Paid To</th>
              <th style={{ padding: '10px' }}>Category</th>
              <th style={{ padding: '10px' }}>Mode</th>
              <th style={{ padding: '10px' }}>Amount</th>
              <th style={{ padding: '10px' }}>Reason</th>
              {isAdminOrOwner && <th style={{ padding: '10px', textAlign: 'right' }}>Delete</th>}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={isAdminOrOwner ? 8 : 7} style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)' }}>Loading payouts...</td></tr>
            ) : payouts.length === 0 ? (
              <tr><td colSpan={isAdminOrOwner ? 8 : 7} style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)' }}>No Fragman counter payouts recorded yet.</td></tr>
            ) : (
              payouts.map((p) => (
                <tr key={p.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                  <td style={{ padding: '10px', fontFamily: 'monospace', fontWeight: 700 }}>{p.payout_number}</td>
                  <td style={{ padding: '10px', fontSize: '0.82rem' }}>{new Date(p.paid_at || p.created_at).toLocaleString('en-IN')}</td>
                  <td style={{ padding: '10px', fontWeight: 600 }}>{p.paid_to}</td>
                  <td style={{ padding: '10px' }}>{p.category_display || p.category}</td>
                  <td style={{ padding: '10px', textTransform: 'uppercase', fontSize: '0.78rem' }}>{p.payment_method}</td>
                  <td style={{ padding: '10px', fontWeight: 800, color: '#F87171' }}>₹{Number(p.amount).toFixed(2)}</td>
                  <td style={{ padding: '10px', fontSize: '0.82rem' }}>{p.reason || '-'}</td>
                  {isAdminOrOwner && (
                    <td style={{ padding: '10px', textAlign: 'right' }}>
                      <button type="button" className="btn btn-secondary" style={{ padding: '4px 8px', color: '#F87171' }} onClick={() => handleDelete(p)} title="Delete Payout (Admin)">
                        <Trash2 size={13} />
                      </button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
