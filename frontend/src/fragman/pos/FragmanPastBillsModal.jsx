import React, { useState, useEffect, useCallback } from 'react';
import { X, Search, Eye, CreditCard, Edit3, Trash2, ArrowUpDown, Calendar } from 'lucide-react';
import { fetchFragmanSales, recordFragmanDuePayment, deleteFragmanSaleOrder } from '../api/fragmanApi';
import FragmanReceiptModal from './FragmanReceiptModal';
import FragmanEditPastBillModal from '../accounts/FragmanEditPastBillModal';

export default function FragmanPastBillsModal({ currentUser, storeConfig, onClose, onUpdated }) {
  const roleName = (currentUser?.role_details?.name || '').toLowerCase();
  const isAdminOrOwner = Boolean(
    currentUser?.is_owner ||
    currentUser?.role_details?.is_owner ||
    currentUser?.role_details?.is_admin ||
    roleName.includes('owner') ||
    roleName.includes('admin')
  );

  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [ordering, setOrdering] = useState('desc'); // 'desc' | 'asc'
  const [receiptOrder, setReceiptOrder] = useState(null);
  const [editingOrder, setEditingOrder] = useState(null);

  const loadBills = useCallback(async () => {
    setLoading(true);
    try {
      const params = { ordering };
      if (search.trim()) params.search = search.trim();
      if (startDate) params.start_date = startDate;
      if (endDate) params.end_date = endDate;
      if (paymentMethod !== 'all') params.payment_method = paymentMethod;
      if (statusFilter !== 'all') params.status = statusFilter;
      const res = await fetchFragmanSales(params);
      setOrders(Array.isArray(res) ? res : res?.results || []);
    } catch (err) {
      console.error('Failed to load past bills:', err);
      setOrders([]);
    } finally {
      setLoading(false);
    }
  }, [search, startDate, endDate, paymentMethod, statusFilter, ordering]);

  useEffect(() => {
    loadBills();
  }, [loadBills]);

  const applyPreset = (preset) => {
    const now = new Date();
    const fmt = (d) => d.toISOString().slice(0, 10);
    if (preset === 'today') {
      const t = fmt(now);
      setStartDate(t);
      setEndDate(t);
    } else if (preset === 'week') {
      const start = new Date(now);
      start.setDate(now.getDate() - 6);
      setStartDate(fmt(start));
      setEndDate(fmt(now));
    } else if (preset === 'month') {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      setStartDate(fmt(start));
      setEndDate(fmt(now));
    } else {
      setStartDate('');
      setEndDate('');
    }
  };

  const handleCollectDue = async (ord) => {
    const raw = window.prompt(`Enter due payment collected for ${ord.invoice_number} (Due: ₹${ord.balance_due}):`, ord.balance_due);
    if (!raw) return;
    try {
      await recordFragmanDuePayment(ord.id, { amount: raw, payment_method: 'cash' });
      loadBills();
      onUpdated?.();
    } catch (err) {
      window.alert(err.message);
    }
  };

  const handleDeleteOrder = async (ord) => {
    if (!window.confirm(`Permanently delete invoice ${ord.invoice_number}?`)) return;
    try {
      await deleteFragmanSaleOrder(ord.id);
      loadBills();
      onUpdated?.();
    } catch (err) {
      window.alert(err.message);
    }
  };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.78)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9998, padding: '16px' }}>
      <div className="glass-panel" style={{ width: '100%', maxWidth: '1120px', maxHeight: '90vh', display: 'flex', flexDirection: 'column', gap: '14px', padding: '22px', borderRadius: 'var(--radius-xl)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
          <div>
            <h3 style={{ margin: 0, fontWeight: 800 }}>All Past Fragman Bills</h3>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              Chronological history of all POS bills with search, date range, payment mode &amp; status filters.
            </div>
          </div>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}>
            <X size={20} />
          </button>
        </div>

        {/* Filter Bar */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', padding: '12px', borderRadius: 'var(--radius-lg)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <div style={{ position: 'relative', flex: '1 1 220px' }}>
              <Search size={15} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
              <input
                className="form-input"
                style={{ paddingLeft: '32px' }}
                placeholder="Search invoice #, customer, phone, batch..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <input type="date" className="form-input" style={{ width: '150px' }} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            <input type="date" className="form-input" style={{ width: '150px' }} value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            <select className="form-select" style={{ width: '140px' }} value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
              <option value="all">All Modes</option>
              <option value="cash">Cash</option>
              <option value="upi">UPI</option>
              <option value="card">Card</option>
              <option value="vip_card">VIP Card</option>
              <option value="split">Split</option>
              <option value="partial">Partial (Due)</option>
            </select>
            <select className="form-select" style={{ width: '140px' }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="all">All Statuses</option>
              <option value="completed">Completed</option>
              <option value="partial">Partial</option>
              <option value="refunded">Refunded</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
              <Calendar size={13} color="var(--text-muted)" />
              <button type="button" className="btn btn-secondary" style={{ fontSize: '0.74rem', padding: '4px 9px' }} onClick={() => applyPreset('today')}>Today</button>
              <button type="button" className="btn btn-secondary" style={{ fontSize: '0.74rem', padding: '4px 9px' }} onClick={() => applyPreset('week')}>Last 7 Days</button>
              <button type="button" className="btn btn-secondary" style={{ fontSize: '0.74rem', padding: '4px 9px' }} onClick={() => applyPreset('month')}>This Month</button>
              <button type="button" className="btn btn-secondary" style={{ fontSize: '0.74rem', padding: '4px 9px' }} onClick={() => applyPreset('all')}>All Time</button>
            </div>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ fontSize: '0.76rem', padding: '5px 10px', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
              onClick={() => setOrdering((o) => (o === 'desc' ? 'asc' : 'desc'))}
            >
              <ArrowUpDown size={13} />
              <span>{ordering === 'desc' ? 'Newest First' : 'Oldest First'}</span>
            </button>
          </div>
        </div>

        {/* Chronological Table */}
        <div style={{ flex: 1, overflowY: 'auto', overflowX: 'auto' }}>
          <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
                <th style={{ padding: '10px' }}>Invoice #</th>
                <th style={{ padding: '10px' }}>Date &amp; Time</th>
                <th style={{ padding: '10px' }}>Customer</th>
                <th style={{ padding: '10px' }}>Items</th>
                <th style={{ padding: '10px' }}>Mode</th>
                <th style={{ padding: '10px' }}>Total</th>
                <th style={{ padding: '10px', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={7} style={{ padding: '28px', textAlign: 'center', color: 'var(--text-muted)' }}>Loading bills...</td></tr>
              ) : orders.length === 0 ? (
                <tr><td colSpan={7} style={{ padding: '28px', textAlign: 'center', color: 'var(--text-muted)' }}>No bills match the selected filters.</td></tr>
              ) : (
                orders.map((ord) => (
                  <tr key={ord.id} style={{ borderBottom: '1px solid var(--border-subtle)', opacity: ord.status === 'cancelled' ? 0.55 : 1 }}>
                    <td style={{ padding: '10px', fontFamily: 'monospace', fontWeight: 700, fontSize: '0.82rem' }}>
                      {ord.invoice_number}
                      {ord.status === 'cancelled' && <span style={{ display: 'block', color: '#F87171', fontSize: '0.68rem' }}>CANCELLED</span>}
                    </td>
                    <td style={{ padding: '10px', fontSize: '0.8rem', whiteSpace: 'nowrap' }}>
                      {new Date(ord.created_at).toLocaleString('en-IN')}
                    </td>
                    <td style={{ padding: '10px' }}>
                      <div style={{ fontWeight: 600 }}>{ord.customer_name || 'Walk-in'}</div>
                      <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>{ord.customer_phone || '-'}</div>
                    </td>
                    <td style={{ padding: '10px', fontSize: '0.78rem' }}>
                      {(ord.items || []).map((it, i) => <div key={i}>{it.item_name} × {it.quantity}</div>)}
                    </td>
                    <td style={{ padding: '10px', textTransform: 'uppercase', fontSize: '0.76rem', fontWeight: 700 }}>{ord.payment_method}</td>
                    <td style={{ padding: '10px', fontWeight: 800 }}>
                      ₹{Number(ord.total_amount).toFixed(2)}
                      {Number(ord.balance_due) > 0 && <div style={{ fontSize: '0.7rem', color: '#F87171' }}>Due: ₹{Number(ord.balance_due).toFixed(0)}</div>}
                    </td>
                    <td style={{ padding: '10px', textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', gap: '5px' }}>
                        {Number(ord.balance_due) > 0 && ord.status !== 'cancelled' && (
                          <button type="button" className="btn btn-primary" style={{ padding: '4px 7px', fontSize: '0.72rem' }} onClick={() => handleCollectDue(ord)}>
                            <CreditCard size={12} />
                          </button>
                        )}
                        <button type="button" className="btn btn-secondary" style={{ padding: '4px 8px', fontSize: '0.74rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }} onClick={() => setReceiptOrder(ord)}>
                          <Eye size={13} /> Receipt
                        </button>
                        {isAdminOrOwner && (
                          <>
                            <button type="button" className="btn btn-secondary" style={{ padding: '4px 7px', color: '#F59E0B' }} onClick={() => setEditingOrder(ord)} title="Edit Bill">
                              <Edit3 size={13} />
                            </button>
                            <button type="button" className="btn btn-secondary" style={{ padding: '4px 7px', color: '#F87171' }} onClick={() => handleDeleteOrder(ord)} title="Delete Bill">
                              <Trash2 size={13} />
                            </button>
                          </>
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

      {receiptOrder && (
        <FragmanReceiptModal order={receiptOrder} storeConfig={storeConfig} onClose={() => setReceiptOrder(null)} />
      )}
      {editingOrder && (
        <FragmanEditPastBillModal
          order={editingOrder}
          onClose={() => setEditingOrder(null)}
          onSaved={() => {
            setEditingOrder(null);
            loadBills();
            onUpdated?.();
          }}
        />
      )}
    </div>
  );
}
