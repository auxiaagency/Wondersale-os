import React, { useState, useEffect, useCallback } from 'react';
import {
  Users,
  Search,
  Plus,
  X,
  Eye,
  Edit3,
  Trash2,
  CreditCard,
  Sparkles,
  Phone,
  Mail,
  Receipt,
  Save,
} from 'lucide-react';
import {
  fetchFragmanCustomers,
  fetchFragmanCustomerHistory,
  createFragmanCustomer,
  updateFragmanCustomer,
  deleteFragmanCustomer,
  rechargeFragmanVipCard,
  recordFragmanDuePayment,
  deleteFragmanSaleOrder,
} from '../api/fragmanApi';
import FragmanReceiptModal from '../pos/FragmanReceiptModal';
import FragmanEditPastBillModal from '../accounts/FragmanEditPastBillModal';

export default function FragmanCustomersView({ currentUser, storeConfig, refreshTick, onUpdated }) {
  const roleName = (currentUser?.role_details?.name || '').toLowerCase();
  const isAdminOrOwner = Boolean(
    currentUser?.is_owner ||
    currentUser?.role_details?.is_owner ||
    currentUser?.role_details?.is_admin ||
    roleName.includes('owner') ||
    roleName.includes('admin')
  );

  const [customers, setCustomers] = useState([]);
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState('all'); // 'all' | 'vip' | 'due'
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [showAddModal, setShowAddModal] = useState(false);
  const [newForm, setNewForm] = useState({ name: '', phone: '', email: '', gst_number: '', vip_card_uid: '', notes: '' });
  const [editingProfile, setEditingProfile] = useState(false);
  const [profileForm, setProfileForm] = useState({});
  const [receiptOrder, setReceiptOrder] = useState(null);
  const [editingOrder, setEditingOrder] = useState(null);
  const [feedback, setFeedback] = useState(null);

  const loadCustomers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchFragmanCustomers({ search, filter: filterMode });
      setCustomers(Array.isArray(res) ? res : res?.results || []);
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    } finally {
      setLoading(false);
    }
  }, [search, filterMode]);

  useEffect(() => {
    loadCustomers();
  }, [loadCustomers, refreshTick]);

  const loadDetail = useCallback(async (custId) => {
    if (!custId) return;
    setDetailLoading(true);
    try {
      const res = await fetchFragmanCustomerHistory(custId);
      setDetail(res);
      setProfileForm({
        name: res.customer?.name || '',
        phone: res.customer?.phone || '',
        email: res.customer?.email || '',
        gst_number: res.customer?.gst_number || '',
        vip_card_uid: res.customer?.vip_card_uid || '',
        notes: res.customer?.notes || '',
      });
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const handleSelectCustomer = (cust) => {
    setSelectedId(cust.id);
    setEditingProfile(false);
    loadDetail(cust.id);
  };

  const handleCreateCustomer = async (e) => {
    e.preventDefault();
    try {
      const created = await createFragmanCustomer({
        ...newForm,
        vip_card_uid: newForm.vip_card_uid.trim() || null,
      });
      setShowAddModal(false);
      setNewForm({ name: '', phone: '', email: '', gst_number: '', vip_card_uid: '', notes: '' });
      setFeedback({ type: 'success', msg: `Customer ${created.name || created.phone} added.` });
      loadCustomers();
      onUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    }
  };

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    try {
      await updateFragmanCustomer(selectedId, {
        ...profileForm,
        vip_card_uid: profileForm.vip_card_uid?.trim() || null,
      });
      setEditingProfile(false);
      setFeedback({ type: 'success', msg: 'Customer details updated.' });
      loadCustomers();
      loadDetail(selectedId);
      onUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    }
  };

  const handleDeleteCustomer = async (cust) => {
    if (!window.confirm(`Delete customer ${cust.name || cust.phone}? Past invoices will remain intact.`)) return;
    try {
      await deleteFragmanCustomer(cust.id);
      setSelectedId(null);
      setDetail(null);
      loadCustomers();
      onUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    }
  };

  const handleRechargeVip = async () => {
    if (!detail?.customer) return;
    const raw = window.prompt(`Enter VIP recharge amount (₹) for ${detail.customer.name || detail.customer.phone}:`, '500');
    if (!raw) return;
    try {
      await rechargeFragmanVipCard(detail.customer.id, raw, 'cash');
      setFeedback({ type: 'success', msg: `Recharged ₹${raw} to VIP balance.` });
      loadCustomers();
      loadDetail(detail.customer.id);
      onUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    }
  };

  const handleCollectDue = async (ord) => {
    const raw = window.prompt(`Enter due payment collected for ${ord.invoice_number} (Due: ₹${ord.balance_due}):`, ord.balance_due);
    if (!raw) return;
    try {
      await recordFragmanDuePayment(ord.id, { amount: raw, payment_method: 'cash' });
      loadDetail(selectedId);
      loadCustomers();
      onUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    }
  };

  const handleDeleteOrder = async (ord) => {
    if (!window.confirm(`Permanently delete invoice ${ord.invoice_number}?`)) return;
    try {
      await deleteFragmanSaleOrder(ord.id);
      loadDetail(selectedId);
      loadCustomers();
      onUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: err.message });
    }
  };

  return (
    <div className="fragman-station-root" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {feedback && (
        <div
          className="glass-panel"
          style={{
            padding: '10px 14px',
            borderRadius: 'var(--radius-lg)',
            border: `1px solid ${feedback.type === 'error' ? '#EF4444' : '#10B981'}`,
            color: feedback.type === 'error' ? '#FCA5A5' : '#6EE7B7',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>{feedback.msg}</span>
          <button type="button" onClick={() => setFeedback(null)} style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer' }}><X size={15} /></button>
        </div>
      )}

      {/* Header & Filters */}
      <div className="glass-panel" style={{ padding: '14px 18px', borderRadius: 'var(--radius-xl)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <Users size={18} color="#38BDF8" />
          <h3 style={{ margin: 0, fontWeight: 800 }}>Fragman Customers</h3>
          <div style={{ display: 'flex', gap: '6px', marginLeft: '8px' }}>
            {[
              { id: 'all', label: 'All' },
              { id: 'vip', label: 'VIP Holders' },
              { id: 'due', label: 'Balance Due' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterMode(tab.id)}
                className={filterMode === tab.id ? 'btn btn-primary' : 'btn btn-secondary'}
                style={{ fontSize: '0.78rem', padding: '5px 10px' }}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ position: 'relative' }}>
            <Search size={15} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input
              className="form-input"
              style={{ paddingLeft: '32px', width: '240px' }}
              placeholder="Search name, phone, VIP..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <button type="button" className="btn btn-primary" onClick={() => setShowAddModal(true)} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.82rem' }}>
            <Plus size={15} /> Add Customer
          </button>
        </div>
      </div>

      {/* Main Split: Directory Table + Customer Detail Drawer */}
      <div style={{ display: 'grid', gridTemplateColumns: selectedId ? 'minmax(320px, 1fr) minmax(380px, 1.35fr)' : '1fr', gap: '16px', alignItems: 'start' }}>
        {/* Left: Customer List */}
        <div className="glass-panel" style={{ padding: '16px', borderRadius: 'var(--radius-xl)', overflowX: 'auto' }}>
          <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
                <th style={{ padding: '10px' }}>Customer</th>
                <th style={{ padding: '10px' }}>VIP</th>
                <th style={{ padding: '10px' }}>Orders</th>
                <th style={{ padding: '10px' }}>Total Spent</th>
                <th style={{ padding: '10px' }}>Due</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={5} style={{ padding: '28px', textAlign: 'center', color: 'var(--text-muted)' }}>Loading customers...</td></tr>
              ) : customers.length === 0 ? (
                <tr><td colSpan={5} style={{ padding: '28px', textAlign: 'center', color: 'var(--text-muted)' }}>No Fragman customers found.</td></tr>
              ) : (
                customers.map((c) => {
                  const isSel = selectedId === c.id;
                  return (
                    <tr
                      key={c.id}
                      onClick={() => handleSelectCustomer(c)}
                      style={{
                        borderBottom: '1px solid var(--border-subtle)',
                        cursor: 'pointer',
                        background: isSel ? 'rgba(225, 29, 72, 0.12)' : 'transparent',
                      }}
                    >
                      <td style={{ padding: '10px' }}>
                        <div style={{ fontWeight: 700 }}>{c.name || 'Unnamed Customer'}</div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{c.phone}</div>
                      </td>
                      <td style={{ padding: '10px', fontSize: '0.8rem' }}>
                        {Number(c.vip_balance || 0) > 0 || c.vip_card_uid ? (
                          <span style={{ color: '#FBBF24', fontWeight: 700 }}>₹{Number(c.vip_balance || 0).toFixed(0)}</span>
                        ) : (
                          <span style={{ color: 'var(--text-muted)' }}>-</span>
                        )}
                      </td>
                      <td style={{ padding: '10px', fontWeight: 700 }}>{c.order_count || 0}</td>
                      <td style={{ padding: '10px', fontWeight: 800, color: '#34D399' }}>₹{Number(c.total_spent || 0).toLocaleString('en-IN')}</td>
                      <td style={{ padding: '10px', fontWeight: 700, color: Number(c.balance_due || 0) > 0 ? '#F87171' : 'var(--text-muted)' }}>
                        ₹{Number(c.balance_due || 0).toFixed(0)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Right: Customer Detail Panel */}
        {selectedId && (
          <div className="glass-panel" style={{ padding: '18px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '16px' }}>
            {detailLoading || !detail ? (
              <div style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)' }}>Loading customer history...</div>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                  <div>
                    <h3 style={{ margin: 0, fontWeight: 800 }}>{detail.customer.name || 'Unnamed Customer'}</h3>
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', display: 'flex', gap: '12px', flexWrap: 'wrap', marginTop: '4px' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}><Phone size={12} /> {detail.customer.phone}</span>
                      {detail.customer.email && <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}><Mail size={12} /> {detail.customer.email}</span>}
                      {detail.customer.gst_number && <span>GST: {detail.customer.gst_number}</span>}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    <button type="button" className="btn btn-secondary" style={{ fontSize: '0.75rem', padding: '5px 9px' }} onClick={() => setEditingProfile((v) => !v)}>
                      <Edit3 size={13} /> Edit
                    </button>
                    <button type="button" className="btn btn-primary" style={{ fontSize: '0.75rem', padding: '5px 9px' }} onClick={handleRechargeVip}>
                      <Sparkles size={13} /> Recharge VIP
                    </button>
                    {isAdminOrOwner && (
                      <button type="button" className="btn btn-secondary" style={{ fontSize: '0.75rem', padding: '5px 8px', color: '#F87171' }} onClick={() => handleDeleteCustomer(detail.customer)}>
                        <Trash2 size={13} />
                      </button>
                    )}
                    <button type="button" style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }} onClick={() => { setSelectedId(null); setDetail(null); }}>
                      <X size={18} />
                    </button>
                  </div>
                </div>

                {editingProfile && (
                  <form onSubmit={handleSaveProfile} style={{ padding: '12px', borderRadius: 'var(--radius-lg)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                    <input className="form-input" placeholder="Full Name" value={profileForm.name} onChange={(e) => setProfileForm({ ...profileForm, name: e.target.value })} />
                    <input className="form-input" placeholder="Phone" required value={profileForm.phone} onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })} />
                    <input className="form-input" placeholder="Email" value={profileForm.email} onChange={(e) => setProfileForm({ ...profileForm, email: e.target.value })} />
                    <input className="form-input" placeholder="GST Number" value={profileForm.gst_number} onChange={(e) => setProfileForm({ ...profileForm, gst_number: e.target.value })} />
                    <input className="form-input" placeholder="VIP Card UID" value={profileForm.vip_card_uid} onChange={(e) => setProfileForm({ ...profileForm, vip_card_uid: e.target.value })} />
                    <input className="form-input" placeholder="Notes" value={profileForm.notes} onChange={(e) => setProfileForm({ ...profileForm, notes: e.target.value })} />
                    <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                      <button type="button" className="btn btn-secondary" onClick={() => setEditingProfile(false)}>Cancel</button>
                      <button type="submit" className="btn btn-primary" style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}><Save size={14} /> Save</button>
                    </div>
                  </form>
                )}

                {/* Customer KPIs */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '8px' }}>
                  <div style={{ padding: '10px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Orders</div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 800 }}>{detail.stats.total_orders}</div>
                  </div>
                  <div style={{ padding: '10px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Lifetime Spend</div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#34D399' }}>₹{Number(detail.stats.total_spent).toLocaleString('en-IN')}</div>
                  </div>
                  <div style={{ padding: '10px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Pending Due</div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 800, color: detail.stats.balance_due > 0 ? '#F87171' : 'var(--text-primary)' }}>₹{Number(detail.stats.balance_due).toFixed(0)}</div>
                  </div>
                  <div style={{ padding: '10px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>VIP Balance</div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#FBBF24' }}>₹{Number(detail.customer.vip_balance || 0).toFixed(0)}</div>
                  </div>
                  <div style={{ padding: '10px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Favorite</div>
                    <div style={{ fontSize: '0.9rem', fontWeight: 800 }}>{detail.stats.favorite_perfume}</div>
                  </div>
                </div>

                {/* Past Bills */}
                <div>
                  <h4 style={{ margin: '0 0 8px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Receipt size={15} color="#38BDF8" /> Past Bills ({detail.orders.length})
                  </h4>
                  <div style={{ overflowX: 'auto', maxHeight: '340px', overflowY: 'auto' }}>
                    <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <thead>
                        <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)', fontSize: '0.74rem' }}>
                          <th style={{ padding: '8px' }}>Invoice</th>
                          <th style={{ padding: '8px' }}>Date</th>
                          <th style={{ padding: '8px' }}>Items</th>
                          <th style={{ padding: '8px' }}>Total</th>
                          <th style={{ padding: '8px', textAlign: 'right' }}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.orders.length === 0 ? (
                          <tr><td colSpan={5} style={{ padding: '18px', textAlign: 'center', color: 'var(--text-muted)' }}>No bills recorded for this customer.</td></tr>
                        ) : (
                          detail.orders.map((ord) => (
                            <tr key={ord.id} style={{ borderBottom: '1px solid var(--border-subtle)', opacity: ord.status === 'cancelled' ? 0.55 : 1 }}>
                              <td style={{ padding: '8px', fontFamily: 'monospace', fontWeight: 700, fontSize: '0.78rem' }}>
                                {ord.invoice_number}
                                {ord.status === 'cancelled' && <span style={{ display: 'block', color: '#F87171', fontSize: '0.68rem' }}>CANCELLED</span>}
                              </td>
                              <td style={{ padding: '8px', fontSize: '0.76rem' }}>{new Date(ord.created_at).toLocaleDateString('en-IN')}</td>
                              <td style={{ padding: '8px', fontSize: '0.76rem' }}>
                                {(ord.items || []).map((it, i) => <div key={i}>{it.item_name} × {it.quantity}</div>)}
                              </td>
                              <td style={{ padding: '8px', fontWeight: 800, fontSize: '0.82rem' }}>
                                ₹{Number(ord.total_amount).toFixed(2)}
                                {Number(ord.balance_due) > 0 && <div style={{ fontSize: '0.7rem', color: '#F87171' }}>Due: ₹{Number(ord.balance_due).toFixed(0)}</div>}
                              </td>
                              <td style={{ padding: '8px', textAlign: 'right' }}>
                                <div style={{ display: 'inline-flex', gap: '4px' }}>
                                  {Number(ord.balance_due) > 0 && ord.status !== 'cancelled' && (
                                    <button type="button" className="btn btn-primary" style={{ padding: '3px 6px', fontSize: '0.72rem' }} onClick={() => handleCollectDue(ord)}>
                                      <CreditCard size={12} />
                                    </button>
                                  )}
                                  <button type="button" className="btn btn-secondary" style={{ padding: '3px 6px', fontSize: '0.72rem' }} onClick={() => setReceiptOrder(ord)}>
                                    <Eye size={12} />
                                  </button>
                                  {isAdminOrOwner && (
                                    <>
                                      <button type="button" className="btn btn-secondary" style={{ padding: '3px 6px', fontSize: '0.72rem', color: '#F59E0B' }} onClick={() => setEditingOrder(ord)}>
                                        <Edit3 size={12} />
                                      </button>
                                      <button type="button" className="btn btn-secondary" style={{ padding: '3px 6px', fontSize: '0.72rem', color: '#F87171' }} onClick={() => handleDeleteOrder(ord)}>
                                        <Trash2 size={12} />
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
              </>
            )}
          </div>
        )}
      </div>

      {/* Add Customer Modal */}
      {showAddModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
          <form onSubmit={handleCreateCustomer} className="glass-panel" style={{ width: '100%', maxWidth: '460px', padding: '22px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontWeight: 800 }}>Add Fragman Customer</h3>
              <button type="button" onClick={() => setShowAddModal(false)} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}><X size={18} /></button>
            </div>
            <input className="form-input" placeholder="Full Name" value={newForm.name} onChange={(e) => setNewForm({ ...newForm, name: e.target.value })} />
            <input className="form-input" placeholder="Phone Number *" required value={newForm.phone} onChange={(e) => setNewForm({ ...newForm, phone: e.target.value })} />
            <input className="form-input" placeholder="Email (Optional)" value={newForm.email} onChange={(e) => setNewForm({ ...newForm, email: e.target.value })} />
            <input className="form-input" placeholder="GST Number (Optional)" value={newForm.gst_number} onChange={(e) => setNewForm({ ...newForm, gst_number: e.target.value })} />
            <input className="form-input" placeholder="VIP Card UID (Optional)" value={newForm.vip_card_uid} onChange={(e) => setNewForm({ ...newForm, vip_card_uid: e.target.value })} />
            <textarea className="form-input" rows={2} placeholder="Notes" value={newForm.notes} onChange={(e) => setNewForm({ ...newForm, notes: e.target.value })} />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setShowAddModal(false)}>Cancel</button>
              <button type="submit" className="btn btn-primary">Save Customer</button>
            </div>
          </form>
        </div>
      )}

      {receiptOrder && (
        <FragmanReceiptModal order={receiptOrder} storeConfig={storeConfig} onClose={() => setReceiptOrder(null)} />
      )}
      {editingOrder && (
        <FragmanEditPastBillModal
          order={editingOrder}
          onClose={() => setEditingOrder(null)}
          onSaved={() => {
            setEditingOrder(null);
            loadDetail(selectedId);
            loadCustomers();
            onUpdated?.();
          }}
        />
      )}
    </div>
  );
}
