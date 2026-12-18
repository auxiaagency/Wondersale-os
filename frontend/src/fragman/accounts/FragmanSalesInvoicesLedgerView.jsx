import React, { useState, useEffect, useCallback } from 'react';
import { Search, Eye, CreditCard, Edit3, History, Trash2 } from 'lucide-react';
import { fetchFragmanSales, recordFragmanDuePayment, fetchFragmanEditLogs, deleteFragmanSaleOrder } from '../api/fragmanApi';
import FragmanReceiptModal from '../pos/FragmanReceiptModal';
import FragmanEditPastBillModal from './FragmanEditPastBillModal';

export default function FragmanSalesInvoicesLedgerView({ currentUser, storeConfig, refreshTick, onUpdated }) {
  const roleName = (currentUser?.role_details?.name || '').toLowerCase();
  const isAdminOrOwner = Boolean(
    currentUser?.is_owner ||
    currentUser?.role_details?.is_owner ||
    currentUser?.role_details?.is_admin ||
    roleName.includes('owner') ||
    roleName.includes('admin')
  );

  const [orders, setOrders] = useState([]);
  const [editLogs, setEditLogs] = useState([]);
  const [showAuditLogs, setShowAuditLogs] = useState(false);
  const [includeSuperseded, setIncludeSuperseded] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [selectedOrder, setSelectedOrder] = useState(null);
  const [editingOrder, setEditingOrder] = useState(null);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchFragmanSales({
        search,
        status: statusFilter,
        include_superseded: includeSuperseded ? 'true' : 'false',
      });
      setOrders(Array.isArray(data) ? data : data?.results || []);
      if (isAdminOrOwner && showAuditLogs) {
        const logs = await fetchFragmanEditLogs();
        setEditLogs(Array.isArray(logs) ? logs : []);
      }
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, includeSuperseded, isAdminOrOwner, showAuditLogs]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders, refreshTick]);

  const handleSettleDue = async (order) => {
    const raw = window.prompt(`Enter due payment collected for ${order.invoice_number} (Due: ₹${order.balance_due}):`, order.balance_due);
    if (!raw) return;
    try {
      await recordFragmanDuePayment(order.id, { amount: raw, payment_method: 'cash' });
      loadOrders();
      onUpdated?.();
    } catch (err) {
      window.alert(err.message);
    }
  };

  const handleDeleteOrder = async (order) => {
    if (!window.confirm(`Permanently delete invoice ${order.invoice_number}? Active batch ml (if still present) will be restored and Accounts & Finance will update immediately.`)) {
      return;
    }
    try {
      await deleteFragmanSaleOrder(order.id);
      loadOrders();
      onUpdated?.();
    } catch (err) {
      window.alert(err.message);
    }
  };

  return (
    <div className="glass-panel fragman-station-root" style={{ padding: '18px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '14px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
        <h3 style={{ margin: 0, fontWeight: 800 }}>
          {showAuditLogs ? 'Fragman Sale Edit Audit Logs' : 'Fragman Sales Invoices Ledger'}
        </h3>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          {isAdminOrOwner && (
            <button
              type="button"
              className={showAuditLogs ? 'btn btn-primary' : 'btn btn-secondary'}
              onClick={() => setShowAuditLogs((v) => !v)}
              style={{ fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
            >
              <History size={14} />
              <span>{showAuditLogs ? 'Back to Invoices' : 'Audit Logs'}</span>
            </button>
          )}
          {!showAuditLogs && (
            <>
              {isAdminOrOwner && (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.78rem', color: 'var(--text-muted)', cursor: 'pointer' }}>
                  <input type="checkbox" checked={includeSuperseded} onChange={(e) => setIncludeSuperseded(e.target.checked)} />
                  <span>Show Superseded</span>
                </label>
              )}
              <select className="form-select" style={{ width: '150px' }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="all">All Statuses</option>
                <option value="completed">Completed</option>
                <option value="partial">Partial (Due)</option>
                <option value="refunded">Refunded</option>
                <option value="cancelled">Cancelled</option>
              </select>
              <div style={{ position: 'relative' }}>
                <Search size={15} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                <input className="form-input" style={{ paddingLeft: '36px', width: '220px' }} placeholder="Invoice, customer, batch..." value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
            </>
          )}
        </div>
      </div>

      {showAuditLogs ? (
        <div style={{ overflowX: 'auto' }}>
          <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
                <th style={{ padding: '10px' }}>Edited At</th>
                <th style={{ padding: '10px' }}>Amended Invoice</th>
                <th style={{ padding: '10px' }}>Original Invoice</th>
                <th style={{ padding: '10px' }}>Edited By</th>
                <th style={{ padding: '10px' }}>Total Change</th>
                <th style={{ padding: '10px' }}>Reason</th>
              </tr>
            </thead>
            <tbody>
              {editLogs.length === 0 ? (
                <tr><td colSpan={6} style={{ padding: '28px', textAlign: 'center', color: 'var(--text-muted)' }}>No sale edit audit logs recorded yet.</td></tr>
              ) : (
                editLogs.map((lg) => (
                  <tr key={lg.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                    <td style={{ padding: '10px', fontSize: '0.82rem' }}>{new Date(lg.created_at).toLocaleString('en-IN')}</td>
                    <td style={{ padding: '10px', fontFamily: 'monospace', fontWeight: 700 }}>{lg.invoice_number}</td>
                    <td style={{ padding: '10px', fontFamily: 'monospace', color: 'var(--text-muted)' }}>{lg.edited_from_invoice}</td>
                    <td style={{ padding: '10px', fontWeight: 600 }}>{lg.edited_by_name}</td>
                    <td style={{ padding: '10px', fontWeight: 700 }}>
                      ₹{lg.changes_summary?.old_total} → <span style={{ color: '#34D399' }}>₹{lg.changes_summary?.new_total}</span>
                    </td>
                    <td style={{ padding: '10px', fontSize: '0.82rem' }}>{lg.reason}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : (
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
                  <tr key={ord.id} style={{ borderBottom: '1px solid var(--border-subtle)', opacity: (ord.is_superseded || ord.status === 'cancelled') ? 0.55 : 1 }}>
                    <td style={{ padding: '10px', fontFamily: 'monospace', fontWeight: 700 }}>
                      <div>{ord.invoice_number}</div>
                      {ord.is_edited_bill && <span className="edited-bill-badge">EDITED</span>}
                      {ord.is_superseded && <span style={{ fontSize: '0.68rem', color: '#F87171', display: 'block' }}>SUPERSEDED</span>}
                      {ord.status === 'cancelled' && <span style={{ fontSize: '0.68rem', color: '#F87171', display: 'block', fontWeight: 800 }}>CANCELLED</span>}
                    </td>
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
                        {Number(ord.balance_due) > 0 && !ord.is_superseded && ord.status !== 'cancelled' && (
                          <button type="button" className="btn btn-primary" style={{ padding: '4px 8px', fontSize: '0.74rem' }} onClick={() => handleSettleDue(ord)}>
                            <CreditCard size={13} /> Collect
                          </button>
                        )}
                        {isAdminOrOwner && !ord.is_superseded && (
                          <button type="button" className="btn btn-secondary" style={{ padding: '4px 8px', fontSize: '0.74rem' }} onClick={() => setEditingOrder(ord)} title="Edit Past Sale (Admin)">
                            <Edit3 size={13} />
                          </button>
                        )}
                        {isAdminOrOwner && (
                          <button type="button" className="btn btn-secondary" style={{ padding: '4px 8px', fontSize: '0.74rem', color: '#F87171' }} onClick={() => handleDeleteOrder(ord)} title="Delete Sale Permanently (Admin)">
                            <Trash2 size={13} />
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
      )}

      {selectedOrder && (
        <FragmanReceiptModal order={selectedOrder} storeConfig={storeConfig} onClose={() => setSelectedOrder(null)} />
      )}

      {editingOrder && (
        <FragmanEditPastBillModal
          order={editingOrder}
          onClose={() => setEditingOrder(null)}
          onSaved={() => {
            loadOrders();
            onUpdated?.();
          }}
        />
      )}
    </div>
  );
}
