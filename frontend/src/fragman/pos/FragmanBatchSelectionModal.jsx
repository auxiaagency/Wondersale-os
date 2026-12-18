import React, { useState, useEffect } from 'react';
import { X, Layers, Calendar, Droplets, Store, Archive, CheckCircle2 } from 'lucide-react';

const STANDARD_SIZES = [10, 20, 30, 50, 100];

export default function FragmanBatchSelectionModal({
  preset,
  batches = [],
  loading = false,
  reservedMlByBatch = {},
  onAddToCart,
  onClose,
}) {
  const [selectedBatch, setSelectedBatch] = useState(null);
  const [selectedSizeMl, setSelectedSizeMl] = useState(50);
  const [quantity, setQuantity] = useState(1);
  const [customPrice, setCustomPrice] = useState('');

  useEffect(() => {
    if (batches.length > 0) {
      setSelectedBatch(batches[0]);
    } else {
      setSelectedBatch(null);
    }
  }, [batches]);

  // Resolve configured price for selectedSizeMl
  useEffect(() => {
    if (!preset) return;
    const match = (preset.bottle_prices || []).find(
      (bp) => Number(bp.bottle_size_ml) === Number(selectedSizeMl) && bp.is_active !== false
    );
    setCustomPrice(match ? String(Number(match.selling_price)) : '0');
  }, [preset, selectedSizeMl]);

  if (!preset) return null;

  const availableBatchMl = selectedBatch
    ? Math.max(0, Number(selectedBatch.volume_remaining_ml || 0) - (reservedMlByBatch[selectedBatch.id] || 0))
    : 0;
  const requiredMl = selectedSizeMl * quantity;
  const canAdd = Boolean(selectedBatch) && quantity > 0 && requiredMl <= availableBatchMl && parseFloat(customPrice || 0) >= 0;

  const getPriceForSize = (sz) => {
    const match = (preset.bottle_prices || []).find((bp) => Number(bp.bottle_size_ml) === sz && bp.is_active !== false);
    return match ? Number(match.selling_price) : null;
  };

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
          maxWidth: '580px',
          maxHeight: '90vh',
          overflowY: 'auto',
          padding: '22px',
          borderRadius: 'var(--radius-xl)',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Layers size={18} color="#E11D48" />
              <h3 style={{ margin: 0, fontWeight: 800 }}>{preset.name} ({preset.concentration_label})</h3>
            </div>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '4px' }}>
              Step 1: Pick Batch (ml) &bull; Step 2: Choose Bottle Size (10 / 20 / 30 / 50 / 100 ml)
            </div>
          </div>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}>
            <X size={18} />
          </button>
        </div>

        {/* Step 1: Select Bulk Batch */}
        <div>
          <div style={{ fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '8px' }}>
            1. Select Active Batch
          </div>
          {loading ? (
            <div style={{ padding: '20px', textAlign: 'center', color: 'var(--text-muted)' }}>Loading active batches...</div>
          ) : batches.length === 0 ? (
            <div style={{ padding: '20px', textAlign: 'center', color: '#F87171', fontWeight: 600 }}>
              No active batches in stock for {preset.name}. Blend a batch under Perfume Presets first.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '200px', overflowY: 'auto' }}>
              {batches.map((b, idx) => {
                const remMl = Math.max(0, Number(b.volume_remaining_ml || 0) - (reservedMlByBatch[b.id] || 0));
                const isSelected = selectedBatch?.id === b.id;
                const isStorage = b.location === 'storage';
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setSelectedBatch(b)}
                    style={{
                      textAlign: 'left',
                      padding: '11px 13px',
                      borderRadius: 'var(--radius-lg)',
                      border: isSelected ? '1.5px solid #E11D48' : '1px solid var(--border-subtle)',
                      background: isSelected ? 'rgba(225, 29, 72, 0.14)' : 'var(--bg-surface)',
                      cursor: 'pointer',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '10px',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: '0.9rem' }}>{b.batch_number}</span>
                        {idx === 0 && (
                          <span style={{ fontSize: '0.66rem', fontWeight: 700, padding: '2px 6px', borderRadius: '999px', background: 'rgba(16,185,129,0.16)', color: '#34D399' }}>
                            FIFO
                          </span>
                        )}
                        <span style={{ fontSize: '0.68rem', fontWeight: 700, padding: '2px 7px', borderRadius: '999px', display: 'inline-flex', alignItems: 'center', gap: '3px', background: isStorage ? 'rgba(245,158,11,0.14)' : 'rgba(16,185,129,0.14)', color: isStorage ? '#FBBF24' : '#34D399' }}>
                          {isStorage ? <Archive size={10} /> : <Store size={10} />}
                          {isStorage ? 'Storage' : 'Store'}
                        </span>
                      </div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '3px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <Calendar size={12} />
                        Made: {new Date(b.made_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      </div>
                    </div>

                    <div style={{ textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: 800, color: '#38BDF8', fontSize: '0.92rem' }}>
                        <Droplets size={14} />
                        <span>{remMl.toFixed(0)} ml left</span>
                      </div>
                      <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>of {Number(b.volume_produced_ml).toFixed(0)} ml</div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Step 2: Choose Bottle Size */}
        {selectedBatch && (
          <>
            <div>
              <div style={{ fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '8px' }}>
                2. Choose Bottle Size to Fill
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(92px, 1fr))', gap: '8px' }}>
                {Array.from(
                  new Set([
                    ...STANDARD_SIZES,
                    ...((preset.bottle_prices || []).map((bp) => Number(bp.bottle_size_ml))),
                  ])
                )
                  .sort((a, b) => a - b)
                  .map((sz) => {
                  const cfgPrice = getPriceForSize(sz);
                  const active = selectedSizeMl === sz;
                  const fits = sz <= availableBatchMl;
                  return (
                    <button
                      key={sz}
                      type="button"
                      disabled={!fits}
                      onClick={() => setSelectedSizeMl(sz)}
                      style={{
                        padding: '10px 6px',
                        borderRadius: 'var(--radius-lg)',
                        border: active ? '1.5px solid #E11D48' : '1px solid var(--border-subtle)',
                        background: active ? 'rgba(225, 29, 72, 0.16)' : 'var(--bg-surface)',
                        color: 'var(--text-primary)',
                        cursor: fits ? 'pointer' : 'not-allowed',
                        opacity: fits ? 1 : 0.4,
                        textAlign: 'center',
                      }}
                    >
                      <div style={{ fontWeight: 800, fontSize: '0.92rem' }}>{sz} ml</div>
                      <div style={{ fontSize: '0.74rem', color: cfgPrice !== null ? '#34D399' : 'var(--text-muted)', fontWeight: 700, marginTop: '2px' }}>
                        {cfgPrice !== null ? `₹${cfgPrice}` : 'Custom'}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
              <div>
                <label style={{ fontSize: '0.76rem', fontWeight: 600 }}>Quantity (Bottles)</label>
                <input
                  type="number"
                  min="1"
                  className="form-input"
                  value={quantity}
                  onChange={(e) => setQuantity(Math.max(1, parseInt(e.target.value || '1', 10)))}
                />
              </div>
              <div>
                <label style={{ fontSize: '0.76rem', fontWeight: 600 }}>Selling Price per Bottle (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  className="form-input"
                  value={customPrice}
                  onChange={(e) => setCustomPrice(e.target.value)}
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '6px' }}>
              <div style={{ fontSize: '0.8rem', color: requiredMl > availableBatchMl ? '#F87171' : 'var(--text-muted)', fontWeight: 600 }}>
                Will deduct <strong>{requiredMl} ml</strong> from {selectedBatch.batch_number}
              </div>
              <button
                type="button"
                disabled={!canAdd}
                className="btn btn-primary"
                onClick={() => onAddToCart(preset, selectedBatch, selectedSizeMl, quantity, parseFloat(customPrice || 0))}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
              >
                <CheckCircle2 size={15} />
                <span>Add to Cart</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
