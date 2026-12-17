import React, { useEffect, useState } from 'react';
import {
  X,
  Printer,
  FileDown,
  ExternalLink,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  Package,
} from 'lucide-react';
import {
  fetchDeliveryReceiptData,
  markDeliveryReceiptPrinted,
  downloadDeliveryReceiptPdf,
} from '../api';

export default function DeliveryReceiptModal({
  shipmentId,
  labelUrl = '',
  onClose,
  onPrinted,
}) {
  const [receipt, setReceipt] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [printing, setPrinting] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  useEffect(() => {
    if (!shipmentId) return;
    let active = true;
    setLoading(true);
    setError('');
    fetchDeliveryReceiptData(shipmentId)
      .then((data) => {
        if (active) setReceipt(data);
      })
      .catch((err) => {
        if (active) setError(err.message || 'Unable to load store delivery receipt.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [shipmentId]);

  if (!shipmentId) return null;

  const handlePrint4x6 = async () => {
    const printEl = document.getElementById('printable-delivery-receipt-4x6');
    if (!printEl || !receipt) return;

    setPrinting(true);
    try {
      const printStats = await markDeliveryReceiptPrinted(shipmentId);
      setReceipt((prev) =>
        prev ? { ...prev, receipt_printed_count: printStats.receipt_printed_count } : prev
      );
      onPrinted?.(printStats);
    } catch (err) {
      console.warn('Print audit counter warning:', err);
    }

    const clone = printEl.cloneNode(true);
    clone.style.cssText = '';

    const pw = window.open('', '_blank', 'width=540,height=780');
    if (!pw) {
      setPrinting(false);
      window.print();
      return;
    }

    pw.document.open();
    pw.document.write(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Delivery Receipt ${receipt.receipt_number} - ${receipt.order_number}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@500;600;700;800;900&display=swap" rel="stylesheet" />
  <style>
    @page {
      size: 4in 6in;
      margin: 0;
    }
    *, *::before, *::after {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: 4in;
      height: 6in;
      background: #FFFFFF;
      color: #000000;
      font-family: 'Montserrat', -apple-system, BlinkMacSystemFont, sans-serif;
    }
    #printable-delivery-receipt-4x6 {
      width: 4in;
      height: 6in;
      padding: 0.14in;
      background: #FFFFFF;
      color: #000000;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      overflow: hidden;
    }
    .dlv-outer-frame {
      width: 100%;
      height: 100%;
      border: 1.5px solid #000000;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      overflow: hidden;
    }
    img.dlv-awb-barcode {
      image-rendering: pixelated;
      image-rendering: crisp-edges;
    }
  </style>
</head>
<body>
${clone.outerHTML}
</body>
</html>`);
    pw.document.close();

    const trigger = async () => {
      try {
        const imgs = Array.from(pw.document.images || []);
        await Promise.all(
          imgs.map((img) => {
            if (img.complete && img.naturalWidth > 0) return Promise.resolve();
            if (img.decode) return img.decode().catch(() => {});
            return new Promise((resolve) => {
              img.onload = resolve;
              img.onerror = resolve;
              setTimeout(resolve, 600);
            });
          })
        );
      } finally {
        setTimeout(() => {
          pw.focus();
          pw.print();
          setPrinting(false);
        }, 120);
      }
    };
    trigger();
  };

  const handleDownloadPdf = async () => {
    if (!receipt) return;
    setDownloadingPdf(true);
    try {
      await downloadDeliveryReceiptPdf(
        shipmentId,
        `Delivery_Receipt_4x6_${receipt.receipt_number || receipt.order_number}`
      );
    } catch (err) {
      alert(err.message || 'Failed to download 4x6 PDF.');
    } finally {
      setDownloadingPdf(false);
    }
  };

  const cons = receipt?.consignee || {};
  const store = receipt?.store || {};
  const dims = receipt?.dimensions_cm || {};
  const items = receipt?.items || [];

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        backgroundColor: 'rgba(0, 0, 0, 0.82)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '18px',
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '500px',
          maxHeight: '94vh',
          background: '#111827',
          border: '1px solid rgba(255,255,255,0.14)',
          borderRadius: '18px',
          boxShadow: '0 25px 60px rgba(0,0,0,0.7)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: '#F8FAFC',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Controls */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 18px',
            borderBottom: '1px solid rgba(255,255,255,0.1)',
            background: 'rgba(15, 23, 42, 0.9)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div
              style={{
                width: '34px',
                height: '34px',
                borderRadius: '10px',
                background: 'rgba(14, 165, 233, 0.16)',
                color: '#38BDF8',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Package size={18} />
            </div>
            <div>
              <div style={{ fontWeight: 800, fontSize: '0.96rem' }}>
                4×6&quot; Store Delivery Receipt
              </div>
              <div style={{ fontSize: '0.75rem', color: '#94A3B8' }}>
                Standard 4×6 inch thermal shipping label (101.6 × 152.4 mm)
                {receipt?.receipt_printed_count > 0
                  ? ` • Printed ${receipt.receipt_printed_count}x`
                  : ''}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            style={{
              background: 'rgba(255,255,255,0.08)',
              border: 'none',
              borderRadius: '8px',
              color: '#CBD5E1',
              width: '32px',
              height: '32px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Preview Canvas */}
        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '16px',
            background: '#1E293B',
            display: 'flex',
            justifyContent: 'center',
          }}
        >
          {loading ? (
            <div style={{ padding: '60px 20px', textAlign: 'center', color: '#CBD5E1' }}>
              <Loader2 size={28} className="animate-spin" style={{ margin: '0 auto 10px' }} />
              <div style={{ fontSize: '0.86rem' }}>Generating 4×6&quot; Store Delivery Receipt...</div>
            </div>
          ) : error ? (
            <div
              style={{
                padding: '24px',
                borderRadius: '12px',
                background: 'rgba(239,68,68,0.14)',
                border: '1px solid rgba(239,68,68,0.4)',
                color: '#FCA5A5',
                textAlign: 'center',
                alignSelf: 'center',
              }}
            >
              <AlertTriangle size={26} style={{ margin: '0 auto 8px' }} />
              <div style={{ fontWeight: 700, marginBottom: '4px' }}>Cannot Print Receipt</div>
              <div style={{ fontSize: '0.84rem' }}>{error}</div>
            </div>
          ) : receipt ? (
            <div
              id="printable-delivery-receipt-4x6"
              style={{
                width: '4in',
                minHeight: '6in',
                padding: '0.14in',
                background: '#FFFFFF',
                color: '#000000',
                fontFamily: "'Montserrat', sans-serif",
                boxShadow: '0 10px 30px rgba(0,0,0,0.45)',
                boxSizing: 'border-box',
              }}
            >
              <div
                className="dlv-outer-frame"
                style={{
                  width: '100%',
                  minHeight: '5.72in',
                  border: '1.5px solid #000000',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                }}
              >
                {/* 1. Header Strip + Payment Mode Badge */}
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'stretch',
                    borderBottom: '1.5px solid #000000',
                  }}
                >
                  <div style={{ padding: '6px 8px', flex: 1 }}>
                    <div style={{ fontWeight: 900, fontSize: '15px', letterSpacing: '0.8px', lineHeight: 1.1 }}>
                      WONDER SALE
                    </div>
                    <div style={{ fontWeight: 800, fontSize: '9px', letterSpacing: '0.6px', marginTop: '2px' }}>
                      STORE DELIVERY RECEIPT
                    </div>
                    <div style={{ fontWeight: 600, fontSize: '8.5px', marginTop: '3px', lineHeight: 1.2 }}>
                      {receipt.courier_name} ({receipt.service_type}) | {receipt.routing_code}
                    </div>
                  </div>
                  <div
                    style={{
                      background: '#000000',
                      color: '#FFFFFF',
                      padding: '6px 10px',
                      minWidth: '112px',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'center',
                      alignItems: 'center',
                      textAlign: 'center',
                    }}
                  >
                    <div style={{ fontWeight: 900, fontSize: '12px', letterSpacing: '0.5px' }}>
                      {receipt.payment_type === 'COD' ? 'COD: COLLECT' : 'PREPAID'}
                    </div>
                    <div style={{ fontWeight: 800, fontSize: '10px', marginTop: '2px' }}>
                      {receipt.payment_type === 'COD'
                        ? `₹${Number(receipt.cod_amount || 0).toFixed(2)}`
                        : `Val: ₹${Number(receipt.declared_value || 0).toFixed(2)}`}
                    </div>
                  </div>
                </div>

                {/* 2. AWB Code128 Barcode Block */}
                <div
                  style={{
                    padding: '6px 8px',
                    borderBottom: '1.5px solid #000000',
                    textAlign: 'center',
                  }}
                >
                  {receipt.awb_barcode_data_uri ? (
                    <img
                      src={receipt.awb_barcode_data_uri}
                      alt={`AWB ${receipt.awb_number}`}
                      className="dlv-awb-barcode"
                      style={{
                        width: '92%',
                        height: '44px',
                        objectFit: 'fill',
                        display: 'block',
                        margin: '0 auto 3px auto',
                      }}
                    />
                  ) : null}
                  <div style={{ fontWeight: 900, fontSize: '12px', letterSpacing: '0.8px', fontFamily: 'monospace' }}>
                    AWB: {receipt.awb_number}
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: '8.5px',
                      fontWeight: 700,
                      marginTop: '3px',
                    }}
                  >
                    <span>Order: #{receipt.order_number}</span>
                    <span>Receipt: {receipt.receipt_number} | {receipt.dispatch_date_str}</span>
                  </div>
                </div>

                {/* 3. Deliver To (Consignee) Block */}
                <div style={{ padding: '6px 8px', borderBottom: '1.5px solid #000000' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                    <span style={{ fontSize: '8.5px', fontWeight: 800, letterSpacing: '0.4px' }}>
                      DELIVER TO (CONSIGNEE):
                    </span>
                    <span style={{ fontSize: '12px', fontWeight: 900 }}>
                      PIN: {cons.pincode || '—'}
                    </span>
                  </div>
                  <div style={{ fontWeight: 900, fontSize: '12px', marginTop: '2px' }}>
                    {cons.name}
                  </div>
                  <div style={{ fontSize: '9.5px', fontWeight: 600, lineHeight: 1.28, marginTop: '2px' }}>
                    {cons.address_line}
                    {cons.landmark ? `, ${cons.landmark}` : ''}
                  </div>
                  <div style={{ fontSize: '9.5px', fontWeight: 800, marginTop: '2px' }}>
                    {[cons.city, cons.state].filter(Boolean).join(', ')} — {cons.pincode}
                  </div>
                  <div style={{ fontSize: '9.5px', fontWeight: 800, marginTop: '2px' }}>
                    Mobile: {cons.phone}
                    {cons.alternate_phone ? ` / Alt: ${cons.alternate_phone}` : ''}
                  </div>
                </div>

                {/* 4. Shipped From (Store) + Package & Approval Metadata */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1.25fr 1fr',
                    borderBottom: '1.5px solid #000000',
                  }}
                >
                  <div style={{ padding: '5px 7px', borderRight: '1px solid #000000' }}>
                    <div style={{ fontSize: '8px', fontWeight: 800, marginBottom: '2px' }}>
                      SHIPPED FROM / RETURN TO:
                    </div>
                    <div style={{ fontSize: '9.5px', fontWeight: 800 }}>{store.name}</div>
                    <div style={{ fontSize: '8px', fontWeight: 600, lineHeight: 1.25, marginTop: '1px' }}>
                      {store.address}, {store.city} - {store.pincode}
                    </div>
                    <div style={{ fontSize: '8px', fontWeight: 700, marginTop: '2px' }}>
                      Ph: {store.phone} | GST: {store.gst_number || 'N/A'}
                    </div>
                  </div>
                  <div style={{ padding: '5px 7px', fontSize: '8px', fontWeight: 600, lineHeight: 1.35 }}>
                    <div style={{ fontWeight: 800, marginBottom: '2px' }}>PACKAGE &amp; APPROVAL:</div>
                    <div>Wt: <strong>{receipt.package_weight_grams}g ({receipt.package_weight_kg}kg)</strong></div>
                    <div>Dim: <strong>{dims.length}×{dims.breadth}×{dims.height} cm</strong></div>
                    <div>Appr: <strong>{receipt.approved_by_name}</strong></div>
                    <div>Time: <strong>{receipt.dispatch_time_str}</strong> | Box 1/1</div>
                  </div>
                </div>

                {/* 5. Itemized Contents Table */}
                <div style={{ padding: '5px 8px', flex: 1 }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '8.5px' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid #000000', fontWeight: 800 }}>
                        <th style={{ textAlign: 'left', paddingBottom: '2px' }}>ITEM / SKU</th>
                        <th style={{ textAlign: 'right', paddingBottom: '2px', width: '48px' }}>HSN</th>
                        <th style={{ textAlign: 'right', paddingBottom: '2px', width: '30px' }}>QTY</th>
                        <th style={{ textAlign: 'right', paddingBottom: '2px', width: '58px' }}>AMT</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.slice(0, 5).map((it, idx) => (
                        <tr key={idx} style={{ borderBottom: '1px dotted #9CA3AF' }}>
                          <td style={{ padding: '2px 4px 2px 0', fontWeight: 600 }}>
                            {String(it.name || '').slice(0, 28)}
                          </td>
                          <td style={{ textAlign: 'right', padding: '2px 0', fontWeight: 600 }}>
                            {it.hsn || '-'}
                          </td>
                          <td style={{ textAlign: 'right', padding: '2px 0', fontWeight: 700 }}>
                            {it.quantity}
                          </td>
                          <td style={{ textAlign: 'right', padding: '2px 0', fontWeight: 700 }}>
                            ₹{Number(it.total_price || 0).toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {items.length > 5 && (
                    <div style={{ fontSize: '7.8px', fontStyle: 'italic', marginTop: '2px', fontWeight: 600 }}>
                      + {items.length - 5} more item(s) inside package
                    </div>
                  )}
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      borderTop: '1px solid #000000',
                      marginTop: '4px',
                      paddingTop: '3px',
                      fontSize: '9px',
                      fontWeight: 800,
                    }}
                  >
                    <span>Units: {receipt.total_units} | Ship: ₹{Number(receipt.shipping_fee || 0).toFixed(2)}</span>
                    <span>TOTAL: ₹{Number(receipt.declared_value || 0).toFixed(2)}</span>
                  </div>
                </div>

                {/* 6. Store Handover & Return Footer */}
                <div
                  style={{
                    borderTop: '1.5px solid #000000',
                    padding: '5px 8px',
                    fontSize: '7.8px',
                    fontWeight: 700,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                    <span>Packed By: __________________</span>
                    <span>Rider Sign/Time: __________________</span>
                  </div>
                  <div style={{ textAlign: 'center', fontWeight: 800, fontSize: '7.6px' }}>
                    If undelivered, return to {store.name} ({store.pincode}) | Help: {store.phone}
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </div>

        {/* Footer Action Bar */}
        <div
          style={{
            padding: '12px 18px',
            borderTop: '1px solid rgba(255,255,255,0.1)',
            background: 'rgba(15, 23, 42, 0.95)',
            display: 'flex',
            flexWrap: 'wrap',
            gap: '8px',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          {labelUrl ? (
            <a
              href={labelUrl}
              target="_blank"
              rel="noreferrer"
              className="btn btn-secondary btn-sm"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
            >
              <ExternalLink size={14} />
              <span>Courier Label</span>
            </a>
          ) : (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.76rem', color: '#10B981' }}>
              <CheckCircle2 size={14} />
              <span>Approved &amp; Ready for 4×6 Print</span>
            </div>
          )}

          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              onClick={handleDownloadPdf}
              disabled={!receipt || downloadingPdf}
              className="btn btn-secondary btn-sm"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
            >
              {downloadingPdf ? <Loader2 size={14} className="animate-spin" /> : <FileDown size={14} />}
              <span>Download 4×6 PDF</span>
            </button>

            <button
              type="button"
              onClick={handlePrint4x6}
              disabled={!receipt || printing}
              className="btn btn-primary btn-sm"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
            >
              {printing ? <Loader2 size={14} className="animate-spin" /> : <Printer size={14} />}
              <span>Print 4×6 Receipt</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
