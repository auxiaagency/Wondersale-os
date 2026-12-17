import React, { useState, useEffect, useCallback } from 'react';
import { Search, Eye, CheckCircle2, CreditCard } from 'lucide-react';
import { fetchFragmanSales, recordFragmanDuePayment } from '../api/fragmanApi';
import FragmanReceiptModal from '../pos/FragmanReceiptModal';

export default function FragmanSalesInvoicesLedgerView({ storeConfig, refreshTick }) {
  const [orders, setOrders] = useState([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [selectedOrder, setSelectedOrder] = useState(null);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchFragmanSales({ search, status: statusFilter });
      setOrders(Array.isArray(data) ? data : data?.results || []);
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders, refreshTick]);

  const handleSettleDue = async (order) => {
    const raw = window.prompt(`Enter due payment collected for ${order.invoice_number} (Due: ₹${order.balance_due}):`, order.balance_due);
    if (!raw) return;
    try {
      await recordFragmanDuePayment(order.id, { amount: raw, payment_method: 'cash' });
      loadOrders();
    } catch (err) {
      window.alert(err.message);
    }
  };

  return (
    <div className="glass-panel fragman-station-root" style={{ padding: '18px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '14px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
        <h3 style={{ margin: 0, fontWeight: 800 }}>Fragman Sales Invoices Ledger</h3>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <select className="form-select" style={{ width: '150px' }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">All Statuses</option>
            <option value="completed">Completed</option>
            <option value="partial">Partial (Due)</option>
            <option value="refunded">Refunded</option>
          </select>
          <div style={{ position: 'relative' }}>
            <Search size={15} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input className="form-input" style={{ paddingLeft: '32px', width: '220px' }} placeholder="Invoice, customer, batch..." value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        </div>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
              <th style={{ padding: '10px' }}>Invoice #</th>
              <th style={{ padding: '10px' }}>Date</th>
              <th style={{ padding: '10px' }}>Customer</th>
              <th style={{ padding: '10px' }}>Items &amp; Batches</th>
              <th style={{ padding: '10px' }}>Mode</th>
              <th style={{ padding: '10px' }}>Total</th>
              <th style={{ padding: '10px' }}>Due</th>
              <th style={{ padding: '10px', textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={8} style={{ padding: '28px', textAlign: 'center', color: 'var(--text-muted)' }}>Loading invoices...</td></tr>
            ) : orders.length === 0 ? (
              <tr><td colSpan={8} style={{ padding: '28px', textAlign: 'center', color: 'var(--text-muted)' }}>No invoices found.</td></tr>
            ) : (
              orders.map((ord) => (
                <tr key={ord.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                  <td style={{ padding: '10px', fontFamily: 'monospace', fontWeight: 700 }}>{ord.invoice_number}</td>
                  <td style={{ padding: '10px', fontSize: '0.82rem' }}>{new Date(ord.created_at).toLocaleString('en-IN')}</td>
                  <td style={{ padding: '10px' }}>{ord.customer_name || ord.customer_phone || 'Walk-in'}</td>
                  <td style={{ padding: '10px', fontSize: '0.8rem' }}>
                    {(ord.items || []).map((it, i) => (
                      <div key={i}>{it.item_name} × {it.quantity} ({it.batch_number_snapshot || '-'})</div>
                    ))}
                  </td>
                  <td style={{ padding: '10px', textTransform: 'uppercase', fontSize: '0.78rem', fontWeight: 700 }}>{ord.payment_method}</td>
                  <td style={{ padding: '10px', fontWeight: 800 }}>₹{Number(ord.total_amount).toFixed(2)}</td>
                  <td style={{ padding: '10px', fontWeight: 700, color: Number(ord.balance_due) > 0 ? '#F87171' : '#34D399' }}>
                    ₹{Number(ord.balance_due || 0).toFixed(2)}
                  </td>
                  <td style={{ padding: '10px', textAlign: 'right' }}>
                    <div style={{ display: 'inline-flex', gap: '6px' }}>
                      {Number(ord.balance_due) > 0 && (
                        <button type="button" className="btn btn-primary" style={{ padding: '4px 8px', fontSize: '0.74rem' }} onClick={() => handleSettleDue(ord)}>
                          <CreditCard size={13} /> Collect
                        </button>
                      )}
                      <button type="button" className="btn btn-secondary" style={{ padding: '4px 8px', fontSize: '0.74rem' }} onClick={() => setSelectedOrder(ord)}>
                        <Eye size={13} /> Receipt
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {selectedOrder && (
        <FragmanReceiptModal order={selectedOrder} storeConfig={storeConfig} onClose={() => setSelectedOrder(null)} />
      )}
    </div>
  );
}
