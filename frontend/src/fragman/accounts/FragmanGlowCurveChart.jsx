import React, { useState, useMemo, useRef, useEffect } from 'react';
import { TrendingUp } from 'lucide-react';

function formatCompactINR(val) {
  if (!val) return '₹0';
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 10000000) return `${sign}₹${(abs / 10000000).toFixed(2)}Cr`;
  if (abs >= 100000) return `${sign}₹${(abs / 100000).toFixed(1)}L`;
  if (abs >= 1000) return `${sign}₹${(abs / 1000).toFixed(1)}k`;
  return `${sign}₹${Math.round(abs)}`;
}

function getCatmullRomBezierPath(points, tension = 0.25) {
  if (!points || points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  if (points.length === 2) {
    return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)} L ${points[1].x.toFixed(2)} ${points[1].y.toFixed(2)}`;
  }
  let path = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = i > 0 ? points[i - 1] : points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = i < points.length - 2 ? points[i + 2] : p2;
    const cp1x = p1.x + ((p2.x - p0.x) / 6) * (1 - tension);
    const cp1y = p1.y + ((p2.y - p0.y) / 6) * (1 - tension);
    const cp2x = p2.x - ((p3.x - p1.x) / 6) * (1 - tension);
    const cp2y = p2.y - ((p3.y - p1.y) / 6) * (1 - tension);
    path += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return path;
}

export default function FragmanGlowCurveChart({
  data = [],
  title = 'Revenue & Gross Profit Trajectory',
  height = 310,
}) {
  const containerRef = useRef(null);
  const [svgWidth, setSvgWidth] = useState(820);
  const [hoveredIdx, setHoveredIdx] = useState(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const w = el.clientWidth;
      if (w > 280) setSvgWidth(w);
    };
    updateWidth();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateWidth);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, []);

  const padLeft = 64;
  const padRight = 28;
  const padTop = 26;
  const padBottom = 38;
  const plotW = Math.max(200, svgWidth - padLeft - padRight);
  const plotH = Math.max(140, height - padTop - padBottom);

  const { maxVal, yTicks, revPts, profPts } = useMemo(() => {
    const rawMax = Math.max(100, ...data.map((d) => Math.max(d.revenue || 0, d.profit || 0)));
    const niceMax = Math.ceil(rawMax / 500) * 500 || 1000;
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => ({
      val: niceMax * t,
      y: padTop + plotH * (1 - t),
    }));

    const n = data.length;
    const getX = (idx) => {
      if (n <= 1) return padLeft + plotW / 2;
      return padLeft + (idx / (n - 1)) * plotW;
    };
    const getY = (v) => padTop + plotH * (1 - Math.max(0, v || 0) / niceMax);

    return {
      maxVal: niceMax,
      yTicks: ticks,
      revPts: data.map((d, i) => ({ x: getX(i), y: getY(d.revenue), item: d })),
      profPts: data.map((d, i) => ({ x: getX(i), y: getY(d.profit), item: d })),
    };
  }, [data, plotW, plotH, padLeft, padTop]);

  const revPath = getCatmullRomBezierPath(revPts);
  const profPath = getCatmullRomBezierPath(profPts);
  const baselineY = padTop + plotH;

  const revAreaPath = revPts.length > 1
    ? `${revPath} L ${revPts[revPts.length - 1].x.toFixed(2)} ${baselineY} L ${revPts[0].x.toFixed(2)} ${baselineY} Z`
    : '';
  const profAreaPath = profPts.length > 1
    ? `${profPath} L ${profPts[profPts.length - 1].x.toFixed(2)} ${baselineY} L ${profPts[0].x.toFixed(2)} ${baselineY} Z`
    : '';

  const hovered = hoveredIdx !== null ? data[hoveredIdx] : null;
  const hoveredX = hoveredIdx !== null && revPts[hoveredIdx] ? revPts[hoveredIdx].x : null;

  return (
    <div className="glass-panel" style={{ padding: '20px 22px', borderRadius: 'var(--radius-xl)', position: 'relative' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '10px' }}>
        <h3 style={{ margin: 0, fontWeight: 800, fontSize: '1.05rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
          <TrendingUp size={18} color="#38BDF8" />
          <span>{title}</span>
        </h3>
        <div style={{ display: 'flex', gap: '16px', fontSize: '0.8rem', fontWeight: 700 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: 'var(--text-secondary)' }}>
            <span style={{ width: '11px', height: '11px', borderRadius: '50%', background: '#FB7185', boxShadow: '0 0 8px rgba(251,113,133,0.7)', display: 'inline-block' }} />
            Net Revenue
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: 'var(--text-secondary)' }}>
            <span style={{ width: '11px', height: '11px', borderRadius: '50%', background: '#34D399', boxShadow: '0 0 8px rgba(52,211,153,0.7)', display: 'inline-block' }} />
            Gross Profit
          </span>
        </div>
      </div>

      <div ref={containerRef} style={{ width: '100%', position: 'relative' }}>
        <svg width={svgWidth} height={height} style={{ display: 'block', overflow: 'visible' }}>
          <defs>
            <linearGradient id="fragmanRevArea" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#FB7185" stopOpacity="0.34" />
              <stop offset="100%" stopColor="#E11D48" stopOpacity="0.01" />
            </linearGradient>
            <linearGradient id="fragmanProfArea" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#34D399" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#10B981" stopOpacity="0.01" />
            </linearGradient>
            <filter id="fragmanGlowLine" x="-20%" y="-20%" width="140%" height="140%">
              <feDropShadow dx="0" dy="2" stdDeviation="3" floodOpacity="0.35" />
            </filter>
          </defs>

          {/* Horizontal Gridlines & Y Labels */}
          {yTicks.map((tk, idx) => (
            <g key={idx}>
              <line
                x1={padLeft}
                y1={tk.y}
                x2={padLeft + plotW}
                y2={tk.y}
                stroke="var(--border-subtle, rgba(255,255,255,0.08))"
                strokeDasharray={idx === 0 ? 'none' : '4 4'}
                strokeWidth="1"
              />
              <text
                x={padLeft - 10}
                y={tk.y + 4}
                textAnchor="end"
                fontSize="11"
                fontWeight="600"
                fill="var(--text-muted, #94A3B8)"
              >
                {formatCompactINR(tk.val)}
              </text>
            </g>
          ))}

          {/* Area Fills */}
          {revAreaPath && <path d={revAreaPath} fill="url(#fragmanRevArea)" />}
          {profAreaPath && <path d={profAreaPath} fill="url(#fragmanProfArea)" />}

          {/* Smooth Glowing Curves */}
          {revPath && (
            <path d={revPath} fill="none" stroke="#FB7185" strokeWidth="3" strokeLinecap="round" filter="url(#fragmanGlowLine)" />
          )}
          {profPath && (
            <path d={profPath} fill="none" stroke="#34D399" strokeWidth="2.6" strokeLinecap="round" filter="url(#fragmanGlowLine)" />
          )}

          {/* Hover Vertical Crosshair */}
          {hoveredX !== null && (
            <line
              x1={hoveredX}
              y1={padTop}
              x2={hoveredX}
              y2={baselineY}
              stroke="rgba(255,255,255,0.25)"
              strokeDasharray="3 3"
              strokeWidth="1.5"
            />
          )}

          {/* Data Points & X-axis Date Labels */}
          {revPts.map((pt, idx) => {
            const pPt = profPts[idx];
            const isHov = hoveredIdx === idx;
            const dObj = new Date(pt.item.date + 'T00:00:00');
            const label = isNaN(dObj.getTime())
              ? pt.item.date.slice(5)
              : dObj.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
            return (
              <g key={pt.item.date}>
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={isHov ? 6.5 : 4.5}
                  fill="#0F172A"
                  stroke="#FB7185"
                  strokeWidth={isHov ? 3 : 2.2}
                />
                {pPt && (
                  <circle
                    cx={pPt.x}
                    cy={pPt.y}
                    r={isHov ? 6 : 4}
                    fill="#0F172A"
                    stroke="#34D399"
                    strokeWidth={isHov ? 3 : 2}
                  />
                )}
                <text
                  x={pt.x}
                  y={baselineY + 22}
                  textAnchor="middle"
                  fontSize="11.5"
                  fontWeight={isHov ? '800' : '600'}
                  fill={isHov ? 'var(--text-primary, #F8FAFC)' : 'var(--text-muted, #94A3B8)'}
                >
                  {label}
                </text>
                {/* Invisible wider hit target for smooth hover */}
                <rect
                  x={pt.x - Math.max(24, plotW / Math.max(2, revPts.length * 2))}
                  y={padTop}
                  width={Math.max(48, plotW / Math.max(1, revPts.length))}
                  height={plotH + 28}
                  fill="transparent"
                  style={{ cursor: 'crosshair' }}
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onMouseLeave={() => setHoveredIdx(null)}
                />
              </g>
            );
          })}
        </svg>

        {/* Floating Tooltip */}
        {hovered && hoveredX !== null && (
          <div
            className="glass-panel"
            style={{
              position: 'absolute',
              top: '12px',
              left: hoveredX > svgWidth * 0.65 ? `${Math.max(12, hoveredX - 205)}px` : `${Math.min(svgWidth - 210, hoveredX + 14)}px`,
              padding: '10px 14px',
              borderRadius: 'var(--radius-lg)',
              border: '1px solid var(--border-subtle)',
              boxShadow: '0 12px 30px rgba(0,0,0,0.45)',
              pointerEvents: 'none',
              minWidth: '185px',
              zIndex: 20,
              fontSize: '0.8rem',
            }}
          >
            <div style={{ fontWeight: 800, marginBottom: '6px', color: 'var(--text-primary)' }}>{hovered.date}</div>
            <div style={{ display: 'flex', justifyContent: 'space-between', color: '#FB7185', fontWeight: 700 }}>
              <span>Revenue:</span>
              <span>₹{Number(hovered.revenue).toLocaleString('en-IN')}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', color: '#34D399', fontWeight: 700, marginTop: '2px' }}>
              <span>Gross Profit:</span>
              <span>₹{Number(hovered.profit).toLocaleString('en-IN')}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)', fontSize: '0.74rem', marginTop: '4px', paddingTop: '4px', borderTop: '1px solid var(--border-subtle)' }}>
              <span>{hovered.orders} bill(s)</span>
              <span>{hovered.units} bottle(s)</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
