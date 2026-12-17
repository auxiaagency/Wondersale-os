import React from 'react';
import { X, Layers, Calendar, Package, CheckCircle2 } from 'lucide-react';

export default function FragmanBatchSelectionModal({
  product,
  batches = [],
  loading = false,
  onSelectBatch,
  onClose,
}) {
  if (!product) return null;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.78)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 9999,
        padding: '16px',
      }}
      onClick={onClose}
    >
      <div
        className="glass-panel"
        style={{
          width: '100%',
          maxWidth: '520px',
          maxHeight: '85vh',
          overflowY: 'auto',
          padding: '22px',
          borderRadius: 'var(--radius-xl)',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Layers size={18} color="#E11D48" />
              <h3 style={{ margin: 0, fontWeight: 800 }}>Select Batch — {product.name}</h3>
            </div>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '4px' }}>
              {Number(product.bottle_size_ml)}ml bottle • Price: ₹{Number(product.selling_price).toFixed(2)} • UID: {product.uid}
            </div>
          </div>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}>
            <X size={18} />
          </button>
        </div>

        {loading ? (
          <div style={{ padding: '28px', textAlign: 'center', color: 'var(--text-muted)' }}>Loading available batches...</div>
        ) : batches.length === 0 ? (
          <div style={{ padding: '24px', textAlign: 'center', color: '#F87171', fontWeight: 600 }}>
            No active batches in stock for {product.name}. Blend a batch under Perfume Presets first.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {batches.map((b, idx) => (
              <button
                key={b.id}
                type="button"
                onClick={() => onSelectBatch(product, b)}
                style={{
                  textAlign: 'left',
                  padding: '12px 14px',
                  borderRadius: 'var(--radius-lg)',
                  border: idx === 0 ? '1.5px solid rgba(225, 29, 72, 0.6)' : '1px solid var(--border-subtle)',
                  background: 'var(--bg-surface)',
                  cursor: 'pointer',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '12px',
                  color: 'var(--text-primary)',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: '0.92rem' }}>{b.batch_number}</span>
                    {idx === 0 && (
                      <span style={{ fontSize: '0.68rem', fontWeight: 700, padding: '2px 7px', borderRadius: '999px', background: 'rgba(16,185,129,0.16)', color: '#34D399' }}>
                        OLDEST / FIFO
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <Calendar size={13} />
                      Made: {new Date(b.made_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                </div>

                <div style={{ textAlign: 'right' }}>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: 800, color: '#34D399', fontSize: '0.9rem' }}>
                    <Package size={14} />
                    <span>{b.bottles_remaining} left</span>
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>of {b.bottles_produced} made</div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
