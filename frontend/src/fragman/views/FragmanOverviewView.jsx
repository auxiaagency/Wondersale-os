import React, { useState, useEffect, useCallback } from 'react';
import {
  Droplets,
  Layers,
  Receipt,
  AlertTriangle,
  Search,
  RotateCcw,
  Eye,
  FlaskConical,
  Store,
  Archive,
  X,
  Trash2,
  Edit3,
} from 'lucide-react';
import {
  fetchFragmanOverview,
  fetchFragmanBatches,
  fetchFragmanSales,
  reverseFragmanBatch,
  deleteFragmanBatch,
  toggleFragmanBatchLocation,
  deleteFragmanSaleOrder,
} from '../api/fragmanApi';
import FragmanReceiptModal from '../pos/FragmanReceiptModal';
import FragmanEditPastBillModal from '../accounts/FragmanEditPastBillModal';

export default function FragmanOverviewView({ currentUser, storeConfig, refreshTick, onNavigateTab, onUpdated }) {
  const roleName = (currentUser?.role_details?.name || '').toLowerCase();
  const isAdminOrOwner = Boolean(
    currentUser?.is_owner ||
    currentUser?.role_details?.is_owner ||
    currentUser?.role_details?.is_admin ||
    roleName.includes('owner') ||
    roleName.includes('admin')
  );
  const [subTab, setSubTab] = useState('batches'); // 'batches' | 'finished_oil' | 'sales'
  const [overview, setOverview] = useState(null);
  const [batches, setBatches] = useState([]);
  const [sales, setSales] = useState([]);
  const [search, setSearch] = useState('');
  const [batchStatusFilter, setBatchStatusFilter] = useState('all');
  const [locationFilter, setLocationFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [togglingId, setTogglingId] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [selectedReceiptOrder, setSelectedReceiptOrder] = useState(null);
  const [editingOrder, setEditingOrder] = useState(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, bts, sls] = await Promise.all([
        fetchFragmanOverview(),
        fetchFragmanBatches({ search, status: batchStatusFilter, location: locationFilter }),
        fetchFragmanSales({ search }),
      ]);
      setOverview(ov);
      setBatches(Array.isArray(bts) ? bts : bts?.results || []);
      setSales(Array.isArray(sls) ? sls : sls?.results || []);
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    } finally {
      setLoading(false);
    }
  }, [search, batchStatusFilter, locationFilter]);

  useEffect(() => {
    loadAll();
  }, [loadAll, refreshTick]);

  const handleReverseBatch = async (batch) => {
    const reason = window.prompt(`Reverse batch ${batch.batch_number}? Enter reason:`, 'Batch entry mistake');
    if (reason === null) return;
    try {
      await reverseFragmanBatch(batch.id, reason);
      setFeedback({ type: 'success', msg: `Batch ${batch.batch_number} reversed and raw materials restored.` });
      loadAll();
      onUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    }
  };

  const handleDeleteBatch = async (batch) => {
    if (!window.confirm(`Permanently delete batch ${batch.batch_number} (${batch.preset_name_snapshot})?`)) {
      return;
    }
    try {
      await deleteFragmanBatch(batch.id);
      setFeedback({ type: 'success', msg: `Deleted batch ${batch.batch_number}.` });
      loadAll();
      onUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    }
  };

  const handleDeleteSale = async (ord) => {
    if (!window.confirm(`Permanently delete invoice ${ord.invoice_number}? Active batch ml (if still present) will be restored and Accounts & Finance will update immediately.`)) {
      return;
    }
    try {
      await deleteFragmanSaleOrder(ord.id);
      setFeedback({ type: 'success', msg: `Deleted invoice ${ord.invoice_number}. Accounts & Finance updated.` });
      loadAll();
      onUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    }
  };

  const handleToggleLocation = async (batch) => {
    setTogglingId(batch.id);
    try {
      const nextLoc = batch.location === 'storage' ? 'store' : 'storage';
      await toggleFragmanBatchLocation(batch.id, nextLoc);
      loadAll();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    } finally {
      setTogglingId(null);
    }
  };

  const finishedByPerfume = overview?.finished_by_perfume || [];

  return (
    <div className="fragman-station-root" style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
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
            alignItems: 'center',
          }}
        >
          <span>{feedback.msg}</span>
          <button type="button" onClick={() => setFeedback(null)} style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer' }}>
            <X size={16} />
          </button>
        </div>
      )}

      {/* KPI Cards (Finished Perfume Oil in ml — not bottles) */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px' }}>
        <div className="glass-panel" style={{ padding: '16px 18px', borderRadius: 'var(--radius-lg)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)', fontSize: '0.8rem', fontWeight: 600 }}>
            <span>Raw Oils / Alcohol</span>
            <Droplets size={16} color="#E11D48" />
          </div>
          <div style={{ fontSize: '1.35rem', fontWeight: 800, marginTop: '6px' }}>
            {Number(overview?.oils_stock_ml || 0).toFixed(0)} ml / {Number(overview?.alcohol_stock_ml || 0).toFixed(0)} ml
          </div>
          <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: '4px' }}>
            Raw Value: ₹{Number(overview?.raw_inventory_value || 0).toLocaleString('en-IN')}
          </div>
        </div>

        <div className="glass-panel" style={{ padding: '16px 18px', borderRadius: 'var(--radius-lg)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)', fontSize: '0.8rem', fontWeight: 600 }}>
            <span>Finished Perfume Oil In Stock</span>
            <FlaskConical size={16} color="#3B82F6" />
          </div>
          <div style={{ fontSize: '1.5rem', fontWeight: 800, marginTop: '6px' }}>
            {Number(overview?.finished_oil_ml || 0).toFixed(0)} ml
          </div>
          <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: '4px' }}>
            In Store: {Number(overview?.in_store_ml || 0).toFixed(0)} ml &bull; Storage: {Number(overview?.in_storage_ml || 0).toFixed(0)} ml
          </div>
        </div>

        <div className="glass-panel" style={{ padding: '16px 18px', borderRadius: 'var(--radius-lg)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)', fontSize: '0.8rem', fontWeight: 600 }}>
            <span>Total Fragman Sales</span>
            <Receipt size={16} color="#10B981" />
          </div>
          <div style={{ fontSize: '1.5rem', fontWeight: 800, marginTop: '6px', color: '#10B981' }}>
            ₹{Number(overview?.total_revenue || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
          </div>
          <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: '4px' }}>
            {overview?.total_sales_count || 0} invoices &bull; {overview?.active_batches_count || 0} active batches
          </div>
        </div>

        <div className="glass-panel" style={{ padding: '16px 18px', borderRadius: 'var(--radius-lg)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)', fontSize: '0.8rem', fontWeight: 600 }}>
            <span>Low Stock Alerts</span>
            <AlertTriangle size={16} color="#F59E0B" />
          </div>
          <div style={{ fontSize: '1.5rem', fontWeight: 800, marginTop: '6px', color: (overview?.low_stock_count || 0) > 0 ? '#F59E0B' : 'var(--text-primary)' }}>
            {overview?.low_stock_count || 0}
          </div>
          <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: '4px' }}>
            Raw materials below threshold
          </div>
        </div>
      </div>

      {/* Sub-Tabs & Search */}
      <div className="glass-panel" style={{ padding: '14px 18px', borderRadius: 'var(--radius-lg)', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px', alignItems: 'center' }}>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {[
            { id: 'batches', label: `Finished Batches (${batches.length})`, icon: Layers },
            { id: 'finished_oil', label: `Finished Oil Inventory (${finishedByPerfume.length})`, icon: Droplets },
            { id: 'sales', label: `All Fragman Sales (${sales.length})`, icon: Receipt },
          ].map((t) => {
            const Icon = t.icon;
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={active ? 'btn btn-primary' : 'btn btn-secondary'}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '7px', fontSize: '0.84rem' }}
              >
                <Icon size={15} />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          {subTab === 'batches' && (
            <>
              <select
                className="form-select"
                value={locationFilter}
                onChange={(e) => setLocationFilter(e.target.value)}
                style={{ width: '150px' }}
              >
                <option value="all">All Locations</option>
                <option value="store">In Store</option>
                <option value="storage">In Storage</option>
              </select>
              <select
                className="form-select"
                value={batchStatusFilter}
                onChange={(e) => setBatchStatusFilter(e.target.value)}
                style={{ width: '150px' }}
              >
                <option value="all">All Statuses</option>
                <option value="active">Active Only</option>
                <option value="depleted">Depleted</option>
                <option value="reversed">Reversed</option>
              </select>
            </>
          )}
          <div style={{ position: 'relative' }}>
            <Search size={15} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input
              type="text"
              className="form-input"
              placeholder="Search batch ID, perfume, invoice..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ paddingLeft: '36px', width: '240px' }}
            />
          </div>
          {onNavigateTab && (
            <button type="button" className="btn btn-primary" onClick={() => onNavigateTab('presets')} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <FlaskConical size={15} />
              <span>Make Batch</span>
            </button>
          )}
        </div>
      </div>

      {/* Content Tables */}
      <div className="glass-panel" style={{ padding: '18px', borderRadius: 'var(--radius-xl)', overflowX: 'auto' }}>
        {loading ? (
          <div style={{ padding: '40px', textAlign: 'center', color: 'var(--text-muted)' }}>Loading Fragman records...</div>
        ) : subTab === 'batches' ? (
          <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
                <th style={{ padding: '10px' }}>Batch ID</th>
                <th style={{ padding: '10px' }}>Perfume</th>
                <th style={{ padding: '10px' }}>Date Made</th>
                <th style={{ padding: '10px' }}>Finished Oil Qty (ml)</th>
                <th style={{ padding: '10px' }}>Location (Store / Storage)</th>
                <th style={{ padding: '10px' }}>Cost / ml</th>
                <th style={{ padding: '10px' }}>Status</th>
                <th style={{ padding: '10px', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {batches.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)' }}>
                    No production batches yet. Go to <strong>Perfume Presets &amp; Batches</strong> to blend a batch.
                  </td>
                </tr>
              ) : (
                batches.map((b) => {
                  const remMl = Number(b.volume_remaining_ml || 0);
                  const prodMl = Number(b.volume_produced_ml || b.total_volume_ml || 0);
                  const isStorage = b.location === 'storage';
                  return (
                    <tr key={b.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                      <td style={{ padding: '10px', fontWeight: 700, fontFamily: 'monospace' }}>{b.batch_number}</td>
                      <td style={{ padding: '10px', fontWeight: 700 }}>{b.preset_name_snapshot}</td>
                      <td style={{ padding: '10px', fontSize: '0.82rem' }}>
                        {new Date(b.made_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      </td>
                      <td style={{ padding: '10px', fontWeight: 800, color: remMl > 0 ? '#38BDF8' : 'var(--text-muted)' }}>
                        {remMl.toFixed(0)} ml <span style={{ fontSize: '0.74rem', fontWeight: 500, color: 'var(--text-muted)' }}>/ {prodMl.toFixed(0)} ml</span>
                      </td>
                      <td style={{ padding: '10px' }}>
                        <button
                          type="button"
                          disabled={togglingId === b.id || b.status === 'reversed'}
                          onClick={() => handleToggleLocation(b)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            padding: '5px 11px',
                            borderRadius: '999px',
                            border: isStorage ? '1px solid rgba(245,158,11,0.45)' : '1px solid rgba(16,185,129,0.45)',
                            background: isStorage ? 'rgba(245,158,11,0.14)' : 'rgba(16,185,129,0.14)',
                            color: isStorage ? '#FBBF24' : '#34D399',
                            fontSize: '0.76rem',
                            fontWeight: 700,
                            cursor: b.status === 'reversed' ? 'not-allowed' : 'pointer',
                            transition: 'all 0.2s ease',
                          }}
                          title="Click to toggle between In Store and In Storage"
                        >
                          {isStorage ? <Archive size={13} /> : <Store size={13} />}
                          <span>{isStorage ? 'In Storage' : 'In Store'}</span>
                        </button>
                      </td>
                      <td style={{ padding: '10px', fontWeight: 600 }}>₹{Number(b.cost_per_ml || 0).toFixed(2)}/ml</td>
                      <td style={{ padding: '10px' }}>
                        <span
                          style={{
                            padding: '3px 9px',
                            borderRadius: '999px',
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            background: b.status === 'active' ? 'rgba(16,185,129,0.16)' : b.status === 'depleted' ? 'rgba(148,163,184,0.18)' : 'rgba(239,68,68,0.16)',
                            color: b.status === 'active' ? '#34D399' : b.status === 'depleted' ? '#94A3B8' : '#F87171',
                          }}
                        >
                          {b.status.toUpperCase()}
                        </span>
                      </td>
                      <td style={{ padding: '10px', textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: '6px', alignItems: 'center' }}>
                          {b.status === 'active' && remMl === prodMl && prodMl > 0 && (
                            <button
                              type="button"
                              onClick={() => handleReverseBatch(b)}
                              className="btn btn-secondary"
                              style={{ fontSize: '0.75rem', padding: '5px 10px', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
                            >
                              <RotateCcw size={13} />
                              <span>Reverse</span>
                            </button>
                          )}
                          {isAdminOrOwner && (
                            <button
                              type="button"
                              onClick={() => handleDeleteBatch(b)}
                              className="btn btn-secondary"
                              style={{ fontSize: '0.75rem', padding: '5px 8px', color: '#F87171' }}
                              title="Delete Batch (Admin Only)"
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        ) : subTab === 'finished_oil' ? (
          <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
                <th style={{ padding: '10px' }}>Perfume Name</th>
                <th style={{ padding: '10px' }}>Active Batches</th>
                <th style={{ padding: '10px' }}>In Store (ml)</th>
                <th style={{ padding: '10px' }}>In Storage (ml)</th>
                <th style={{ padding: '10px' }}>Total Finished Oil (ml)</th>
              </tr>
            </thead>
            <tbody>
              {finishedByPerfume.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)' }}>
                    No finished perfume oil in stock yet. Blend a batch under <strong>Perfume Presets &amp; Batches</strong>.
                  </td>
                </tr>
              ) : (
                finishedByPerfume.map((pf) => (
                  <tr key={pf.perfume_name} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                    <td style={{ padding: '10px', fontWeight: 800, fontSize: '0.96rem' }}>{pf.perfume_name}</td>
                    <td style={{ padding: '10px' }}>{pf.active_batches}</td>
                    <td style={{ padding: '10px', fontWeight: 700, color: '#34D399' }}>{Number(pf.in_store_ml).toFixed(0)} ml</td>
                    <td style={{ padding: '10px', fontWeight: 700, color: '#FBBF24' }}>{Number(pf.in_storage_ml).toFixed(0)} ml</td>
                    <td style={{ padding: '10px', fontWeight: 900, color: '#38BDF8' }}>{Number(pf.total_ml).toFixed(0)} ml</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        ) : (
          <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
                <th style={{ padding: '10px' }}>Invoice #</th>
                <th style={{ padding: '10px' }}>Date &amp; Time</th>
                <th style={{ padding: '10px' }}>Customer</th>
                <th style={{ padding: '10px' }}>Sold Items &amp; Batch IDs</th>
                <th style={{ padding: '10px' }}>Mode</th>
                <th style={{ padding: '10px' }}>Total</th>
                <th style={{ padding: '10px', textAlign: 'right' }}>Receipt</th>
              </tr>
            </thead>
            <tbody>
              {sales.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)' }}>
                    No Fragman sales recorded yet.
                  </td>
                </tr>
              ) : (
                sales.map((ord) => (
                  <tr key={ord.id} style={{ borderBottom: '1px solid var(--border-subtle)', opacity: (ord.is_superseded || ord.status === 'cancelled') ? 0.55 : 1 }}>
                    <td style={{ padding: '10px', fontFamily: 'monospace', fontWeight: 700 }}>
                      <div>{ord.invoice_number}</div>
                      {ord.is_edited_bill && <span style={{ fontSize: '0.68rem', color: '#F59E0B', display: 'block', fontWeight: 800 }}>EDITED</span>}
                      {ord.status === 'cancelled' && <span style={{ fontSize: '0.68rem', color: '#F87171', display: 'block', fontWeight: 800 }}>CANCELLED</span>}
                    </td>
                    <td style={{ padding: '10px', fontSize: '0.82rem' }}>
                      {new Date(ord.created_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td style={{ padding: '10px' }}>
                      <div style={{ fontWeight: 600 }}>{ord.customer_name || 'Walk-in'}</div>
                      <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>{ord.customer_phone || '-'}</div>
                    </td>
                    <td style={{ padding: '10px', fontSize: '0.8rem' }}>
                      {(ord.items || []).map((it, idx) => (
                        <div key={idx}>
                          {it.item_name} × {it.quantity} {it.batch_number_snapshot ? `(${it.batch_number_snapshot})` : ''}
                        </div>
                      ))}
                    </td>
                    <td style={{ padding: '10px', textTransform: 'uppercase', fontSize: '0.78rem', fontWeight: 700 }}>
                      {ord.payment_method}
                    </td>
                    <td style={{ padding: '10px', fontWeight: 800 }}>₹{Number(ord.total_amount).toFixed(2)}</td>
                    <td style={{ padding: '10px', textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', gap: '6px', alignItems: 'center' }}>
                        <button
                          type="button"
                          onClick={() => setSelectedReceiptOrder(ord)}
                          className="btn btn-secondary"
                          style={{ fontSize: '0.75rem', padding: '5px 10px', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
                        >
                          <Eye size={14} />
                          <span>View</span>
                        </button>
                        {isAdminOrOwner && !ord.is_superseded && (
                          <button
                            type="button"
                            onClick={() => setEditingOrder(ord)}
                            className="btn btn-secondary"
                            style={{ fontSize: '0.75rem', padding: '5px 10px', display: 'inline-flex', alignItems: 'center', gap: '5px', color: '#F59E0B' }}
                            title="Edit Past Sale (Admin Only)"
                          >
                            <Edit3 size={14} />
                            <span>Edit</span>
                          </button>
                        )}
                        {isAdminOrOwner && (
                          <button
                            type="button"
                            onClick={() => handleDeleteSale(ord)}
                            className="btn btn-secondary"
                            style={{ fontSize: '0.75rem', padding: '5px 8px', color: '#F87171' }}
                            title="Delete Sale Permanently (Admin Only)"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
      </div>

      {selectedReceiptOrder && (
        <FragmanReceiptModal
          order={selectedReceiptOrder}
          storeConfig={storeConfig}
          onClose={() => setSelectedReceiptOrder(null)}
        />
      )}

      {editingOrder && (
        <FragmanEditPastBillModal
          order={editingOrder}
          onClose={() => setEditingOrder(null)}
          onSaved={() => {
            setEditingOrder(null);
            loadAll();
            onUpdated?.();
          }}
        />
      )}
    </div>
  );
}
