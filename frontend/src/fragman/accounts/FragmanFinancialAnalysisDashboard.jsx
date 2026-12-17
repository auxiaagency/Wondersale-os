import React, { useState, useEffect, useCallback } from 'react';
import {
  TrendingUp,
  DollarSign,
  Receipt,
  Package,
  Droplets,
  ChevronRight,
  Award,
  ArrowLeft,
  Sparkles,
  Calendar,
} from 'lucide-react';
import { fetchFragmanFinancialAnalysis } from '../api/fragmanApi';
import FragmanGlowCurveChart from './FragmanGlowCurveChart';

export default function FragmanFinancialAnalysisDashboard({ refreshTick, onNavigateToExpenses }) {
  const now = new Date();
  const [mode, setMode] = useState('month'); // 'month' | 'all_time' | 'custom'
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [selectedPerfume, setSelectedPerfume] = useState(null);

  const loadAnalysis = useCallback(async () => {
    setLoading(true);
    try {
      const params = mode === 'all_time'
        ? { all_time: 'true' }
        : mode === 'custom' && startDate && endDate
        ? { start_date: startDate, end_date: endDate }
        : { year, month };
      const res = await fetchFragmanFinancialAnalysis(params);
      setData(res);
      if (res?.perfumes_ranking?.length > 0) {
        setSelectedPerfume((prev) => {
          if (!prev) return res.perfumes_ranking[0];
          const match = res.perfumes_ranking.find((p) => p.perfume_name === prev.perfume_name);
          return match || res.perfumes_ranking[0];
        });
      } else {
        setSelectedPerfume(null);
      }
    } catch (err) {
      console.error('Fragman financial analysis error:', err);
    } finally {
      setLoading(false);
    }
  }, [mode, year, month, startDate, endDate]);

  useEffect(() => {
    loadAnalysis();
  }, [loadAnalysis, refreshTick]);

  const s = data?.summary || {};
  const perfumes = data?.perfumes_ranking || [];
  const overallSizes = data?.bottle_sizes_overall || [];
  const chartSeries = data?.chart_series || [];
  const maxChartRev = Math.max(1, ...chartSeries.map((c) => c.revenue || 0));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
      {/* Period Selector */}
      <div className="glass-panel" style={{ padding: '14px 18px', borderRadius: 'var(--radius-xl)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
          <Calendar size={17} color="#38BDF8" />
          <span>Fragman Financial Period</span>
        </div>

        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <button type="button" onClick={() => setMode('month')} className={mode === 'month' ? 'btn btn-primary' : 'btn btn-secondary'} style={{ fontSize: '0.8rem' }}>Monthly</button>
          <button type="button" onClick={() => setMode('all_time')} className={mode === 'all_time' ? 'btn btn-primary' : 'btn btn-secondary'} style={{ fontSize: '0.8rem' }}>All Time</button>
          <button type="button" onClick={() => setMode('custom')} className={mode === 'custom' ? 'btn btn-primary' : 'btn btn-secondary'} style={{ fontSize: '0.8rem' }}>Custom Range</button>

          {mode === 'month' && (
            <>
              <select className="form-select" style={{ width: '120px' }} value={month} onChange={(e) => setMonth(Number(e.target.value))}>
                {['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map((mName, idx) => (
                  <option key={mName} value={idx + 1}>{mName}</option>
                ))}
              </select>
              <input type="number" className="form-input" style={{ width: '90px' }} value={year} onChange={(e) => setYear(Number(e.target.value))} />
            </>
          )}

          {mode === 'custom' && (
            <>
              <input type="date" className="form-input" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
              <input type="date" className="form-input" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            </>
          )}
        </div>
      </div>

      {loading ? (
        <div style={{ padding: '48px', textAlign: 'center', color: 'var(--text-muted)' }}>Computing Fragman financials...</div>
      ) : (
        <>
          {/* Financial KPI Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '14px' }}>
            <div className="glass-panel" style={{ padding: '16px', borderRadius: 'var(--radius-lg)' }}>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', fontWeight: 600 }}>Net Sales Revenue</div>
              <div style={{ fontSize: '1.55rem', fontWeight: 900, color: '#38BDF8', marginTop: '4px' }}>
                ₹{Number(s.net_sales || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </div>
              <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                Gross: ₹{Number(s.gross_sales || 0).toLocaleString('en-IN')} • {s.order_count || 0} bills
              </div>
            </div>

            <div className="glass-panel" style={{ padding: '16px', borderRadius: 'var(--radius-lg)' }}>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', fontWeight: 600 }}>Raw Material COGS</div>
              <div style={{ fontSize: '1.55rem', fontWeight: 900, color: '#F59E0B', marginTop: '4px' }}>
                ₹{Number(s.cogs || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </div>
              <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                Gross Profit: ₹{Number(s.gross_profit || 0).toLocaleString('en-IN')}
              </div>
            </div>

            <div className="glass-panel" style={{ padding: '16px', borderRadius: 'var(--radius-lg)' }}>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', fontWeight: 600 }}>Operating Expenses</div>
              <div style={{ fontSize: '1.55rem', fontWeight: 900, color: '#F87171', marginTop: '4px' }}>
                ₹{Number(s.operating_expenses || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </div>
              <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                Est. GST: ₹{Number(s.gst_liability || 0).toLocaleString('en-IN')}
                {onNavigateToExpenses && (
                  <button type="button" onClick={onNavigateToExpenses} style={{ marginLeft: '8px', background: 'none', border: 'none', color: '#38BDF8', cursor: 'pointer', fontSize: '0.74rem', fontWeight: 700 }}>
                    Manage
                  </button>
                )}
              </div>
            </div>

            <div className="glass-panel" style={{ padding: '16px', borderRadius: 'var(--radius-lg)' }}>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', fontWeight: 600 }}>Net Profit</div>
              <div style={{ fontSize: '1.55rem', fontWeight: 900, color: (s.net_profit || 0) >= 0 ? '#10B981' : '#EF4444', marginTop: '4px' }}>
                ₹{Number(s.net_profit || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </div>
              <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                Margin: {s.profit_margin_pct || 0}% • {s.total_units_sold || 0} bottles ({Number(s.total_ml_sold || 0).toFixed(0)} ml)
              </div>
            </div>
          </div>

          {/* Signature Full-Width Glow Curve Trajectory (Revenue vs Gross Profit) */}
          {chartSeries.length > 0 && (
            <FragmanGlowCurveChart
              data={chartSeries}
              title="Revenue & Gross Profit Trajectory"
              height={310}
            />
          )}

          {/* Interactive Perfume -> Bottle Size Best-Selling Drill-Down */}
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(280px, 1fr) minmax(340px, 1.35fr)', gap: '18px', alignItems: 'start' }}>
            {/* Left: Perfumes Ranking (Click a perfume like IceFresh) */}
            <div className="glass-panel" style={{ padding: '18px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Award size={18} color="#FBBF24" />
                <div>
                  <h3 style={{ margin: 0, fontWeight: 800, fontSize: '1.02rem' }}>Best-Selling Perfumes</h3>
                  <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>Click any perfume to see top-selling bottle sizes inside it</div>
                </div>
              </div>

              {perfumes.length === 0 ? (
                <div style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.84rem' }}>
                  No perfume sales recorded in this period.
                </div>
              ) : (
                perfumes.map((pf, idx) => {
                  const isSelected = selectedPerfume?.perfume_name === pf.perfume_name;
                  return (
                    <button
                      key={pf.perfume_name}
                      type="button"
                      onClick={() => setSelectedPerfume(pf)}
                      style={{
                        textAlign: 'left',
                        padding: '12px 14px',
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
                          <span style={{ fontWeight: 900, color: '#FBBF24', fontSize: '0.84rem' }}>#{idx + 1}</span>
                          <span style={{ fontWeight: 800, fontSize: '0.98rem' }}>{pf.perfume_name}</span>
                          <span style={{ fontSize: '0.7rem', padding: '2px 7px', borderRadius: '999px', background: 'rgba(16,185,129,0.16)', color: '#34D399', fontWeight: 700 }}>
                            Top: {pf.top_bottle_size}
                          </span>
                        </div>
                        <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                          {pf.units_sold} bottles sold • {Number(pf.total_ml_sold).toFixed(0)} ml total
                        </div>
                      </div>
                      <div style={{ textAlign: 'right', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <div>
                          <div style={{ fontWeight: 800 }}>₹{Number(pf.revenue).toLocaleString('en-IN')}</div>
                          <div style={{ fontSize: '0.72rem', color: '#34D399' }}>+₹{Number(pf.profit).toLocaleString('en-IN')} profit</div>
                        </div>
                        <ChevronRight size={16} color="var(--text-muted)" />
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            {/* Right: Selected Perfume Bottle-Size Breakdown (50ml -> 100ml -> 10ml) */}
            <div className="glass-panel" style={{ padding: '18px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {selectedPerfume ? (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <Sparkles size={18} color="#FB7185" />
                        <h3 style={{ margin: 0, fontWeight: 800 }}>{selectedPerfume.perfume_name} — Bottle Sizes Sold Most</h3>
                      </div>
                      <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '3px' }}>
                        Ranked from most sold to least sold bottle size inside {selectedPerfume.perfume_name}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {(selectedPerfume.bottle_sizes || []).map((bs, idx) => (
                      <div
                        key={bs.size_label}
                        style={{
                          padding: '12px 14px',
                          borderRadius: 'var(--radius-lg)',
                          background: 'var(--bg-surface)',
                          border: '1px solid var(--border-subtle)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '8px',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ width: '24px', height: '24px', borderRadius: '50%', background: idx === 0 ? '#E11D48' : 'rgba(148,163,184,0.2)', color: '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: '0.75rem' }}>
                              {idx + 1}
                            </span>
                            <div>
                              <div style={{ fontWeight: 800, fontSize: '0.96rem' }}>{bs.size_label} Bottle ({bs.product_name})</div>
                              <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                                {bs.total_ml_sold} ml sold • Stock left: {bs.current_stock} bottles
                              </div>
                            </div>
                          </div>
                          <div style={{ textAlign: 'right' }}>
                            <div style={{ fontWeight: 900, fontSize: '1rem', color: '#34D399' }}>{bs.units_sold} bottles ({bs.share_pct}%)</div>
                            <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                              Rev: ₹{Number(bs.revenue).toLocaleString('en-IN')} • Profit: ₹{Number(bs.profit).toLocaleString('en-IN')}
                            </div>
                          </div>
                        </div>

                        {/* Share progress bar */}
                        <div style={{ height: '7px', borderRadius: '999px', background: 'rgba(148,163,184,0.16)', overflow: 'hidden' }}>
                          <div
                            style={{
                              width: `${bs.share_pct}%`,
                              height: '100%',
                              borderRadius: '999px',
                              background: idx === 0 ? 'linear-gradient(90deg, #FB7185, #E11D48)' : '#38BDF8',
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div style={{ padding: '40px', textAlign: 'center', color: 'var(--text-muted)' }}>
                  Select a perfume on the left to inspect its bottle-size sales breakdown.
                </div>
              )}

              {/* Overall Bottle Sizes Across All Perfumes */}
              {overallSizes.length > 0 && (
                <div style={{ marginTop: '8px', paddingTop: '14px', borderTop: '1px solid var(--border-subtle)' }}>
                  <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '8px', textTransform: 'uppercase' }}>
                    Overall Bottle Sizes Sold (All Perfumes)
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    {overallSizes.map((os) => (
                      <div key={os.size_label} style={{ padding: '8px 12px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', fontSize: '0.8rem' }}>
                        <strong>{os.size_label}:</strong> {os.units_sold} btl (₹{Number(os.revenue).toLocaleString('en-IN')})
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
