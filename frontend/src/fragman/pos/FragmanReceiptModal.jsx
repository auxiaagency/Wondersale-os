import React, { useState } from 'react';
import { Printer, X, Copy, Check, FileDown, MessageCircle } from 'lucide-react';
import { sendFragmanWhatsAppReceipt } from '../utils/fragmanWhatsappService';
import { saveFragmanReceiptAsPdf, generateFragmanReceiptPdfBlob } from '../utils/saveFragmanReceiptAsPdf';
import {
  getFragmanTermsText,
  getFragmanTermsFontSize,
  renderFragmanFormattedTerms,
} from '../utils/fragmanReceiptTerms';

export default function FragmanReceiptModal({
  order,
  storeConfig = null,
  onClose,
  showNotification,
}) {
  const [isSendingWhatsApp, setIsSendingWhatsApp] = useState(false);
  const [copiedInvoice, setCopiedInvoice] = useState(false);

  if (!order) return null;

  const cfg = storeConfig || order.store_details || {};
  const storeName = cfg.store_name || cfg.name || order.store_name || 'FRAGMAN';
  const tagline = cfg.tagline || 'FINE FRAGRANCES & PERFUMERY';
  const storeAddress = cfg.address || '';
  const storePhone = cfg.phone || '';
  const storeGst = cfg.gst_number || '';

  const d = new Date(order.created_at || Date.now());
  const dateStr = `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
  const timeStr = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });

  const isExchange = Boolean(order.is_exchange || order.invoice_number?.startsWith('FRG-EXC-'));
  const isReturn = !isExchange && Boolean(order.invoice_number?.startsWith('FRG-RET-') || order.status === 'refunded');
  const totalUnits = order.items?.reduce((s, it) => s + (it.quantity || 1), 0) || 1;
  const totalAmtFormatted = parseFloat(order.total_amount || 0).toFixed(2);
  const payMethod = String(order.payment_method || 'cash').toUpperCase();
  const contactLine = [storeAddress, storePhone ? `M-${storePhone}` : ''].filter(Boolean).join('. ');

  const handleSavePdf = async () => {
    try {
      const el = document.getElementById('printable-pos-receipt');
      await saveFragmanReceiptAsPdf(order.invoice_number || 'bill', el);
      showNotification?.('success', `Saved Fragman_Invoice_${order.invoice_number}.pdf`);
    } catch (err) {
      showNotification?.('error', err.message || 'Failed to save PDF');
    }
  };

  const handleWhatsApp = async () => {
    setIsSendingWhatsApp(true);
    try {
      const el = document.getElementById('printable-pos-receipt');
      const blob = el ? await generateFragmanReceiptPdfBlob(order.invoice_number, el) : null;
      await sendFragmanWhatsAppReceipt(order, blob, (fb) => {
        showNotification?.(fb.success ? 'success' : 'error', fb.message);
      });
    } finally {
      setIsSendingWhatsApp(false);
    }
  };

  const handleCopy = () => {
    if (!order.invoice_number) return;
    navigator.clipboard?.writeText(order.invoice_number);
    setCopiedInvoice(true);
    setTimeout(() => setCopiedInvoice(false), 2000);
  };

  return (
    <div
      className="receipt-modal-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0,0,0,0.85)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 9999,
        padding: '20px',
      }}
      onClick={onClose}
    >
      <div
        className="receipt-modal-card"
        style={{
          width: '100%',
          maxWidth: '380px',
          maxHeight: '92vh',
          borderRadius: 'var(--radius-xl, 20px)',
          border: '1px solid #D1D5DB',
          boxShadow: '0 24px 60px rgba(0,0,0,0.85)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          background: '#FFFFFF',
          color: '#000000',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          id="printable-pos-receipt"
          style={{
            width: '100%',
            maxWidth: '340px',
            margin: '0 auto',
            padding: '18px 16px 14px',
            fontFamily: "'Montserrat', sans-serif",
            fontWeight: 700,
            background: '#FFFFFF',
            color: '#000000',
            fontSize: '0.72rem',
            lineHeight: 1.35,
            boxSizing: 'border-box',
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
          }}
        >
          {/* Wordmark on Top + Tagline */}
          <div style={{ textAlign: 'center', marginBottom: '6px' }}>
            <img
              src="/assets/fragman-wordmark.png"
              alt={storeName}
              style={{ height: '24px', width: 'auto', objectFit: 'contain', margin: '4px auto 5px auto', display: 'block' }}
            />
            <div style={{ fontSize: '0.64rem', fontWeight: 800, letterSpacing: '1.8px', color: isReturn ? '#EF4444' : isExchange ? '#2563EB' : '#111827', textTransform: 'uppercase' }}>
              {isReturn ? 'RETURN & REFUND VOUCHER' : isExchange ? 'EXCHANGE TAX INVOICE' : tagline}
            </div>
          </div>

          {contactLine ? (
            <div style={{ textAlign: 'center', fontSize: '0.68rem', paddingBottom: '6px', borderBottom: '1px dashed #000' }}>
              {contactLine}
            </div>
          ) : (
            <div style={{ borderBottom: '1px dashed #000', marginBottom: '6px' }} />
          )}

          {/* Meta */}
          <div style={{ padding: '6px 0', borderBottom: '1px dashed #000', fontSize: '0.69rem', display: 'flex', justifyContent: 'space-between' }}>
            <div>
              <div><strong>{isReturn ? 'VOUCHER NO.' : 'INVOICE NO.'} {order.invoice_number}</strong></div>
              <div>Name: {order.customer_name || 'Walk-in Customer'}</div>
              {order.customer_phone && <div>Mobile: {order.customer_phone}</div>}
              {storeGst && <div>GST NO: {storeGst}</div>}
            </div>
            <div style={{ textAlign: 'right' }}>
              <div><strong>Date: {dateStr}</strong></div>
              <div>Time: {timeStr}</div>
              <div>Mode: {payMethod}</div>
              <div>Cashier: {order.cashier_name || 'Cashier'}</div>
            </div>
          </div>

          {/* Line Items */}
          <div style={{ padding: '6px 0', borderBottom: '1px dashed #000' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 34px 54px 60px', fontWeight: 900, fontSize: '0.68rem', borderBottom: '1px solid #000', paddingBottom: '3px', marginBottom: '4px' }}>
              <span>Item / Batch</span>
              <span style={{ textAlign: 'center' }}>Qty</span>
              <span style={{ textAlign: 'right' }}>Rate</span>
              <span style={{ textAlign: 'right' }}>Total</span>
            </div>
            {(order.items || []).map((it, idx) => (
              <div key={idx} style={{ marginBottom: '4px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 34px 54px 60px', fontSize: '0.69rem' }}>
                  <span>{it.item_name}</span>
                  <span style={{ textAlign: 'center' }}>{it.quantity}</span>
                  <span style={{ textAlign: 'right' }}>{parseFloat(it.unit_selling_price || 0).toFixed(2)}</span>
                  <span style={{ textAlign: 'right' }}>{parseFloat(it.total_price || 0).toFixed(2)}</span>
                </div>
                {it.batch_number_snapshot && (
                  <div style={{ fontSize: '0.6rem', color: '#4B5563' }}>
                    Batch: {it.batch_number_snapshot}
                    {it.batch_made_at_snapshot ? ` (${new Date(it.batch_made_at_snapshot).toLocaleDateString('en-IN')})` : ''}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Totals */}
          <div style={{ padding: '6px 0', borderBottom: '1px dashed #000', fontSize: '0.7rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Total Bottles: {totalUnits}</span>
              <span>Subtotal: ₹{parseFloat(order.subtotal || order.total_amount || 0).toFixed(2)}</span>
            </div>
            {parseFloat(order.discount_amount || 0) > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Discount</span>
                <span>-₹{parseFloat(order.discount_amount).toFixed(2)}</span>
              </div>
            )}
            {parseFloat(order.tax_amount || 0) > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.64rem', color: '#374151' }}>
                <span>Incl. GST</span>
                <span>₹{parseFloat(order.tax_amount).toFixed(2)}</span>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.95rem', fontWeight: 900, marginTop: '4px', paddingTop: '4px', borderTop: '1px solid #000' }}>
              <span>GRAND TOTAL</span>
              <span>₹{totalAmtFormatted}</span>
            </div>
            {parseFloat(order.balance_due || 0) > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', color: '#DC2626', marginTop: '2px' }}>
                <span>Paid: ₹{parseFloat(order.amount_paid || 0).toFixed(2)}</span>
                <span>Due: ₹{parseFloat(order.balance_due).toFixed(2)}</span>
              </div>
            )}
          </div>

          {/* Terms */}
          <div style={{ padding: '6px 0', fontSize: getFragmanTermsFontSize(cfg), color: '#1F2937' }}>
            <div style={{ fontWeight: 900, marginBottom: '2px', fontSize: '0.64rem' }}>TERMS &amp; CONDITIONS:</div>
            {renderFragmanFormattedTerms(getFragmanTermsText(cfg))}
          </div>

          {/* Compact Mark Footer */}
          <div style={{ textAlign: 'center', marginTop: '8px', paddingTop: '6px', borderTop: '1px dashed #000', fontSize: '0.64rem' }}>
            <img src="/assets/fragman-mark.png" alt="Fragman" style={{ height: '16px', width: 'auto', margin: '0 auto 3px', display: 'block' }} />
            <div style={{ fontWeight: 900 }}>THANK YOU &bull; VISIT {storeName} AGAIN</div>
          </div>
        </div>

        {/* Action Buttons */}
        <div
          className="no-print"
          style={{
            padding: '12px 14px',
            borderTop: '1px solid #E5E7EB',
            background: '#F9FAFB',
            display: 'flex',
            gap: '8px',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', gap: '6px' }}>
            <button type="button" onClick={() => window.print()} className="btn btn-primary" style={{ padding: '6px 10px', fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
              <Printer size={14} /> Print
            </button>
            <button type="button" onClick={handleSavePdf} className="btn btn-secondary" style={{ padding: '6px 10px', fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
              <FileDown size={14} /> PDF
            </button>
            <button type="button" onClick={handleWhatsApp} disabled={isSendingWhatsApp || !order.customer_phone} className="btn btn-secondary" style={{ padding: '6px 10px', fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
              <MessageCircle size={14} /> {isSendingWhatsApp ? 'Sending...' : 'WhatsApp'}
            </button>
            <button type="button" onClick={handleCopy} className="btn btn-secondary" style={{ padding: '6px 8px', fontSize: '0.78rem' }} title="Copy Invoice #">
              {copiedInvoice ? <Check size={14} /> : <Copy size={14} />}
            </button>
          </div>
          <button type="button" onClick={onClose} className="btn btn-secondary" style={{ padding: '6px 10px', fontSize: '0.78rem' }}>
            <X size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
