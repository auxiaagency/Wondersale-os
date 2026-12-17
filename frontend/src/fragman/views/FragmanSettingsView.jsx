import React, { useState, useEffect } from 'react';
import { Save, CheckCircle2, AlertCircle } from 'lucide-react';
import { updateFragmanStoreConfig } from '../api/fragmanApi';

export default function FragmanSettingsView({ storeConfig, loadingConfig, onConfigSaved }) {
  const [form, setForm] = useState({
    store_name: 'FRAGMAN',
    tagline: 'FINE FRAGRANCES & PERFUMERY',
    gst_number: '',
    phone: '',
    email: '',
    address: '',
    city: '',
    state: '',
    pincode: '',
    gst_rate: '18.00',
    enable_gst: true,
    gst_calculation_mode: 'all',
    receipt_terms_text: '',
    receipt_terms_font_size: '0.58rem',
  });
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState(null);

  useEffect(() => {
    if (storeConfig) {
      setForm({
        store_name: storeConfig.store_name || 'FRAGMAN',
        tagline: storeConfig.tagline || 'FINE FRAGRANCES & PERFUMERY',
        gst_number: storeConfig.gst_number || '',
        phone: storeConfig.phone || '',
        email: storeConfig.email || '',
        address: storeConfig.address || '',
        city: storeConfig.city || '',
        state: storeConfig.state || '',
        pincode: storeConfig.pincode || '',
        gst_rate: String(storeConfig.gst_rate ?? '18.00'),
        enable_gst: Boolean(storeConfig.enable_gst ?? true),
        gst_calculation_mode: storeConfig.gst_calculation_mode || 'all',
        receipt_terms_text: storeConfig.receipt_terms_text || '',
        receipt_terms_font_size: storeConfig.receipt_terms_font_size || '0.58rem',
      });
    }
  }, [storeConfig]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setStatusMsg(null);
    try {
      const updated = await updateFragmanStoreConfig(form);
      onConfigSaved?.(updated);
      setStatusMsg({ type: 'success', text: 'Fragman print & store settings saved!' });
    } catch (err) {
      setStatusMsg({ type: 'error', text: err.message });
    } finally {
      setSaving(false);
    }
  };

  if (loadingConfig) {
    return <div style={{ padding: '40px', textAlign: 'center', color: 'var(--text-muted)' }}>Loading Fragman settings...</div>;
  }

  return (
    <form onSubmit={handleSubmit} className="glass-panel" style={{ padding: '24px', borderRadius: 'var(--radius-xl)', maxWidth: '880px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '18px' }}>
      <div>
        <h2 style={{ margin: 0, fontWeight: 800 }}>Fragman Store &amp; Thermal Print Settings</h2>
        <p style={{ margin: '4px 0 0', fontSize: '0.84rem', color: 'var(--text-muted)' }}>
          Customize GSTIN, phone number, address, receipt tagline, and terms printed on Fragman bills &amp; PDFs.
        </p>
      </div>

      {statusMsg && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 'var(--radius-lg)',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            background: statusMsg.type === 'error' ? 'rgba(239,68,68,0.14)' : 'rgba(16,185,129,0.14)',
            color: statusMsg.type === 'error' ? '#FCA5A5' : '#6EE7B7',
          }}
        >
          {statusMsg.type === 'error' ? <AlertCircle size={16} /> : <CheckCircle2 size={16} />}
          <span>{statusMsg.text}</span>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
        <div>
          <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Print Store / Brand Name</label>
          <input className="form-input" value={form.store_name} onChange={(e) => setForm({ ...form, store_name: e.target.value })} />
        </div>
        <div>
          <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Print Receipt Tagline</label>
          <input className="form-input" value={form.tagline} onChange={(e) => setForm({ ...form, tagline: e.target.value })} />
        </div>
        <div>
          <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>GST Number (GSTIN)</label>
          <input className="form-input" value={form.gst_number} onChange={(e) => setForm({ ...form, gst_number: e.target.value })} placeholder="e.g., 23ANGPK5446D2Z8" />
        </div>
        <div>
          <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Phone Number (on Print)</label>
          <input className="form-input" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
        </div>
        <div>
          <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Email</label>
          <input type="email" className="form-input" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
          <div>
            <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Default GST %</label>
            <input type="number" step="0.01" className="form-input" value={form.gst_rate} onChange={(e) => setForm({ ...form, gst_rate: e.target.value })} />
          </div>
          <div style={{ display: 'flex', alignItems: 'flex-end', paddingBottom: '8px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.84rem', fontWeight: 600 }}>
              <input type="checkbox" checked={form.enable_gst} onChange={(e) => setForm({ ...form, enable_gst: e.target.checked })} />
              <span>Enable GST</span>
            </label>
          </div>
        </div>
      </div>

      <div>
        <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Store Address (Printed on Bills)</label>
        <textarea rows={2} className="form-input" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '14px' }}>
        <div>
          <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>City</label>
          <input className="form-input" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
        </div>
        <div>
          <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>State</label>
          <input className="form-input" value={form.state} onChange={(e) => setForm({ ...form, state: e.target.value })} />
        </div>
        <div>
          <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Pincode</label>
          <input className="form-input" value={form.pincode} onChange={(e) => setForm({ ...form, pincode: e.target.value })} />
        </div>
      </div>

      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
          <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>Thermal Receipt Terms &amp; Conditions (Supports **bold**)</label>
          <select className="form-select" style={{ width: '140px' }} value={form.receipt_terms_font_size} onChange={(e) => setForm({ ...form, receipt_terms_font_size: e.target.value })}>
            <option value="0.54rem">Small Print</option>
            <option value="0.58rem">Standard Print</option>
            <option value="0.64rem">Large Print</option>
          </select>
        </div>
        <textarea rows={6} className="form-input" value={form.receipt_terms_text} onChange={(e) => setForm({ ...form, receipt_terms_text: e.target.value })} />
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button type="submit" className="btn btn-primary" disabled={saving} style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
          <Save size={16} />
          <span>{saving ? 'Saving...' : 'Save Fragman Settings'}</span>
        </button>
      </div>
    </form>
  );
}
