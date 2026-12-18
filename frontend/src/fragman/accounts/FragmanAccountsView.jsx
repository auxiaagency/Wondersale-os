import React, { useState, useEffect, useCallback } from 'react';
import {
  BarChart3,
  Wallet,
  Receipt,
  Banknote,
  ShieldCheck,
  PackageSearch,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  fetchFragmanOperatingExpenses,
  createFragmanOperatingExpense,
  deleteFragmanOperatingExpense,
} from '../api/fragmanApi';
import FragmanFinancialAnalysisDashboard from './FragmanFinancialAnalysisDashboard';
import FragmanSalesInvoicesLedgerView from './FragmanSalesInvoicesLedgerView';
import FragmanCounterPayoutsLedgerView from './FragmanCounterPayoutsLedgerView';
import FragmanOwnerExpenseLedger from './FragmanOwnerExpenseLedger';
import FragmanProductReportView from './FragmanProductReportView';

const EXPENSE_CATEGORIES = [
  { id: 'rent', name: 'Store Rent & Lease' },
  { id: 'utilities', name: 'Electricity, Water & Utilities' },
  { id: 'packaging', name: 'Packaging, Bottles & Stationery' },
  { id: 'marketing', name: 'Advertising & Marketing' },
  { id: 'logistics', name: 'Freight, Courier & Logistics' },
  { id: 'repairs', name: 'Maintenance & Repairs' },
  { id: 'other', name: 'Other Operating Expense' },
];

export default function FragmanAccountsView({ currentUser, storeConfig, refreshTick, onUpdated }) {
  const [activeTab, setActiveTab] = useState('analysis');
  const [localTick, setLocalTick] = useState(0);
  const [expenses, setExpenses] = useState([]);
  const [expForm, setExpForm] = useState({
    category: 'packaging',
    title: '',
    amount: '',
    expense_date: new Date().toISOString().slice(0, 10),
    payment_method: 'cash',
    vendor_name: '',
  });

  const combinedTick = (refreshTick || 0) + localTick;
  const bumpAll = useCallback(() => {
    setLocalTick((t) => t + 1);
    onUpdated?.();
  }, [onUpdated]);

  const loadExpenses = useCallback(async () => {
    try {
      const res = await fetchFragmanOperatingExpenses();
      setExpenses(Array.isArray(res) ? res : res?.results || []);
    } catch {}
  }, []);

  useEffect(() => {
    if (activeTab === 'operating_expenses') loadExpenses();
  }, [activeTab, loadExpenses, combinedTick]);

  const handleAddExpense = async (e) => {
    e.preventDefault();
    await createFragmanOperatingExpense(expForm);
    setExpForm({ category: 'packaging', title: '', amount: '', expense_date: new Date().toISOString().slice(0, 10), payment_method: 'cash', vendor_name: '' });
    loadExpenses();
    bumpAll();
  };

  const handleDeleteExpense = async (expenseId) => {
    await deleteFragmanOperatingExpense(expenseId);
    loadExpenses();
    bumpAll();
  };

  const tabs = [
    { id: 'analysis', label: 'Financial Analysis', icon: BarChart3 },
    { id: 'operating_expenses', label: 'Operating Expenses', icon: Wallet },
    { id: 'invoices_ledger', label: 'Sales Invoices', icon: Receipt },
    { id: 'counter_payouts', label: 'Counter Payouts', icon: Banknote },
    { id: 'owner_ledger', label: 'Owner Ledger', icon: ShieldCheck },
    { id: 'product_report', label: 'Bottle & Product Report', icon: PackageSearch },
  ];

  return (
    <div className="fragman-station-root" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div className="glass-panel" style={{ padding: '10px 14px', borderRadius: 'var(--radius-xl)', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={active ? 'btn btn-primary' : 'btn btn-secondary'}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.82rem' }}
            >
              <Icon size={15} />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {activeTab === 'analysis' && (
        <FragmanFinancialAnalysisDashboard
          refreshTick={combinedTick}
          onNavigateToExpenses={() => setActiveTab('operating_expenses')}
        />
      )}

      {activeTab === 'operating_expenses' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <form onSubmit={handleAddExpense} className="glass-panel" style={{ padding: '18px', borderRadius: 'var(--radius-xl)', display: 'grid', gridTemplateColumns: '1.2fr 1.8fr 1fr 1fr auto', gap: '10px', alignItems: 'end' }}>
            <div>
              <label style={{ fontSize: '0.76rem', fontWeight: 600 }}>Category</label>
              <select className="form-select" value={expForm.category} onChange={(e) => setExpForm({ ...expForm, category: e.target.value })}>
                {EXPENSE_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div>
              <label style={{ fontSize: '0.76rem', fontWeight: 600 }}>Title *</label>
              <input required className="form-input" value={expForm.title} onChange={(e) => setExpForm({ ...expForm, title: e.target.value })} placeholder="e.g. Fragman Counter Rent" />
            </div>
            <div>
              <label style={{ fontSize: '0.76rem', fontWeight: 600 }}>Amount (₹) *</label>
              <input type="number" step="0.01" required className="form-input" value={expForm.amount} onChange={(e) => setExpForm({ ...expForm, amount: e.target.value })} />
            </div>
            <div>
              <label style={{ fontSize: '0.76rem', fontWeight: 600 }}>Date</label>
              <input type="date" className="form-input" value={expForm.expense_date} onChange={(e) => setExpForm({ ...expForm, expense_date: e.target.value })} />
            </div>
            <button type="submit" className="btn btn-primary" style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
              <Plus size={15} /> Add Expense
            </button>
          </form>

          <div className="glass-panel" style={{ padding: '18px', borderRadius: 'var(--radius-xl)', overflowX: 'auto' }}>
            <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
                  <th style={{ padding: '10px' }}>Ref #</th>
                  <th style={{ padding: '10px' }}>Date</th>
                  <th style={{ padding: '10px' }}>Category</th>
                  <th style={{ padding: '10px' }}>Title</th>
                  <th style={{ padding: '10px' }}>Amount</th>
                  <th style={{ padding: '10px', textAlign: 'right' }}>Delete</th>
                </tr>
              </thead>
              <tbody>
                {expenses.map((ex) => (
                  <tr key={ex.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                    <td style={{ padding: '10px', fontFamily: 'monospace' }}>{ex.expense_number}</td>
                    <td style={{ padding: '10px' }}>{ex.expense_date}</td>
                    <td style={{ padding: '10px' }}>{ex.category_display || ex.category}</td>
                    <td style={{ padding: '10px', fontWeight: 700 }}>{ex.title}</td>
                    <td style={{ padding: '10px', fontWeight: 800, color: '#F87171' }}>₹{Number(ex.amount).toFixed(2)}</td>
                    <td style={{ padding: '10px', textAlign: 'right' }}>
                      <button type="button" className="btn btn-secondary" style={{ padding: '4px 8px', color: '#F87171' }} onClick={() => handleDeleteExpense(ex.id)}>
                        <Trash2 size={13} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'invoices_ledger' && (
        <FragmanSalesInvoicesLedgerView currentUser={currentUser} storeConfig={storeConfig} refreshTick={combinedTick} onUpdated={bumpAll} />
      )}

      {activeTab === 'counter_payouts' && (
        <FragmanCounterPayoutsLedgerView currentUser={currentUser} refreshTick={combinedTick} onUpdated={bumpAll} />
      )}

      {activeTab === 'owner_ledger' && (
        <FragmanOwnerExpenseLedger currentUser={currentUser} refreshTick={combinedTick} onUpdated={bumpAll} />
      )}

      {activeTab === 'product_report' && (
        <FragmanProductReportView refreshTick={combinedTick} />
      )}
    </div>
  );
}
