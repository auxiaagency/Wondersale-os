import React, { useState, useEffect, useCallback } from 'react';
import {
  Search,
  ShoppingCart,
  Trash2,
  Plus,
  Minus,
  CheckCircle2,
  AlertCircle,
  CreditCard,
  Banknote,
  QrCode,
  Split,
  Clock,
  RotateCcw,
  Wallet,
  Lock,
  Printer,
  X,
  User,
  Layers,
  History,
} from 'lucide-react';
import {
  fetchFragmanPresets,
  fetchFragmanPresetBatches,
  fetchFragmanPresetByUid,
  lookupFragmanCustomer,
  checkoutFragmanSale,
  processFragmanReturn,
  fetchFragmanSales,
  fetchFragmanCurrentShift,
  openFragmanShift,
  closeFragmanShift,
  fetchFragmanCounterPayouts,
  createFragmanCounterPayout,
} from '../api/fragmanApi';
import FragmanBatchSelectionModal from './FragmanBatchSelectionModal';
import FragmanReceiptModal from './FragmanReceiptModal';
import FragmanPastBillsModal from './FragmanPastBillsModal';

export default function FragmanBillingView({ currentUser, storeConfig, refreshTick, onSaleCompleted }) {
  const [presets, setPresets] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [cart, setCart] = useState([]);
  const [notification, setNotification] = useState(null);
  const [showAllPastBills, setShowAllPastBills] = useState(false);

  // Batch + Bottle Size selection popup
  const [batchModalPreset, setBatchModalPreset] = useState(null);
  const [batchModalList, setBatchModalList] = useState([]);
  const [loadingBatches, setLoadingBatches] = useState(false);

  // Checkout state
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerGst, setCustomerGst] = useState('');
  const [customerSuggestions, setCustomerSuggestions] = useState([]);
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [splitCash, setSplitCash] = useState('');
  const [splitUpi, setSplitUpi] = useState('');
  const [partialPaid, setPartialPaid] = useState('');
  const [partialMethod, setPartialMethod] = useState('cash');
  const [discountType, setDiscountType] = useState('rupee');
  const [discountValue, setDiscountValue] = useState('0');
  const [cashReceived, setCashReceived] = useState('');
  const [checkoutNotes, setCheckoutNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Completed receipt
  const [completedOrder, setCompletedOrder] = useState(null);

  // Shift & Counter Payouts
  const [activeShift, setActiveShift] = useState(null);
  const [shiftModalMode, setShiftModalMode] = useState(null); // 'open' | 'close' | null
  const [openingCash, setOpeningCash] = useState('0');
  const [closingCash, setClosingCash] = useState('');
  const [shiftNotes, setShiftNotes] = useState('');
  const [closedShiftSlip, setClosedShiftSlip] = useState(null);

  const [payoutModalOpen, setPayoutModalOpen] = useState(false);
  const [payouts, setPayouts] = useState([]);
  const [payoutForm, setPayoutForm] = useState({ amount: '', paid_to: '', category: 'stock_purchase', payment_method: 'cash', reason: '' });
  const [payoutSlip, setPayoutSlip] = useState(null);

  // Return Bill Modal
  const [returnModalOpen, setReturnModalOpen] = useState(false);
  const [returnInvoiceQuery, setReturnInvoiceQuery] = useState('');
  const [returnTargetOrder, setReturnTargetOrder] = useState(null);
  const [returnQuantities, setReturnQuantities] = useState({});

  // Recent Shift Orders
  const [recentOrders, setRecentOrders] = useState([]);

  const notify = (type, message) => {
    setNotification({ type, message });
    setTimeout(() => setNotification(null), 5000);
  };

  const loadPosState = useCallback(async () => {
    try {
      const [prs, shiftRes, ords, pays] = await Promise.all([
        fetchFragmanPresets(searchQuery),
        fetchFragmanCurrentShift(),
        fetchFragmanSales(),
        fetchFragmanCounterPayouts(),
      ]);
      setPresets(Array.isArray(prs) ? prs : prs?.results || []);
      setActiveShift(shiftRes?.active ? shiftRes.shift : null);
      setRecentOrders((Array.isArray(ords) ? ords : ords?.results || []).slice(0, 15));
      setPayouts(Array.isArray(pays) ? pays : pays?.results || []);
    } catch (err) {
      notify('error', err.message);
    }
  }, [searchQuery]);

  useEffect(() => {
    loadPosState();
  }, [loadPosState, refreshTick]);

  // Customer autocomplete
  useEffect(() => {
    if (customerPhone.trim().length < 3) {
      setCustomerSuggestions([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await lookupFragmanCustomer(customerPhone.trim());
        setCustomerSuggestions(Array.isArray(res) ? res : []);
      } catch {
        setCustomerSuggestions([]);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [customerPhone]);

  // Open Batch + Bottle Selection Popup whenever a fragrance is clicked/scanned
  const openBatchSelector = async (preset) => {
    setBatchModalPreset(preset);
    setLoadingBatches(true);
    setBatchModalList([]);
    try {
      const list = await fetchFragmanPresetBatches(preset.id);
      setBatchModalList(Array.isArray(list) ? list : []);
    } catch (err) {
      notify('error', err.message);
    } finally {
      setLoadingBatches(false);
    }
  };

  const handleUidScan = async (e) => {
    if (e.key !== 'Enter') return;
    const q = searchQuery.trim();
    if (!q) return;
    try {
      const preset = await fetchFragmanPresetByUid(q);
      if (preset) {
        await openBatchSelector(preset);
      }
    } catch {
      // Fall back to regular filtered list
    }
  };

  const reservedMlByBatch = cart.reduce((acc, item) => {
    acc[item.batch.id] = (acc[item.batch.id] || 0) + item.bottle_size_ml * item.quantity;
    return acc;
  }, {});

  const handleAddToCartFromModal = (preset, batch, bottleSizeMl, qty, unitSellingPrice) => {
    setBatchModalPreset(null);
    setCart((prev) => {
      const existingIdx = prev.findIndex(
        (c) => c.preset.id === preset.id && c.batch.id === batch.id && c.bottle_size_ml === bottleSizeMl
      );
      if (existingIdx >= 0) {
        const next = [...prev];
        next[existingIdx] = { ...next[existingIdx], quantity: next[existingIdx].quantity + qty };
        return next;
      }
      return [...prev, { preset, batch, bottle_size_ml: bottleSizeMl, quantity: qty, unit_selling_price: unitSellingPrice }];
    });
  };

  const updateCartQty = (idx, delta) => {
    setCart((prev) => {
      const item = prev[idx];
      if (!item) return prev;
      const nextQty = item.quantity + delta;
      if (nextQty <= 0) return prev.filter((_, i) => i !== idx);
      if (delta > 0) {
        const usedOther = (reservedMlByBatch[item.batch.id] || 0) - item.bottle_size_ml * item.quantity;
        if (usedOther + item.bottle_size_ml * nextQty > Number(item.batch.volume_remaining_ml)) {
          notify('error', `Batch ${item.batch.batch_number} only has ${Number(item.batch.volume_remaining_ml).toFixed(0)} ml total.`);
          return prev;
        }
      }
      const next = [...prev];
      next[idx] = { ...item, quantity: nextQty };
      return next;
    });
  };

  const subtotal = cart.reduce((s, c) => s + c.unit_selling_price * c.quantity, 0);
  const discountAmt = discountType === 'percent'
    ? (subtotal * (parseFloat(discountValue) || 0)) / 100
    : (parseFloat(discountValue) || 0);
  const grandTotal = Math.max(0, subtotal - discountAmt);

  const handleCheckout = async (e) => {
    e.preventDefault();
    if (cart.length === 0) return notify('error', 'Add at least one perfume bottle to the cart.');
    setSubmitting(true);
    try {
      const payload = {
        items: cart.map((c) => ({
          preset_id: c.preset.id,
          batch_id: c.batch.id,
          bottle_size_ml: c.bottle_size_ml,
          quantity: c.quantity,
          unit_selling_price: c.unit_selling_price.toFixed(2),
        })),
        customer_phone: customerPhone.trim(),
        customer_name: customerName.trim(),
        customer_gst_number: customerGst.trim(),
        payment_method: paymentMethod,
        discount_amount: discountAmt.toFixed(2),
        split_cash_amount: paymentMethod === 'split' ? (splitCash || '0') : '0',
        split_upi_amount: paymentMethod === 'split' ? (splitUpi || '0') : '0',
        amount_paid: paymentMethod === 'partial' ? (partialPaid || '0') : grandTotal.toFixed(2),
        initial_payment_method: paymentMethod === 'partial' ? partialMethod : paymentMethod,
        cash_received: paymentMethod === 'cash' ? (cashReceived || grandTotal.toFixed(2)) : '0',
        notes: checkoutNotes,
      };
      const order = await checkoutFragmanSale(payload);
      setCompletedOrder(order);
      setCart([]);
      setCustomerPhone('');
      setCustomerName('');
      setCustomerGst('');
      setDiscountValue('0');
      setCashReceived('');
      setCheckoutNotes('');
      notify('success', `Invoice ${order.invoice_number} completed!`);
      loadPosState();
      onSaleCompleted?.();
    } catch (err) {
      notify('error', err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenShift = async (e) => {
    e.preventDefault();
    try {
      await openFragmanShift({ opening_cash: openingCash || '0', opening_notes: shiftNotes });
      setShiftModalMode(null);
      setShiftNotes('');
      notify('success', 'Fragman register shift opened.');
      loadPosState();
    } catch (err) {
      notify('error', err.message);
    }
  };

  const handleCloseShift = async (e) => {
    e.preventDefault();
    try {
      const closed = await closeFragmanShift({ closing_cash_counted: closingCash || '0', closing_notes: shiftNotes });
      setShiftModalMode(null);
      setClosingCash('');
      setShiftNotes('');
      setClosedShiftSlip(closed);
      notify('success', `Shift ${closed.shift_number} closed.`);
      loadPosState();
    } catch (err) {
      notify('error', err.message);
    }
  };

  const handleCreatePayout = async (e) => {
    e.preventDefault();
    try {
      const created = await createFragmanCounterPayout(payoutForm);
      setPayoutForm({ amount: '', paid_to: '', category: 'stock_purchase', payment_method: 'cash', reason: '' });
      setPayoutSlip(created);
      notify('success', `Payout ${created.payout_number} recorded.`);
      loadPosState();
    } catch (err) {
      notify('error', err.message);
    }
  };

  const handleLookupReturnBill = async () => {
    try {
      const res = await fetchFragmanSales({ search: returnInvoiceQuery.trim() });
      const list = Array.isArray(res) ? res : res?.results || [];
      const found = list.find((o) => o.invoice_number.toLowerCase() === returnInvoiceQuery.trim().toLowerCase()) || list[0];
      if (!found) return notify('error', 'No matching Fragman invoice found.');
      setReturnTargetOrder(found);
      setReturnQuantities({});
    } catch (err) {
      notify('error', err.message);
    }
  };

  const handleSubmitReturn = async () => {
    if (!returnTargetOrder) return;
    const returnItems = Object.entries(returnQuantities)
      .filter(([, q]) => Number(q) > 0)
      .map(([itemId, q]) => ({ order_item_id: Number(itemId), quantity: Number(q) }));
    if (returnItems.length === 0) return notify('error', 'Select at least one bottle to return.');
    try {
      const retOrder = await processFragmanReturn({
        original_invoice_number: returnTargetOrder.invoice_number,
        return_items: returnItems,
        refund_method: 'cash',
      });
      setReturnModalOpen(false);
      setReturnTargetOrder(null);
      setCompletedOrder(retOrder);
      notify('success', `Return voucher ${retOrder.invoice_number} issued.`);
      loadPosState();
      onSaleCompleted?.();
    } catch (err) {
      notify('error', err.message);
    }
  };

  return (
    <div className="fragman-station-root" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {notification && (
        <div
          className="glass-panel"
          style={{
            padding: '12px 16px',
            borderRadius: 'var(--radius-lg)',
            border: `1px solid ${notification.type === 'error' ? '#EF4444' : '#10B981'}`,
            color: notification.type === 'error' ? '#FCA5A5' : '#6EE7B7',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          {notification.type === 'error' ? <AlertCircle size={16} /> : <CheckCircle2 size={16} />}
          <span>{notification.message}</span>
        </div>
      )}

      {/* POS Top Action Bar (Register Shift, Counter Payouts, Return Bill — NO Inward Past Bills) */}
      <div className="glass-panel" style={{ padding: '12px 18px', borderRadius: 'var(--radius-xl)', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <img src="/assets/fragman-mark.png" alt="Fragman" className="fragman-logo-adaptive" style={{ width: '22px', height: '22px' }} />
          <span style={{ fontWeight: 800 }}>FRAGMAN POS TERMINAL</span>
          {activeShift ? (
            <span style={{ padding: '3px 10px', borderRadius: '999px', fontSize: '0.75rem', fontWeight: 700, background: 'rgba(16,185,129,0.16)', color: '#34D399' }}>
              Shift Open: {activeShift.shift_number} (Expected Cash: ₹{Number(activeShift.expected_cash || 0).toFixed(2)})
            </span>
          ) : (
            <span style={{ padding: '3px 10px', borderRadius: '999px', fontSize: '0.75rem', fontWeight: 700, background: 'rgba(245,158,11,0.16)', color: '#FBBF24' }}>
              Register Shift Closed
            </span>
          )}
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {activeShift ? (
            <button type="button" className="btn btn-secondary" onClick={() => setShiftModalMode('close')} style={{ fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
              <Lock size={14} /> Close Register
            </button>
          ) : (
            <button type="button" className="btn btn-primary" onClick={() => setShiftModalMode('open')} style={{ fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
              <Clock size={14} /> Open Register Shift
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={() => setPayoutModalOpen(true)} style={{ fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
            <Wallet size={14} /> Counter Payouts
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => setReturnModalOpen(true)} style={{ fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
            <RotateCcw size={14} /> Return / Refund
          </button>
        </div>
      </div>

      {/* Main Split POS Grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.35fr) minmax(340px, 1fr)', gap: '18px', alignItems: 'start' }}>
        {/* Left: Perfume Bottle Catalog */}
        <div className="glass-panel" style={{ padding: '18px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div style={{ position: 'relative' }}>
            <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input
              type="text"
              className="form-input"
              placeholder="Scan barcode / UID or search perfume bottle (e.g. IceFresh 50ml)..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={handleUidScan}
              style={{ paddingLeft: '36px' }}
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '430px', overflowY: 'auto', paddingRight: '4px' }}>
            {presets.map((p) => {
              const availMl = Number(p.total_available_ml || 0);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => openBatchSelector(p)}
                  disabled={availMl <= 0}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-lg)',
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--bg-surface)',
                    cursor: availMl > 0 ? 'pointer' : 'not-allowed',
                    opacity: availMl > 0 ? 1 : 0.5,
                    color: 'var(--text-primary)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
                    <span style={{ fontSize: '0.72rem', fontFamily: 'monospace', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{p.uid || p.code}</span>
                    <span style={{ fontWeight: 800, fontSize: '0.96rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</span>
                    <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#FB7185', whiteSpace: 'nowrap' }}>{p.concentration_label}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexShrink: 0 }}>
                    <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: '3px', whiteSpace: 'nowrap' }}>
                      <Layers size={12} /> {p.active_batches_count || 0} batch
                    </span>
                    <span style={{ fontSize: '0.74rem', fontWeight: 700, padding: '3px 9px', borderRadius: '999px', background: availMl > 0 ? 'rgba(56,189,248,0.16)' : 'rgba(239,68,68,0.16)', color: availMl > 0 ? '#38BDF8' : '#F87171', whiteSpace: 'nowrap' }}>
                      {availMl.toFixed(0)} ml
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Cart & Checkout */}
        <form onSubmit={handleCheckout} className="glass-panel" style={{ padding: '18px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
              <ShoppingCart size={18} color="#E11D48" />
              <span>Checkout Cart ({cart.reduce((s, c) => s + c.quantity, 0)})</span>
            </div>
            {cart.length > 0 && (
              <button type="button" onClick={() => setCart([])} style={{ background: 'none', border: 'none', color: '#F87171', fontSize: '0.78rem', cursor: 'pointer', fontWeight: 600 }}>
                Clear
              </button>
            )}
          </div>

          {cart.length === 0 ? (
            <div style={{ padding: '26px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.84rem', border: '1px dashed var(--border-subtle)', borderRadius: 'var(--radius-lg)' }}>
              Click any perfume bottle on the left to choose its Batch ID and add to cart.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '260px', overflowY: 'auto' }}>
              {cart.map((c, idx) => (
                <div key={`${c.preset.id}-${c.batch.id}-${c.bottle_size_ml}`} style={{ padding: '10px', borderRadius: 'var(--radius-lg)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '0.88rem' }}>{c.preset.name} {c.bottle_size_ml}ml</div>
                    <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                      {c.batch.batch_number} • {c.bottle_size_ml * c.quantity} ml total
                    </div>
                    <div style={{ fontSize: '0.78rem', fontWeight: 700 }}>₹{c.unit_selling_price.toFixed(2)} × {c.quantity} = ₹{(c.unit_selling_price * c.quantity).toFixed(2)}</div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <button type="button" className="btn btn-secondary" style={{ padding: '4px 7px' }} onClick={() => updateCartQty(idx, -1)}><Minus size={13} /></button>
                    <span style={{ fontWeight: 800, minWidth: '20px', textAlign: 'center' }}>{c.quantity}</span>
                    <button type="button" className="btn btn-secondary" style={{ padding: '4px 7px' }} onClick={() => updateCartQty(idx, 1)}><Plus size={13} /></button>
                    <button type="button" className="btn btn-secondary" style={{ padding: '4px 7px', color: '#F87171' }} onClick={() => updateCartQty(idx, -c.quantity)}><Trash2 size={13} /></button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Customer Info */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', position: 'relative' }}>
            <div>
              <label style={{ fontSize: '0.74rem', fontWeight: 600 }}>Customer Mobile</label>
              <input className="form-input" placeholder="10-digit phone" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} />
              {customerSuggestions.length > 0 && (
                <div className="glass-panel" style={{ position: 'absolute', left: 0, right: 0, top: '58px', zIndex: 50, padding: '4px', borderRadius: 'var(--radius-md)' }}>
                  {customerSuggestions.map((cs) => (
                    <button
                      key={cs.id}
                      type="button"
                      onClick={() => {
                        setCustomerPhone(cs.phone);
                        setCustomerName(cs.name || '');
                        setCustomerGst(cs.gst_number || '');
                        setCustomerSuggestions([]);
                      }}
                      style={{ width: '100%', textAlign: 'left', padding: '6px 8px', background: 'none', border: 'none', color: 'var(--text-primary)', cursor: 'pointer', fontSize: '0.8rem' }}
                    >
                      <User size={12} style={{ marginRight: '6px' }} /> {cs.name || 'Customer'} ({cs.phone})
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div>
              <label style={{ fontSize: '0.74rem', fontWeight: 600 }}>Customer Name</label>
              <input className="form-input" placeholder="Optional" value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
            </div>
          </div>

          {/* Discount & Payment */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <div>
              <label style={{ fontSize: '0.74rem', fontWeight: 600 }}>Discount ({discountType === 'percent' ? '%' : '₹'})</label>
              <div style={{ display: 'flex', gap: '4px' }}>
                <input type="number" step="0.01" className="form-input" value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} />
                <button type="button" className="btn btn-secondary" onClick={() => setDiscountType((t) => (t === 'rupee' ? 'percent' : 'rupee'))}>
                  {discountType === 'percent' ? '%' : '₹'}
                </button>
              </div>
            </div>
            <div>
              <label style={{ fontSize: '0.74rem', fontWeight: 600 }}>Payment Method</label>
              <select className="form-select" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
                <option value="cash">Cash</option>
                <option value="upi">UPI / QR</option>
                <option value="card">Debit / Credit Card</option>
                <option value="split">Split (Cash + UPI)</option>
                <option value="partial">Partial Payment (Due)</option>
              </select>
            </div>
          </div>

          {paymentMethod === 'split' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <input type="number" step="0.01" className="form-input" placeholder="Cash ₹" value={splitCash} onChange={(e) => setSplitCash(e.target.value)} />
              <input type="number" step="0.01" className="form-input" placeholder="UPI ₹" value={splitUpi} onChange={(e) => setSplitUpi(e.target.value)} />
            </div>
          )}

          {paymentMethod === 'partial' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <input type="number" step="0.01" className="form-input" placeholder="Initial Paid ₹" value={partialPaid} onChange={(e) => setPartialPaid(e.target.value)} />
              <select className="form-select" value={partialMethod} onChange={(e) => setPartialMethod(e.target.value)}>
                <option value="cash">Cash</option>
                <option value="upi">UPI</option>
                <option value="card">Card</option>
              </select>
            </div>
          )}

          {paymentMethod === 'cash' && (
            <div>
              <label style={{ fontSize: '0.74rem', fontWeight: 600 }}>Cash Tendered (Optional for Change)</label>
              <input type="number" step="0.01" className="form-input" placeholder={`₹${grandTotal.toFixed(2)}`} value={cashReceived} onChange={(e) => setCashReceived(e.target.value)} />
              {parseFloat(cashReceived || 0) > grandTotal && (
                <div style={{ fontSize: '0.78rem', color: '#34D399', fontWeight: 700, marginTop: '4px' }}>
                  Change to Return: ₹{(parseFloat(cashReceived) - grandTotal).toFixed(2)}
                </div>
              )}
            </div>
          )}

          {/* Totals Box */}
          <div style={{ padding: '12px', borderRadius: 'var(--radius-lg)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem' }}>
              <span>Subtotal</span>
              <span>₹{subtotal.toFixed(2)}</span>
            </div>
            {discountAmt > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem', color: '#F87171' }}>
                <span>Discount</span>
                <span>-₹{discountAmt.toFixed(2)}</span>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '1.2rem', fontWeight: 900, marginTop: '4px', paddingTop: '6px', borderTop: '1px solid var(--border-subtle)' }}>
              <span>Grand Total</span>
              <span style={{ color: '#34D399' }}>₹{grandTotal.toFixed(2)}</span>
            </div>
          </div>

          <button type="submit" className="btn btn-primary" disabled={submitting || cart.length === 0} style={{ padding: '12px', fontSize: '0.96rem', fontWeight: 800 }}>
            {submitting ? 'Processing Checkout...' : `Complete Bill (₹${grandTotal.toFixed(2)})`}
          </button>
        </form>
      </div>

      {/* Recent POS Bills */}
      <div className="glass-panel" style={{ padding: '16px 18px', borderRadius: 'var(--radius-xl)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '10px' }}>
          <h4 style={{ margin: 0, fontWeight: 800 }}>Recent Fragman POS Bills</h4>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setShowAllPastBills(true)}
            style={{ fontSize: '0.8rem', padding: '6px 12px', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
          >
            <History size={14} />
            <span>View All Past Bills</span>
          </button>
        </div>
        <div style={{ display: 'flex', gap: '10px', overflowX: 'auto', paddingBottom: '4px' }}>
          {recentOrders.map((ord) => (
            <button
              key={ord.id}
              type="button"
              onClick={() => setCompletedOrder(ord)}
              style={{
                minWidth: '210px',
                textAlign: 'left',
                padding: '10px 12px',
                borderRadius: 'var(--radius-lg)',
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                cursor: 'pointer',
                color: 'var(--text-primary)',
              }}
            >
              <div style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: '0.82rem' }}>{ord.invoice_number}</div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{ord.customer_name || ord.customer_phone || 'Walk-in'}</div>
              <div style={{ fontWeight: 800, color: '#34D399', marginTop: '4px' }}>₹{Number(ord.total_amount).toFixed(2)}</div>
            </button>
          ))}
        </div>
      </div>

      {/* Batch + Bottle Size Selection Modal */}
      {batchModalPreset && (
        <FragmanBatchSelectionModal
          preset={batchModalPreset}
          batches={batchModalList}
          loading={loadingBatches}
          reservedMlByBatch={reservedMlByBatch}
          onAddToCart={handleAddToCartFromModal}
          onClose={() => setBatchModalPreset(null)}
        />
      )}

      {/* Fragman Thermal Receipt Modal */}
      {showAllPastBills && (
        <FragmanPastBillsModal
          currentUser={currentUser}
          storeConfig={storeConfig}
          onClose={() => setShowAllPastBills(false)}
          onUpdated={() => {
            loadPosState();
            onSaleCompleted?.();
          }}
        />
      )}

      {completedOrder && (
        <FragmanReceiptModal
          order={completedOrder}
          storeConfig={storeConfig}
          onClose={() => setCompletedOrder(null)}
          showNotification={notify}
        />
      )}

      {/* Register Shift Open/Close Modal */}
      {shiftModalMode && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
          <form onSubmit={shiftModalMode === 'open' ? handleOpenShift : handleCloseShift} className="glass-panel" style={{ width: '100%', maxWidth: '420px', padding: '24px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <h3 style={{ margin: 0, fontWeight: 800 }}>{shiftModalMode === 'open' ? 'Open Fragman Register Shift' : 'Close Fragman Register Shift'}</h3>
            {shiftModalMode === 'open' ? (
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Opening Cash Float (₹)</label>
                <input type="number" step="0.01" required className="form-input" value={openingCash} onChange={(e) => setOpeningCash(e.target.value)} />
              </div>
            ) : (
              <div>
                <div style={{ fontSize: '0.82rem', marginBottom: '8px', color: 'var(--text-muted)' }}>
                  Expected Drawer Cash: <strong>₹{Number(activeShift?.expected_cash || 0).toFixed(2)}</strong>
                </div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Physical Cash Counted (₹)</label>
                <input type="number" step="0.01" required className="form-input" value={closingCash} onChange={(e) => setClosingCash(e.target.value)} />
              </div>
            )}
            <div>
              <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Notes</label>
              <input className="form-input" value={shiftNotes} onChange={(e) => setShiftNotes(e.target.value)} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setShiftModalMode(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary">{shiftModalMode === 'open' ? 'Open Shift' : 'Close & Reconcile'}</button>
            </div>
          </form>
        </div>
      )}

      {/* Closed Shift Audit Slip (Fragman Branded) */}
      {closedShiftSlip && (
        <div className="receipt-modal-backdrop" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }} onClick={() => setClosedShiftSlip(null)}>
          <div id="printable-pos-receipt" className="receipt-modal-card" style={{ width: '360px', background: '#fff', color: '#000', padding: '18px', borderRadius: '16px' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ textAlign: 'center', marginBottom: '10px' }}>
              <img src="/assets/fragman-wordmark.png" alt="FRAGMAN" style={{ height: '22px', margin: '0 auto 4px' }} />
              <div style={{ fontWeight: 800, fontSize: '0.78rem' }}>REGISTER SHIFT CLOSING SLIP</div>
            </div>
            <div style={{ fontSize: '0.76rem', borderTop: '1px dashed #000', borderBottom: '1px dashed #000', padding: '8px 0', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Shift #:</span><strong>{closedShiftSlip.shift_number}</strong></div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Opening Cash:</span><span>₹{Number(closedShiftSlip.opening_cash).toFixed(2)}</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Cash Sales:</span><span>+₹{Number(closedShiftSlip.cash_sales_amount).toFixed(2)}</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Cash Payouts:</span><span>-₹{Number(closedShiftSlip.cash_payouts_amount).toFixed(2)}</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Expected:</span><strong>₹{Number(closedShiftSlip.expected_cash).toFixed(2)}</strong></div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Counted:</span><strong>₹{Number(closedShiftSlip.closing_cash_counted).toFixed(2)}</strong></div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Difference:</span><strong>₹{Number(closedShiftSlip.cash_difference).toFixed(2)}</strong></div>
            </div>
            <div style={{ textAlign: 'center', marginTop: '10px', fontSize: '0.66rem', color: '#4B5563' }}>
              <img src="/assets/fragman-mark.png" alt="Fragman" style={{ height: '14px', margin: '0 auto 2px' }} />
              SHIFT AUDIT SLIP &bull; FRAGMAN POS
            </div>
            <div className="no-print" style={{ display: 'flex', gap: '8px', justifyContent: 'center', marginTop: '12px' }}>
              <button type="button" className="btn btn-primary" onClick={() => window.print()}><Printer size={14} /> Print</button>
              <button type="button" className="btn btn-secondary" onClick={() => setClosedShiftSlip(null)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {/* Counter Payouts Modal */}
      {payoutModalOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
          <div className="glass-panel" style={{ width: '100%', maxWidth: '520px', maxHeight: '88vh', overflowY: 'auto', padding: '22px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontWeight: 800 }}>Fragman Counter Payouts</h3>
              <button type="button" onClick={() => setPayoutModalOpen(false)} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}><X size={18} /></button>
            </div>
            <form onSubmit={handleCreatePayout} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <input type="number" step="0.01" required className="form-input" placeholder="Amount ₹" value={payoutForm.amount} onChange={(e) => setPayoutForm({ ...payoutForm, amount: e.target.value })} />
                <input required className="form-input" placeholder="Paid To (Vendor / Person)" value={payoutForm.paid_to} onChange={(e) => setPayoutForm({ ...payoutForm, paid_to: e.target.value })} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <select className="form-select" value={payoutForm.category} onChange={(e) => setPayoutForm({ ...payoutForm, category: e.target.value })}>
                  <option value="stock_purchase">Raw Material / Stock</option>
                  <option value="freight_delivery">Courier / Transport</option>
                  <option value="daily_expense">Daily Supplies</option>
                  <option value="other">Other</option>
                </select>
                <select className="form-select" value={payoutForm.payment_method} onChange={(e) => setPayoutForm({ ...payoutForm, payment_method: e.target.value })}>
                  <option value="cash">Cash</option>
                  <option value="upi">UPI</option>
                </select>
              </div>
              <input className="form-input" placeholder="Reason / Notes" value={payoutForm.reason} onChange={(e) => setPayoutForm({ ...payoutForm, reason: e.target.value })} />
              <button type="submit" className="btn btn-primary">Record Counter Payout</button>
            </form>
            <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: '10px' }}>
              {payouts.slice(0, 6).map((p) => (
                <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', padding: '6px 0', borderBottom: '1px solid var(--border-subtle)' }}>
                  <div><strong>{p.payout_number}</strong> • {p.paid_to}</div>
                  <div><strong>₹{Number(p.amount).toFixed(2)}</strong></div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Payout Voucher Slip */}
      {payoutSlip && (
        <div className="receipt-modal-backdrop" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }} onClick={() => setPayoutSlip(null)}>
          <div id="printable-pos-receipt" className="receipt-modal-card" style={{ width: '340px', background: '#fff', color: '#000', padding: '18px', borderRadius: '16px' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ textAlign: 'center', marginBottom: '8px' }}>
              <img src="/assets/fragman-wordmark.png" alt="FRAGMAN" style={{ height: '20px', margin: '0 auto 4px' }} />
              <div style={{ fontWeight: 800, fontSize: '0.76rem' }}>COUNTER PAYOUT VOUCHER</div>
            </div>
            <div style={{ fontSize: '0.76rem', borderTop: '1px dashed #000', borderBottom: '1px dashed #000', padding: '8px 0' }}>
              <div><strong>Voucher:</strong> {payoutSlip.payout_number}</div>
              <div><strong>Paid To:</strong> {payoutSlip.paid_to}</div>
              <div><strong>Amount:</strong> ₹{Number(payoutSlip.amount).toFixed(2)} ({payoutSlip.payment_method})</div>
              {payoutSlip.reason && <div><strong>Reason:</strong> {payoutSlip.reason}</div>}
            </div>
            <div style={{ textAlign: 'center', marginTop: '10px', fontSize: '0.64rem', color: '#4B5563' }}>
              <img src="/assets/fragman-mark.png" alt="Fragman" style={{ height: '14px', margin: '0 auto 2px' }} />
              STORE AUDIT COPY &bull; FRAGMAN POS
            </div>
            <div className="no-print" style={{ display: 'flex', gap: '8px', justifyContent: 'center', marginTop: '10px' }}>
              <button type="button" className="btn btn-primary" onClick={() => window.print()}>Print</button>
              <button type="button" className="btn btn-secondary" onClick={() => setPayoutSlip(null)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {/* Return / Refund Modal */}
      {returnModalOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
          <div className="glass-panel" style={{ width: '100%', maxWidth: '520px', padding: '22px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontWeight: 800 }}>Return Fragman Perfume Bottle</h3>
              <button type="button" onClick={() => setReturnModalOpen(false)} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}><X size={18} /></button>
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <input className="form-input" placeholder="Enter Invoice # (e.g. FRG-INV-...)" value={returnInvoiceQuery} onChange={(e) => setReturnInvoiceQuery(e.target.value)} />
              <button type="button" className="btn btn-primary" onClick={handleLookupReturnBill}>Find Bill</button>
            </div>
            {returnTargetOrder && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                  Bill <strong>{returnTargetOrder.invoice_number}</strong> • Select bottles to return to batch stock:
                </div>
                {(returnTargetOrder.items || []).map((it) => {
                  const maxRet = it.quantity - (it.returned_quantity || 0);
                  return (
                    <div key={it.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 10px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)' }}>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: '0.84rem' }}>{it.item_name}</div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Batch: {it.batch_number_snapshot || '-'} • Returnable: {maxRet}</div>
                      </div>
                      <input
                        type="number"
                        min="0"
                        max={maxRet}
                        className="form-input"
                        style={{ width: '80px' }}
                        value={returnQuantities[it.id] || ''}
                        onChange={(e) => setReturnQuantities({ ...returnQuantities, [it.id]: e.target.value })}
                      />
                    </div>
                  );
                })}
                <button type="button" className="btn btn-primary" onClick={handleSubmitReturn}>Process Refund &amp; Restore Batch</button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
