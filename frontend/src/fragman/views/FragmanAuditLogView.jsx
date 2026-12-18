import React, { useState, useEffect, useCallback } from 'react';
import { History, Search, ChevronDown, ChevronRight, ShieldCheck } from 'lucide-react';
import { fetchFragmanAuditLogs } from '../api/fragmanApi';

const MODULE_OPTIONS = [
  { id: 'all', label: 'All Modules' },
  { id: 'raw_material', label: 'Raw Materials' },
  { id: 'preset', label: 'Presets' },
  { id: 'batch', label: 'Batches' },
  { id: 'sale', label: 'Sales & POS' },
  { id: 'customer', label: 'Customers' },
  { id: 'expense', label: 'Expenses' },
  { id: 'payout', label: 'Payouts' },
  { id: 'settings', label: 'Settings' },
];

export default function FragmanAuditLogView({ refreshTick }) {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [moduleFilter, setModuleFilter] = useState('all');
  const [actionFilter, setActionFilter] = useState('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [search, setSearch] = useState('');
  const [expandedId, setExpandedId] = useState(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const params = { module: moduleFilter, action: actionFilter };
      if (startDate) params.start_date = startDate;
      if (endDate) params.end_date = endDate;
      if (search.trim()) params.search = search.trim();
      const res = await fetchFragmanAuditLogs(params);
      setLogs(Array.isArray(res) ? res : res?.results || []);
    } catch (err) {
      console.error('Failed to load audit logs', err);
      setLogs([]);
    } finally {
      setLoading(false);
    }
  }, [moduleFilter, actionFilter, startDate, endDate, search]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs, refreshTick]);

  return (
    <div className="fragman-station-root" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div className="glass-panel" style={{ padding: '16px 18px', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <ShieldCheck size={18} color="#34D399" />
            <h3 style={{ margin: 0, fontWeight: 800 }}>Fragman Audit Log</h3>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <input type="date" className="form-input" value={startDate} onChange={(e) => setStartDate(e.target.value)} style={{ width: '150px' }} />
            <input type="date" className="form-input" value={endDate} onChange={(e) => setEndDate(e.target.value)} style={{ width: '150px' }} />
            <select className="form-select" value={actionFilter} onChange={(e) => setActionFilter(e.target.value)} style={{ width: '160px' }}>
              <option value="all">All Actions</option>
              <option value="create">Created</option>
              <option value="update">Updated</option>
              <option value="delete">Deleted</option>
              <option value="reverse">Reversed</option>
              <option value="location_toggle">Location Moved</option>
              <option value="edit_bill">Edited Bill</option>
              <option value="cancel_bill">Cancelled Bill</option>
            </select>
            <div style={{ position: 'relative' }}>
              <Search size={15} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
              <input
                className="form-input"
                style={{ paddingLeft: '32px', width: '220px' }}
                placeholder="Search ref, staff, summary..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          {MODULE_OPTIONS.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setModuleFilter(m.id)}
              className={moduleFilter === m.id ? 'btn btn-primary' : 'btn btn-secondary'}
              style={{ fontSize: '0.76rem', padding: '5px 10px' }}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      <div className="glass-panel" style={{ padding: '16px', borderRadius: 'var(--radius-xl)', overflowX: 'auto' }}>
        <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
              <th style={{ padding: '10px', width: '32px' }} />
              <th style={{ padding: '10px' }}>Timestamp</th>
              <th style={{ padding: '10px' }}>Staff</th>
              <th style={{ padding: '10px' }}>Module</th>
              <th style={{ padding: '10px' }}>Action</th>
              <th style={{ padding: '10px' }}>Reference</th>
              <th style={{ padding: '10px' }}>Summary</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} style={{ padding: '28px', textAlign: 'center', color: 'var(--text-muted)' }}>Loading audit logs...</td></tr>
            ) : logs.length === 0 ? (
              <tr><td colSpan={7} style={{ padding: '28px', textAlign: 'center', color: 'var(--text-muted)' }}>No audit entries match the selected filters.</td></tr>
            ) : (
              logs.map((lg) => {
                const isExp = expandedId === lg.id;
                const hasDiff = (lg.before_data && Object.keys(lg.before_data).length > 0) || (lg.after_data && Object.keys(lg.after_data).length > 0);
                return (
                  <React.Fragment key={lg.id}>
                    <tr
                      onClick={() => hasDiff && setExpandedId(isExp ? null : lg.id)}
                      style={{ borderBottom: '1px solid var(--border-subtle)', cursor: hasDiff ? 'pointer' : 'default' }}
                    >
                      <td style={{ padding: '10px', color: 'var(--text-muted)' }}>
                        {hasDiff ? (isExp ? <ChevronDown size={15} /> : <ChevronRight size={15} />) : null}
                      </td>
                      <td style={{ padding: '10px', fontSize: '0.8rem', whiteSpace: 'nowrap' }}>
                        {new Date(lg.created_at).toLocaleString('en-IN')}
                      </td>
                      <td style={{ padding: '10px', fontWeight: 600 }}>{lg.performed_by_name}</td>
                      <td style={{ padding: '10px', textTransform: 'uppercase', fontSize: '0.72rem', fontWeight: 700, color: '#38BDF8' }}>
                        {lg.module}
                      </td>
                      <td style={{ padding: '10px', textTransform: 'uppercase', fontSize: '0.72rem', fontWeight: 700 }}>
                        {lg.action}
                      </td>
                      <td style={{ padding: '10px', fontFamily: 'monospace', fontSize: '0.78rem' }}>{lg.entity_ref || '-'}</td>
                      <td style={{ padding: '10px', fontSize: '0.84rem' }}>
                        {lg.summary}
                        {lg.reason && <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>Reason: {lg.reason}</div>}
                      </td>
                    </tr>
                    {isExp && (
                      <tr style={{ background: 'rgba(15, 23, 42, 0.35)' }}>
                        <td colSpan={7} style={{ padding: '12px 18px' }}>
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                            <div>
                              <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#F87171', marginBottom: '4px' }}>BEFORE</div>
                              <pre style={{ margin: 0, fontSize: '0.74rem', padding: '10px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)', overflowX: 'auto' }}>
                                {JSON.stringify(lg.before_data || {}, null, 2)}
                              </pre>
                            </div>
                            <div>
                              <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#34D399', marginBottom: '4px' }}>AFTER</div>
                              <pre style={{ margin: 0, fontSize: '0.74rem', padding: '10px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)', overflowX: 'auto' }}>
                                {JSON.stringify(lg.after_data || {}, null, 2)}
                              </pre>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
