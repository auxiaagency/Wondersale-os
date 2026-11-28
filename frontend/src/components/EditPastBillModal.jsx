import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  Edit3,
  Plus,
  Trash2,
  Search,
  AlertCircle,
  CheckCircle2,
  Clock,
  Receipt,
  User,
  CreditCard,
  Banknote,
  QrCode,
  Split,
  History,
  ChevronDown,
  ChevronRight,
  Loader2,
  AlertTriangle,
} from 'lucide-react';
import { fetchItems, editPastBill } from '../api';

export default function EditPastBillModal({ order, onClose, onSaved }) {
  // Customer Info
  const [customerName, setCustomerName] = useState(order?.customer_name || '');
  const [customerPhone, setCustomerPhone] = useState(order?.customer_phone || '');
  const [customerGst, setCustomerGst] = useState(order?.customer_gst_number || '');
  const [notes, setNotes] = useState(order?.notes || '');

  // Line Items
  const [items, setItems] = useState(() =>
    (order?.items || []).map((it) => ({
      id: it.id,
      item: it.item,
      variant: it.variant || null,
      variant_name: it.variant_name || '',
      item_name: it.item_name || 'Item',
      item_uid: it.item_uid || '',
      quantity: Number(it.quantity || 1),
      returned_quantity: Number(it.returned_quantity || 0),
      unit_selling_price: parseFloat(it.unit_selling_price || 0),
      unit_cost_price: parseFloat(it.unit_cost_price || 0),
    }))
  );

  // Catalog search to add item
  const [itemSearch, setItemSearch] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchingItems, setSearchingItems] = useState(false);

  // Financials
  const [discountAmount, setDiscountAmount] = useState(String(parseFloat(order?.discount_amount || 0)));
  const [taxAmount, setTaxAmount] = useState(String(parseFloat(order?.tax_amount || 0)));
  const vipDiscount = parseFloat(order?.vip_discount_amount || 0);

  // Payment breakdown
  const [paymentMethod, setPaymentMethod] = useState(
    (order?.payment_method || 'cash').toLowerCase()
  );
  const [splitCash, setSplitCash] = useState(String(parseFloat(order?.split_cash_amount || 0)));
  const [splitUpi, setSplitUpi] = useState(String(parseFloat(order?.split_upi_amount || 0)));
  const [initialPartialMethod, setInitialPartialMethod] = useState(
    (order?.initial_payment_method || 'cash').toLowerCase()
  );
  const [amountPaid, setAmountPaid] = useState(String(parseFloat(order?.amount_paid || 0)));

  // Audit Reason & UI State
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, saving]);

  // Debounced item catalog search
  useEffect(() => {
    const q = itemSearch.trim();
    if (!q) {
      setSearchResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setSearchingItems(true);
      try {
        const res = await fetchItems({
          search: q,
          store: order?.store,
          page_size: 8,
        });
        const list = Array.isArray(res) ? res : res.results || [];
        setSearchResults(list);
      } catch {
        setSearchResults([]);
      } finally {
        setSearchingItems(false);
      }
    }, 260);
    return () => clearTimeout(timer);
  }, [itemSearch, order?.store]);

  // Live Calculated Totals
  const computedSubtotal = useMemo(() => {
    return items.reduce(
      (sum, it) => sum + (Number(it.quantity) || 0) * (parseFloat(it.unit_selling_price) || 0),
      0
    );
  }, [items]);

  const computedTotal = useMemo(() => {
    const disc = Math.max(0, parseFloat(discountAmount) || 0);
    const tax = Math.max(0, parseFloat(taxAmount) || 0);
    return Math.max(0, computedSubtotal - disc - vipDiscount + tax);
  }, [computedSubtotal, discountAmount, taxAmount, vipDiscount]);

  const computedPaid = useMemo(() => {
    if (paymentMethod === 'split') {
      return (parseFloat(splitCash) || 0) + (parseFloat(splitUpi) || 0);
    }
    if (paymentMethod === 'partial') {
      return Math.min(computedTotal, Math.max(0, parseFloat(amountPaid) || 0));
    }
    return computedTotal;
  }, [paymentMethod, splitCash, splitUpi, amountPaid, computedTotal]);

  const computedDue = useMemo(() => {
    return Math.max(0, computedTotal - computedPaid);
  }, [computedTotal, computedPaid]);

  // Keep split cash + UPI in sync cleanly when total changes
  const handlePaymentMethodChange = (nextPm) => {
    setPaymentMethod(nextPm);
    if (nextPm === 'split') {
      const cashHalf = (computedTotal / 2).toFixed(2);
      const upiHalf = (computedTotal - parseFloat(cashHalf)).toFixed(2);
      setSplitCash(cashHalf);
      setSplitUpi(upiHalf);
    } else if (nextPm === 'partial') {
      if (parseFloat(amountPaid) >= computedTotal) {
        setAmountPaid('0');
      }
    } else {
      setAmountPaid(computedTotal.toFixed(2));
    }
  };

  const handleQtyChange = (idx, nextQty) => {
    const parsed = Math.max(1, parseInt(nextQty, 10) || 1);
    setItems((prev) =>
      prev.map((it, i) => (i === idx ? { ...it, quantity: parsed } : it))
    );
  };

  const handlePriceChange = (idx, nextPrice) => {
    setItems((prev) =>
      prev.map((it, i) =>
        i === idx ? { ...it, unit_selling_price: nextPrice } : it
      )
    );
  };

  const handleRemoveItem = (idx) => {
    const target = items[idx];
    if (target.returned_quantity > 0) {
      setErrorMsg(`Cannot remove "${target.item_name}" because ${target.returned_quantity} unit(s) were returned.`);
      return;
    }
    if (items.length <= 1) {
      setErrorMsg('A bill must contain at least one line item.');
      return;
    }
    setItems((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleAddCatalogItem = (catItem) => {
    setItems((prev) => {
      const existingIdx = prev.findIndex((it) => it.item === catItem.id && !it.variant);
      if (existingIdx >= 0) {
        return prev.map((it, i) =>
          i === existingIdx ? { ...it, quantity: it.quantity + 1 } : it
        );
      }
      return [
        ...prev,
        {
          id: null,
          item: catItem.id,
          variant: null,
          variant_name: '',
          item_name: catItem.name,
          item_uid: catItem.uid || '',
          quantity: 1,
          returned_quantity: 0,
          unit_selling_price: parseFloat(catItem.selling_price || 0),
          unit_cost_price: parseFloat(catItem.cost_price || 0),
        },
      ];
    });
    setItemSearch('');
    setSearchResults([]);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setErrorMsg('');

    if (!reason.trim()) {
      setErrorMsg('A reason explaining the edit is mandatory for the audit log.');
      return;
    }
    if (items.length === 0) {
      setErrorMsg('At least one line item is required.');
      return;
    }
    for (const it of items) {
      const q = Number(it.quantity);
      const sp = parseFloat(it.unit_selling_price);
      if (!Number.isInteger(q) || q <= 0 || isNaN(sp) || sp < 0) {
        setErrorMsg(`Invalid quantity or selling price for "${it.item_name}".`);
        return;
      }
      if (q < it.returned_quantity) {
        setErrorMsg(`Quantity for "${it.item_name}" cannot be below returned quantity (${it.returned_quantity}).`);
        return;
      }
    }

    if (paymentMethod === 'split') {
      const c = parseFloat(splitCash) || 0;
      const u = parseFloat(splitUpi) || 0;
      if (Math.abs(c + u - computedTotal) > 0.05) {
        setErrorMsg(`Split Cash (₹${c.toFixed(2)}) + UPI (₹${u.toFixed(2)}) must equal the bill total (₹${computedTotal.toFixed(2)}).`);
        return;
      }
    }

    setSaving(true);
    try {
      const payload = {
        customer_name: customerName.trim(),
        customer_phone: customerPhone.trim(),
        customer_gst_number: customerGst.trim(),
        notes: notes.trim(),
        discount_amount: Math.max(0, parseFloat(discountAmount) || 0),
        tax_amount: Math.max(0, parseFloat(taxAmount) || 0),
        payment_method: paymentMethod,
        reason: reason.trim(),
        items: items.map((it) => ({
          ...(it.id ? { id: it.id } : {}),
          ...(it.item ? { item: it.item } : {}),
          ...(it.variant ? { variant: it.variant } : {}),
          variant_name: it.variant_name || '',
          item_name: it.item_name,
          item_uid: it.item_uid,
          quantity: Number(it.quantity),
          unit_selling_price: parseFloat(it.unit_selling_price),
          unit_cost_price: parseFloat(it.unit_cost_price || 0),
        })),
      };

      if (paymentMethod === 'split') {
        payload.split_cash_amount = parseFloat(splitCash) || 0;
        payload.split_upi_amount = parseFloat(splitUpi) || 0;
      } else if (paymentMethod === 'partial') {
        payload.initial_payment_method = initialPartialMethod;
        payload.amount_paid = Math.min(computedTotal, Math.max(0, parseFloat(amountPaid) || 0));
      }

      const updatedOrder = await editPastBill(order.id, payload);
      onSaved?.(updatedOrder);
      onClose();
    } catch (err) {
      setErrorMsg(err.message || 'Failed to save bill changes.');
    } finally {
      setSaving(false);
    }
  };

  const editLogs = order?.edit_logs || [];

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.72)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        zIndex: 1050,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
      onClick={() => { if (!saving) onClose(); }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '880px',
          maxHeight: '92vh',
          background: 'var(--card-bg, #FFFFFF)',
          color: 'var(--text-primary, #0F172A)',
          borderRadius: '16px',
          border: '1px solid var(--border-color, #CBD5E1)',
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.35)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: '16px 22px',
            borderBottom: '1px solid var(--border-color, #E2E8F0)',
            background: 'var(--bg-surface, #F8FAFC)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                width: '38px',
                height: '38px',
                borderRadius: '10px',
                background: 'rgba(59, 130, 246, 0.14)',
                color: '#2563EB',
                border: '1px solid rgba(59, 130, 246, 0.3)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Edit3 size={18} />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <h3 style={{ margin: 0, fontSize: '1.08rem', fontWeight: 800 }}>
                  Edit Past Bill · {order?.invoice_number}
                </h3>
                <span
                  style={{
                    padding: '2px 8px',
                    borderRadius: '8px',
                    fontSize: '0.7rem',
                    fontWeight: 700,
                    background: 'rgba(245, 158, 11, 0.16)',
                    color: '#D97706',
                  }}
                >
                  Admin Only
                </span>
              </div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-muted, #64748B)', marginTop: '2px' }}>
                Changes automatically sync Inventory Stock, Customer Balances, Accounting, Stakeholders & Shift Cash.
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--text-muted)',
              cursor: 'pointer',
              padding: '4px',
            }}
          >
            <X size={20} />
          </button>
        </div>

        {/* Warning & Error Banners */}
        {errorMsg && (
          <div
            style={{
              padding: '10px 22px',
              background: 'rgba(239, 68, 68, 0.12)',
              borderBottom: '1px solid rgba(239, 68, 68, 0.3)',
              color: '#DC2626',
              fontSize: '0.82rem',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <AlertCircle size={16} />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Body */}
        <form onSubmit={handleSave} style={{ flex: 1, overflowY: 'auto', padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: '18px' }}>
          {/* Customer Details Grid */}
          <div
            style={{
              padding: '14px',
              borderRadius: '10px',
              background: 'var(--bg-surface, #F8FAFC)',
              border: '1px solid var(--border-color, #E2E8F0)',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', fontWeight: 800, color: 'var(--text-secondary)' }}>
              <User size={14} />
              <span>Customer & Notes</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '4px' }}>
                  Customer Name
                </label>
                <input
                  type="text"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Walk-in Customer"
                  style={{
                    width: '100%',
                    padding: '7px 10px',
                    borderRadius: '6px',
                    border: '1px solid var(--border-color, #CBD5E1)',
                    background: 'var(--card-bg, #FFFFFF)',
                    color: 'var(--text-primary)',
                    fontSize: '0.82rem',
                  }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '4px' }}>
                  Customer Phone (10 digits)
                </label>
                <input
                  type="text"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="e.g. 9876543210"
                  style={{
                    width: '100%',
                    padding: '7px 10px',
                    borderRadius: '6px',
                    border: '1px solid var(--border-color, #CBD5E1)',
                    background: 'var(--card-bg, #FFFFFF)',
                    color: 'var(--text-primary)',
                    fontSize: '0.82rem',
                  }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '4px' }}>
                  Customer GSTIN (Optional)
                </label>
                <input
                  type="text"
                  value={customerGst}
                  onChange={(e) => setCustomerGst(e.target.value)}
                  placeholder="GSTIN"
                  style={{
                    width: '100%',
                    padding: '7px 10px',
                    borderRadius: '6px',
                    border: '1px solid var(--border-color, #CBD5E1)',
                    background: 'var(--card-bg, #FFFFFF)',
                    color: 'var(--text-primary)',
                    fontSize: '0.82rem',
                  }}
                />
              </div>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '4px' }}>
                Invoice Notes
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional invoice notes..."
                style={{
                  width: '100%',
                  padding: '7px 10px',
                  borderRadius: '6px',
                  border: '1px solid var(--border-color, #CBD5E1)',
                  background: 'var(--card-bg, #FFFFFF)',
                  color: 'var(--text-primary)',
                  fontSize: '0.82rem',
                }}
              />
            </div>
          </div>

          {/* Line Items Editor */}
          <div
            style={{
              padding: '14px',
              borderRadius: '10px',
              background: 'var(--bg-surface, #F8FAFC)',
              border: '1px solid var(--border-color, #E2E8F0)',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', fontWeight: 800, color: 'var(--text-secondary)' }}>
                <Receipt size={14} />
                <span>Billed Items ({items.length})</span>
              </div>

              {/* Quick Catalog Search to Add Item */}
              <div style={{ position: 'relative', width: '280px' }}>
                <Search size={13} style={{ position: 'absolute', left: '9px', top: '9px', color: 'var(--text-muted)' }} />
                <input
                  type="text"
                  value={itemSearch}
                  onChange={(e) => setItemSearch(e.target.value)}
                  placeholder="Search catalog to add item..."
                  style={{
                    width: '100%',
                    padding: '6px 10px 6px 28px',
                    fontSize: '0.78rem',
                    borderRadius: '6px',
                    border: '1px solid var(--border-color, #CBD5E1)',
                    background: 'var(--card-bg, #FFFFFF)',
                    color: 'var(--text-primary)',
                  }}
                />
                {searchResults.length > 0 && (
                  <div
                    style={{
                      position: 'absolute',
                      top: '100%',
                      left: 0,
                      right: 0,
                      marginTop: '4px',
                      background: 'var(--card-bg, #FFFFFF)',
                      border: '1px solid var(--border-color, #CBD5E1)',
                      borderRadius: '8px',
                      boxShadow: '0 10px 25px rgba(0,0,0,0.2)',
                      zIndex: 30,
                      maxHeight: '220px',
                      overflowY: 'auto',
                    }}
                  >
                    {searchResults.map((res) => (
                      <button
                        key={res.id}
                        type="button"
                        onClick={() => handleAddCatalogItem(res)}
                        style={{
                          width: '100%',
                          textAlign: 'left',
                          padding: '8px 10px',
                          background: 'transparent',
                          border: 'none',
                          borderBottom: '1px solid var(--border-color, #E2E8F0)',
                          cursor: 'pointer',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          color: 'var(--text-primary)',
                          fontSize: '0.78rem',
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 700 }}>{res.name}</div>
                          <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                            UID: {res.uid} · Stock: {res.quantity}
                          </div>
                        </div>
                        <span style={{ fontWeight: 800, color: '#059669' }}>
                          ₹{parseFloat(res.selling_price || 0).toFixed(2)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border-color, #CBD5E1)', color: 'var(--text-muted)', textAlign: 'left' }}>
                    <th style={{ padding: '6px 8px' }}>Item</th>
                    <th style={{ padding: '6px 8px', width: '90px' }}>Qty</th>
                    <th style={{ padding: '6px 8px', width: '120px' }}>Unit Price (₹)</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right', width: '110px' }}>Line Total</th>
                    <th style={{ padding: '6px 8px', textAlign: 'center', width: '48px' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((it, idx) => {
                    const lineTot = (Number(it.quantity) || 0) * (parseFloat(it.unit_selling_price) || 0);
                    return (
                      <tr key={it.id || `new-${idx}`} style={{ borderBottom: '1px solid var(--border-color, #E2E8F0)' }}>
                        <td style={{ padding: '8px' }}>
                          <div style={{ fontWeight: 700 }}>{it.item_name}</div>
                          <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                            UID: {it.item_uid || 'N/A'}
                            {it.returned_quantity > 0 && ` · (${it.returned_quantity} returned)`}
                          </div>
                        </td>
                        <td style={{ padding: '8px' }}>
                          <input
                            type="number"
                            min={Math.max(1, it.returned_quantity || 1)}
                            value={it.quantity}
                            onChange={(e) => handleQtyChange(idx, e.target.value)}
                            style={{
                              width: '72px',
                              padding: '5px 8px',
                              borderRadius: '6px',
                              border: '1px solid var(--border-color, #CBD5E1)',
                              background: 'var(--card-bg, #FFFFFF)',
                              color: 'var(--text-primary)',
                              fontWeight: 700,
                            }}
                          />
                        </td>
                        <td style={{ padding: '8px' }}>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={it.unit_selling_price}
                            onChange={(e) => handlePriceChange(idx, e.target.value)}
                            style={{
                              width: '100px',
                              padding: '5px 8px',
                              borderRadius: '6px',
                              border: '1px solid var(--border-color, #CBD5E1)',
                              background: 'var(--card-bg, #FFFFFF)',
                              color: 'var(--text-primary)',
                              fontWeight: 700,
                            }}
                          />
                        </td>
                        <td style={{ padding: '8px', textAlign: 'right', fontWeight: 800 }}>
                          ₹{lineTot.toFixed(2)}
                        </td>
                        <td style={{ padding: '8px', textAlign: 'center' }}>
                          <button
                            type="button"
                            onClick={() => handleRemoveItem(idx)}
                            title="Remove Item"
                            style={{
                              background: 'transparent',
                              border: 'none',
                              color: '#DC2626',
                              cursor: 'pointer',
                              padding: '4px',
                            }}
                          >
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Discount, Tax, Summary Row */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '16px', flexWrap: 'wrap', paddingTop: '8px', borderTop: '1px solid var(--border-color, #E2E8F0)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <label style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-muted)' }}>Discount (₹):</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={discountAmount}
                  onChange={(e) => setDiscountAmount(e.target.value)}
                  style={{
                    width: '90px',
                    padding: '5px 8px',
                    borderRadius: '6px',
                    border: '1px solid var(--border-color, #CBD5E1)',
                    background: 'var(--card-bg, #FFFFFF)',
                    color: 'var(--text-primary)',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                  }}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <label style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-muted)' }}>Tax (₹):</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={taxAmount}
                  onChange={(e) => setTaxAmount(e.target.value)}
                  style={{
                    width: '80px',
                    padding: '5px 8px',
                    borderRadius: '6px',
                    border: '1px solid var(--border-color, #CBD5E1)',
                    background: 'var(--card-bg, #FFFFFF)',
                    color: 'var(--text-primary)',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                  }}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.94rem', fontWeight: 800 }}>
                <span style={{ color: 'var(--text-secondary)' }}>New Total:</span>
                <span style={{ color: '#059669' }}>₹{computedTotal.toFixed(2)}</span>
              </div>
            </div>
          </div>

          {/* Payment Mode & Settlement Panel */}
          <div
            style={{
              padding: '14px',
              borderRadius: '10px',
              background: 'var(--bg-surface, #F8FAFC)',
              border: '1px solid var(--border-color, #E2E8F0)',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', fontWeight: 800, color: 'var(--text-secondary)' }}>
              <CreditCard size={14} />
              <span>Payment Mode & Settlement</span>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              {[
                { id: 'cash', label: 'Cash', Icon: Banknote },
                { id: 'upi', label: 'UPI / QR', Icon: QrCode },
                { id: 'card', label: 'Card', Icon: CreditCard },
                { id: 'split', label: 'Split (Cash + UPI)', Icon: Split },
                { id: 'partial', label: 'Partial / Due', Icon: Receipt },
              ].map(({ id, label, Icon }) => {
                const active = paymentMethod === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => handlePaymentMethodChange(id)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '7px 14px',
                      borderRadius: '8px',
                      fontSize: '0.78rem',
                      fontWeight: 700,
                      border: active ? '2px solid #2563EB' : '1px solid var(--border-color, #CBD5E1)',
                      background: active ? 'rgba(37, 99, 235, 0.12)' : 'var(--card-bg, #FFFFFF)',
                      color: active ? '#2563EB' : 'var(--text-primary)',
                      cursor: 'pointer',
                    }}
                  >
                    <Icon size={14} />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>

            {paymentMethod === 'split' && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginTop: '4px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '4px' }}>
                    Split Cash Amount (₹)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={splitCash}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSplitCash(val);
                      const rem = Math.max(0, computedTotal - (parseFloat(val) || 0));
                      setSplitUpi(rem.toFixed(2));
                    }}
                    style={{
                      width: '100%',
                      padding: '7px 10px',
                      borderRadius: '6px',
                      border: '1px solid var(--border-color, #CBD5E1)',
                      background: 'var(--card-bg, #FFFFFF)',
                      color: 'var(--text-primary)',
                      fontWeight: 700,
                    }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '4px' }}>
                    Split UPI Amount (₹)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={splitUpi}
                    onChange={(e) => setSplitUpi(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '7px 10px',
                      borderRadius: '6px',
                      border: '1px solid var(--border-color, #CBD5E1)',
                      background: 'var(--card-bg, #FFFFFF)',
                      color: 'var(--text-primary)',
                      fontWeight: 700,
                    }}
                  />
                </div>
              </div>
            )}

            {paymentMethod === 'partial' && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px', marginTop: '4px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '4px' }}>
                    Initial Tender Mode
                  </label>
                  <select
                    value={initialPartialMethod}
                    onChange={(e) => setInitialPartialMethod(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '7px 10px',
                      borderRadius: '6px',
                      border: '1px solid var(--border-color, #CBD5E1)',
                      background: 'var(--card-bg, #FFFFFF)',
                      color: 'var(--text-primary)',
                      fontSize: '0.82rem',
                    }}
                  >
                    <option value="cash">Cash</option>
                    <option value="upi">UPI</option>
                    <option value="card">Card</option>
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '4px' }}>
                    Amount Paid (₹)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max={computedTotal}
                    value={amountPaid}
                    onChange={(e) => setAmountPaid(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '7px 10px',
                      borderRadius: '6px',
                      border: '1px solid var(--border-color, #CBD5E1)',
                      background: 'var(--card-bg, #FFFFFF)',
                      color: 'var(--text-primary)',
                      fontWeight: 700,
                    }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '4px' }}>
                    Resulting Balance Due
                  </label>
                  <div
                    style={{
                      padding: '7px 10px',
                      borderRadius: '6px',
                      background: 'rgba(236, 72, 153, 0.1)',
                      border: '1px solid rgba(236, 72, 153, 0.3)',
                      color: '#DB2777',
                      fontWeight: 800,
                      fontSize: '0.84rem',
                    }}
                  >
                    ₹{computedDue.toFixed(2)}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Mandatory Reason & Impact Notice */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <label style={{ fontSize: '0.8rem', fontWeight: 800, color: 'var(--text-primary)' }}>
              Mandatory Audit Reason <span style={{ color: '#DC2626' }}>*</span>
            </label>
            <textarea
              rows={2}
              required
              placeholder="e.g. Per Ticket #TKT-202611-0001: Customer paid via UPI rather than Cash."
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              style={{
                width: '100%',
                padding: '9px 12px',
                borderRadius: '8px',
                border: '1px solid var(--border-color, #CBD5E1)',
                background: 'var(--card-bg, #FFFFFF)',
                color: 'var(--text-primary)',
                fontSize: '0.82rem',
                resize: 'vertical',
                fontFamily: 'inherit',
              }}
            />

            <div
              style={{
                padding: '9px 12px',
                borderRadius: '8px',
                background: 'rgba(245, 158, 11, 0.1)',
                border: '1px solid rgba(245, 158, 11, 0.3)',
                color: '#B45309',
                fontSize: '0.75rem',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <AlertTriangle size={15} style={{ flexShrink: 0, color: '#D97706' }} />
              <span>
                Saving immediately recalculates Inventory Stock levels, Customer total spent & dues, Payment breakdowns, Closed Register Shift totals, Stakeholders & Accounting ledgers.
              </span>
            </div>
          </div>

          {/* Collapsible Edit History */}
          {editLogs.length > 0 && (
            <div style={{ borderTop: '1px solid var(--border-color, #E2E8F0)', paddingTop: '10px' }}>
              <button
                type="button"
                onClick={() => setShowHistory(!showHistory)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-secondary)',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                {showHistory ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <History size={14} />
                <span>Previous Admin Edits ({editLogs.length})</span>
              </button>

              {showHistory && (
                <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {editLogs.map((log) => (
                    <div
                      key={log.id}
                      style={{
                        padding: '8px 12px',
                        borderRadius: '6px',
                        background: 'var(--bg-surface, #F8FAFC)',
                        border: '1px solid var(--border-color, #E2E8F0)',
                        fontSize: '0.75rem',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
                        <span>{log.edited_by_name || 'Admin'}</span>
                        <span style={{ color: 'var(--text-muted)' }}>
                          {new Date(log.created_at).toLocaleString()}
                        </span>
                      </div>
                      <div style={{ color: 'var(--text-secondary)', marginTop: '2px' }}>
                        Reason: {log.reason}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Footer Action Buttons */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', paddingTop: '8px', borderTop: '1px solid var(--border-color, #E2E8F0)' }}>
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="btn btn-secondary"
              style={{ padding: '8px 18px', borderRadius: '8px', fontSize: '0.82rem', fontWeight: 600 }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              style={{
                padding: '8px 22px',
                borderRadius: '8px',
                fontSize: '0.82rem',
                fontWeight: 700,
                background: '#2563EB',
                color: '#FFFFFF',
                border: 'none',
                cursor: saving ? 'not-allowed' : 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              {saving ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />}
              <span>{saving ? 'Applying Synced Edit...' : 'Save Changes Across System'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
