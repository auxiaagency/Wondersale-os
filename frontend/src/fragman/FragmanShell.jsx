import React, { useState, useEffect, useCallback, Suspense } from 'react';
import {
  ArrowLeft,
  Layers,
  Receipt,
  FlaskConical,
  Droplets,
  BarChart3,
  Settings,
  RefreshCw,
  Users,
  ShieldCheck,
} from 'lucide-react';
import { fetchFragmanStoreConfig } from './api/fragmanApi';
import { syncFragmanTermsCache } from './utils/fragmanReceiptTerms';
import { lazyWithRetry } from '../utils/lazyWithRetry';

const FragmanOverviewView = lazyWithRetry(() => import('./views/FragmanOverviewView'));
const FragmanBillingView = lazyWithRetry(() => import('./pos/FragmanBillingView'));
const FragmanRawMaterialsView = lazyWithRetry(() => import('./views/FragmanRawMaterialsView'));
const FragmanPresetsView = lazyWithRetry(() => import('./views/FragmanPresetsView'));
const FragmanAccountsView = lazyWithRetry(() => import('./accounts/FragmanAccountsView'));
const FragmanSettingsView = lazyWithRetry(() => import('./views/FragmanSettingsView'));
const FragmanCustomersView = lazyWithRetry(() => import('./views/FragmanCustomersView'));
const FragmanAuditLogView = lazyWithRetry(() => import('./views/FragmanAuditLogView'));

const FRAGMAN_TABS = [
  { id: 'overview', label: 'Sales & Inventory', icon: Layers },
  { id: 'pos', label: 'Fragman POS', icon: Receipt },
  { id: 'raw_materials', label: 'Raw Materials', icon: Droplets },
  { id: 'presets', label: 'Perfume Presets & Batches', icon: FlaskConical },
  { id: 'customers', label: 'Customers', icon: Users },
  { id: 'accounts', label: 'Accounts & Finance', icon: BarChart3 },
  { id: 'audit_log', label: 'Audit Log', icon: ShieldCheck, adminOnly: true },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export default function FragmanShell({ currentUser, onBackToLauncher }) {
  const roleName = (currentUser?.role_details?.name || '').toLowerCase();
  const isAdminOrOwner = Boolean(
    currentUser?.is_owner ||
    currentUser?.role_details?.is_owner ||
    currentUser?.role_details?.is_admin ||
    roleName.includes('owner') ||
    roleName.includes('admin')
  );
  const visibleTabs = FRAGMAN_TABS.filter((t) => !t.adminOnly || isAdminOrOwner);
  const [activeTab, setActiveTab] = useState('overview');
  const [storeConfig, setStoreConfig] = useState(null);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);

  const loadStoreConfig = useCallback(async () => {
    try {
      const cfg = await fetchFragmanStoreConfig();
      setStoreConfig(cfg);
      syncFragmanTermsCache(cfg);
    } catch (err) {
      console.error('Failed to load Fragman store config', err);
    } finally {
      setLoadingConfig(false);
    }
  }, []);

  useEffect(() => {
    loadStoreConfig();
  }, [loadStoreConfig]);

  const triggerRefresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  return (
    <main
      className="fragman-shell-root"
      style={{
        flex: 1,
        maxWidth: '1480px',
        width: '100%',
        margin: '0 auto',
        padding: '20px 24px 40px',
      }}
    >
      {/* Top Fragman Workspace Bar */}
      <div
        className="glass-panel"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '16px',
          padding: '14px 20px',
          borderRadius: 'var(--radius-xl)',
          marginBottom: '20px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' }}>
          {onBackToLauncher && (
            <button
              type="button"
              onClick={onBackToLauncher}
              className="btn btn-secondary"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}
            >
              <ArrowLeft size={16} />
              <span>Menu</span>
            </button>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <img
              src="/assets/fragman-mark.png"
              alt="Fragman Mark"
              className="fragman-logo-adaptive"
              style={{ width: '28px', height: '28px', objectFit: 'contain' }}
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
              <img
                src="/assets/fragman-wordmark.png"
                alt="FRAGMAN"
                className="fragman-logo-adaptive"
                style={{ height: '20px', width: 'auto', objectFit: 'contain', objectPosition: 'left' }}
              />
              <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 600 }}>
                {storeConfig?.tagline || 'FINE FRAGRANCES & PERFUMERY'}
                {storeConfig?.gst_number ? ` • GST: ${storeConfig.gst_number}` : ''}
              </span>
            </div>
          </div>
        </div>

        {/* Sub-navigation Tabs */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {visibleTabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '7px',
                  padding: '9px 14px',
                  borderRadius: 'var(--radius-lg)',
                  border: isActive ? '1px solid rgba(225, 29, 72, 0.5)' : '1px solid var(--border-subtle)',
                  background: isActive ? 'rgba(225, 29, 72, 0.16)' : 'var(--bg-surface)',
                  color: isActive ? '#FB7185' : 'var(--text-secondary)',
                  fontWeight: isActive ? 700 : 600,
                  fontSize: '0.84rem',
                  cursor: 'pointer',
                  transition: 'all 0.2s ease',
                }}
              >
                <Icon size={16} />
                <span>{tab.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={triggerRefresh}
            className="btn btn-secondary btn-icon"
            title="Refresh Fragman Data"
            style={{ width: '36px', height: '36px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
          >
            <RefreshCw size={15} />
          </button>
        </div>
      </div>

      {/* Active Fragman Station */}
      <Suspense
        fallback={
          <div style={{ padding: '60px', textAlign: 'center', color: 'var(--text-muted)' }}>
            Loading Fragman station...
          </div>
        }
      >
        {activeTab === 'overview' && (
          <FragmanOverviewView
            currentUser={currentUser}
            storeConfig={storeConfig}
            refreshTick={refreshTick}
            onNavigateTab={setActiveTab}
            onUpdated={triggerRefresh}
          />
        )}
        {activeTab === 'pos' && (
          <FragmanBillingView
            currentUser={currentUser}
            storeConfig={storeConfig}
            refreshTick={refreshTick}
            onSaleCompleted={triggerRefresh}
          />
        )}
        {activeTab === 'raw_materials' && (
          <FragmanRawMaterialsView
            refreshTick={refreshTick}
            onUpdated={triggerRefresh}
          />
        )}
        {activeTab === 'presets' && (
          <FragmanPresetsView
            refreshTick={refreshTick}
            onUpdated={triggerRefresh}
          />
        )}
        {activeTab === 'customers' && (
          <FragmanCustomersView
            currentUser={currentUser}
            storeConfig={storeConfig}
            refreshTick={refreshTick}
            onUpdated={triggerRefresh}
          />
        )}
        {activeTab === 'audit_log' && isAdminOrOwner && (
          <FragmanAuditLogView refreshTick={refreshTick} />
        )}
        {activeTab === 'accounts' && (
          <FragmanAccountsView
            currentUser={currentUser}
            storeConfig={storeConfig}
            refreshTick={refreshTick}
            onUpdated={triggerRefresh}
          />
        )}
        {activeTab === 'settings' && (
          <FragmanSettingsView
            currentUser={currentUser}
            storeConfig={storeConfig}
            loadingConfig={loadingConfig}
            onConfigSaved={(updated) => {
              setStoreConfig(updated);
              syncFragmanTermsCache(updated);
            }}
          />
        )}
      </Suspense>
    </main>
  );
}
