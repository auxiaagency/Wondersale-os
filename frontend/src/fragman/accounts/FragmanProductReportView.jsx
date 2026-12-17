import React, { useState, useEffect, useCallback } from 'react';
import { fetchFragmanProductAnalytics } from '../api/fragmanApi';

export default function FragmanProductReportView({ refreshTick }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchFragmanProductAnalytics({ all_time: 'true' });
      setData(res);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshTick]);

  const products = data?.products || [];
  const batches = data?.batches || [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div className="glass-panel" style={{ padding: '18px', borderRadius: 'var(--radius-xl)', overflowX: 'auto' }}>
        <h3 style={{ margin: '0 0 12px', fontWeight: 800 }}>Per-Bottle-Size Product Sales Report</h3>
        <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
              <th style={{ padding: '10px' }}>UID</th>
              <th style={{ padding: '10px' }}>Perfume &amp; Bottle Size</th>
              <th style={{ padding: '10px' }}>Preset</th>
              <th style={{ padding: '10px' }}>Bottles Sold</th>
              <th style={{ padding: '10px' }}>Revenue</th>
              <th style={{ padding: '10px' }}>COGS</th>
              <th style={{ padding: '10px' }}>Net Profit</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)' }}>Loading report...</td></tr>
            ) : products.length === 0 ? (
              <tr><td colSpan={7} style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)' }}>No bottle sales recorded yet.</td></tr>
            ) : (
              products.map((p, idx) => (
                <tr key={idx} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                  <td style={{ padding: '10px', fontFamily: 'monospace' }}>{p.uid}</td>
                  <td style={{ padding: '10px', fontWeight: 700 }}>{p.product_name} ({p.bottle_size_ml}ml)</td>
                  <td style={{ padding: '10px' }}>{p.preset_name || '-'}</td>
                  <td style={{ padding: '10px', fontWeight: 800, color: '#34D399' }}>{p.units_sold}</td>
                  <td style={{ padding: '10px', fontWeight: 700 }}>₹{Number(p.revenue).toLocaleString('en-IN')}</td>
                  <td style={{ padding: '10px' }}>₹{Number(p.cogs).toLocaleString('en-IN')}</td>
                  <td style={{ padding: '10px', fontWeight: 800, color: '#38BDF8' }}>₹{Number(p.profit).toLocaleString('en-IN')}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="glass-panel" style={{ padding: '18px', borderRadius: 'var(--radius-xl)', overflowX: 'auto' }}>
        <h3 style={{ margin: '0 0 12px', fontWeight: 800 }}>Sales By Batch ID</h3>
        <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
              <th style={{ padding: '10px' }}>Batch ID</th>
              <th style={{ padding: '10px' }}>Bottle SKU</th>
              <th style={{ padding: '10px' }}>Date Made</th>
              <th style={{ padding: '10px' }}>Bottles Sold</th>
              <th style={{ padding: '10px' }}>Revenue</th>
            </tr>
          </thead>
          <tbody>
            {batches.map((b) => (
              <tr key={b.batch_number} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                <td style={{ padding: '10px', fontFamily: 'monospace', fontWeight: 700 }}>{b.batch_number}</td>
                <td style={{ padding: '10px' }}>{b.product_name}</td>
                <td style={{ padding: '10px', fontSize: '0.82rem' }}>{b.made_at ? new Date(b.made_at).toLocaleString('en-IN') : '-'}</td>
                <td style={{ padding: '10px', fontWeight: 800 }}>{b.units_sold}</td>
                <td style={{ padding: '10px', fontWeight: 700 }}>₹{Number(b.revenue).toLocaleString('en-IN')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
