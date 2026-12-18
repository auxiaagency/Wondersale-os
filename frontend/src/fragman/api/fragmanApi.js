/**
 * Isolated API client for Fragman module.
 * Uses VITE_FRAGMAN_API_BASE when hosted standalone; defaults to '/api/fragman'.
 */
const FRAGMAN_API_BASE = import.meta.env.VITE_FRAGMAN_API_BASE || '/api/fragman';

function getCookie(name) {
  if (typeof document === 'undefined') return null;
  let cookieValue = null;
  if (document.cookie && document.cookie !== '') {
    const cookies = document.cookie.split(';');
    for (let i = 0; i < cookies.length; i++) {
      const cookie = cookies[i].trim();
      if (cookie.substring(0, name.length + 1) === (name + '=')) {
        cookieValue = decodeURIComponent(cookie.substring(name.length + 1));
        break;
      }
    }
  }
  return cookieValue;
}

function getAuthHeaders(extraHeaders = {}) {
  const staffId = localStorage.getItem('wondersale_staff_id');
  const sessionToken = localStorage.getItem('wondersale_session_token');
  const headers = { ...extraHeaders };
  if (staffId) headers['X-Staff-Id'] = staffId;
  if (sessionToken) headers['X-Session-Token'] = sessionToken;
  const csrfToken = getCookie('csrftoken');
  if (csrfToken) headers['X-CSRFToken'] = csrfToken;
  return headers;
}

async function parseError(res, defaultMsg = 'Request failed') {
  try {
    const data = await res.json();
    if (data.detail) return data.detail;
    if (data.error) return data.error;
    if (data.message) return data.message;
    if (typeof data === 'object' && !Array.isArray(data)) {
      const keys = Object.keys(data);
      if (keys.length > 0) {
        const firstVal = data[keys[0]];
        if (Array.isArray(firstVal) && firstVal.length > 0) return `${keys[0]}: ${firstVal[0]}`;
        if (typeof firstVal === 'string') return `${keys[0]}: ${firstVal}`;
      }
    }
    return defaultMsg;
  } catch {
    return defaultMsg;
  }
}

async function apiRequest(path, options = {}) {
  const { headers: extraHeaders, ...rest } = options;
  const res = await fetch(`${FRAGMAN_API_BASE}${path}`, {
    ...rest,
    headers: getAuthHeaders(extraHeaders),
  });
  if (!res.ok) {
    const msg = await parseError(res, `HTTP ${res.status}`);
    throw new Error(msg);
  }
  if (res.status === 204) return null;
  return res.json();
}

function jsonRequest(path, method, body) {
  return apiRequest(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// Store Config & Print Settings
export const fetchFragmanStoreConfig = () => apiRequest('/store-config/');
export const updateFragmanStoreConfig = (data) => jsonRequest('/store-config/', 'PATCH', data);

// Overview
export const fetchFragmanOverview = () => apiRequest('/overview/');

// Raw Materials (Oils, Alcohol, Additives, Packaging)
export const fetchFragmanRawMaterials = (params = {}) => {
  const qs = new URLSearchParams(params).toString();
  return apiRequest(`/raw-materials/${qs ? `?${qs}` : ''}`);
};
export const createFragmanRawMaterial = (data) => jsonRequest('/raw-materials/', 'POST', data);
export const updateFragmanRawMaterial = (id, data) => jsonRequest(`/raw-materials/${id}/`, 'PATCH', data);
export const deleteFragmanRawMaterial = (id) => apiRequest(`/raw-materials/${id}/`, { method: 'DELETE' });
export const restockFragmanRawMaterial = (id, data) => jsonRequest(`/raw-materials/${id}/restock/`, 'POST', data);
export const adjustFragmanRawMaterial = (id, data) => jsonRequest(`/raw-materials/${id}/adjust/`, 'POST', data);
export const fetchFragmanRawMaterialMovements = (rmId = '') =>
  apiRequest(`/raw-material-movements/${rmId ? `?raw_material=${rmId}` : ''}`);

// Perfume Presets & Batch Production
export const fetchFragmanPresets = (search = '') =>
  apiRequest(`/presets/${search ? `?search=${encodeURIComponent(search)}` : ''}`);
export const createFragmanPreset = (data) => jsonRequest('/presets/', 'POST', data);
export const updateFragmanPreset = (id, data) => jsonRequest(`/presets/${id}/`, 'PATCH', data);
export const deleteFragmanPreset = (id) => apiRequest(`/presets/${id}/`, { method: 'DELETE' });
export const produceFragmanBatch = (presetId, data) => jsonRequest(`/presets/${presetId}/produce/`, 'POST', data);
export const fetchFragmanPresetBatches = (presetId) => apiRequest(`/presets/${presetId}/batches/`);
export const fetchFragmanPresetByUid = (uid) =>
  apiRequest(`/presets/by-uid/?uid=${encodeURIComponent(uid)}`);

export const fetchFragmanBatches = (params = {}) => {
  const qs = new URLSearchParams(params).toString();
  return apiRequest(`/batches/${qs ? `?${qs}` : ''}`);
};
export const reverseFragmanBatch = (batchId, reason = '') =>
  jsonRequest(`/batches/${batchId}/reverse/`, 'POST', { reason });
export const deleteFragmanBatch = (batchId) =>
  apiRequest(`/batches/${batchId}/`, { method: 'DELETE' });
export const toggleFragmanBatchLocation = (batchId, location = null) =>
  jsonRequest(`/batches/${batchId}/toggle-location/`, 'POST', location ? { location } : {});

// Finished Perfume Bottle Products
export const fetchFragmanProducts = (params = {}) => {
  const qs = new URLSearchParams(params).toString();
  return apiRequest(`/products/${qs ? `?${qs}` : ''}`);
};
export const createFragmanProduct = (data) => jsonRequest('/products/', 'POST', data);
export const updateFragmanProduct = (id, data) => jsonRequest(`/products/${id}/`, 'PATCH', data);
export const deleteFragmanProduct = (id) => apiRequest(`/products/${id}/`, { method: 'DELETE' });
export const fetchFragmanProductBatches = (productId) => apiRequest(`/products/${productId}/batches/`);
export const fetchFragmanProductByUid = (uid) =>
  apiRequest(`/products/by-uid/?uid=${encodeURIComponent(uid)}`);
export const getFragmanBarcodeUrl = (productId) => `${FRAGMAN_API_BASE}/products/${productId}/barcode/`;

// Customers & VIP
export const lookupFragmanCustomer = (q) => apiRequest(`/customers/lookup/?q=${encodeURIComponent(q)}`);
export const lookupFragmanCustomerByCard = (uid) =>
  apiRequest(`/customers/by-card/?uid=${encodeURIComponent(uid)}`);
export const rechargeFragmanVipCard = (customerId, amount, paymentMethod = 'cash') =>
  jsonRequest(`/customers/${customerId}/recharge-vip/`, 'POST', { amount, payment_method: paymentMethod });
export const fetchFragmanCustomers = (params = {}) => {
  const query = typeof params === 'string'
    ? (params ? `?search=${encodeURIComponent(params)}` : '')
    : (new URLSearchParams(params).toString() ? `?${new URLSearchParams(params).toString()}` : '');
  return apiRequest(`/customers/${query}`);
};
export const fetchFragmanCustomerHistory = (customerId, params = {}) => {
  const qs = new URLSearchParams(params).toString();
  return apiRequest(`/customers/${customerId}/history/${qs ? `?${qs}` : ''}`);
};
export const createFragmanCustomer = (data) => jsonRequest('/customers/', 'POST', data);
export const updateFragmanCustomer = (id, data) => jsonRequest(`/customers/${id}/`, 'PATCH', data);
export const deleteFragmanCustomer = (id) => apiRequest(`/customers/${id}/`, { method: 'DELETE' });

// POS & Sales
export const fetchFragmanSales = (params = {}) => {
  const qs = new URLSearchParams(params).toString();
  return apiRequest(`/sales/${qs ? `?${qs}` : ''}`);
};
export const checkoutFragmanSale = (data) => jsonRequest('/sales/checkout/', 'POST', data);
export const processFragmanReturn = (data) => jsonRequest('/sales/process-return/', 'POST', data);
export const recordFragmanDuePayment = (orderId, data) => jsonRequest(`/sales/${orderId}/record-payment/`, 'POST', data);
export const editFragmanSaleOrder = (orderId, data) => jsonRequest(`/sales/${orderId}/edit-bill/`, 'POST', data);
export const deleteFragmanSaleOrder = (orderId) => apiRequest(`/sales/${orderId}/`, { method: 'DELETE' });
export const fetchFragmanEditLogs = () => apiRequest('/sales/edit-logs/');
export const sendFragmanSaleWhatsApp = (orderId, pdfBlob = null) => {
  const form = new FormData();
  if (pdfBlob) form.append('pdf', pdfBlob, `Fragman_Bill_${orderId}.pdf`);
  return apiRequest(`/sales/${orderId}/send-whatsapp/`, { method: 'POST', body: form });
};
export const fetchFragmanSalesSummary = () => apiRequest('/sales/ledger-summary/');

// Counter Payouts & Register Shifts
export const fetchFragmanCounterPayouts = (params = {}) => {
  const qs = new URLSearchParams(params).toString();
  return apiRequest(`/counter-payouts/${qs ? `?${qs}` : ''}`);
};
export const createFragmanCounterPayout = (data) => jsonRequest('/counter-payouts/', 'POST', data);
export const deleteFragmanCounterPayout = (id) => apiRequest(`/counter-payouts/${id}/`, { method: 'DELETE' });

export const fetchFragmanCurrentShift = () => apiRequest('/register-shifts/current/');
export const openFragmanShift = (data) => jsonRequest('/register-shifts/open/', 'POST', data);
export const closeFragmanShift = (data) => jsonRequest('/register-shifts/close/', 'POST', data);
export const fetchFragmanShiftHistory = () => apiRequest('/register-shifts/');

// Accounts & Finance
export const fetchFragmanFinancialAnalysis = (params = {}) => {
  const qs = new URLSearchParams(params).toString();
  return apiRequest(`/financial-analysis/${qs ? `?${qs}` : ''}`);
};
export const fetchFragmanProductAnalytics = (params = {}) => {
  const qs = new URLSearchParams(params).toString();
  return apiRequest(`/product-analytics/${qs ? `?${qs}` : ''}`);
};
export const fetchFragmanOperatingExpenses = (params = {}) => {
  const qs = new URLSearchParams(params).toString();
  return apiRequest(`/operating-expenses/${qs ? `?${qs}` : ''}`);
};
export const createFragmanOperatingExpense = (data) => jsonRequest('/operating-expenses/', 'POST', data);
export const updateFragmanOperatingExpense = (id, data) => jsonRequest(`/operating-expenses/${id}/`, 'PATCH', data);
export const deleteFragmanOperatingExpense = (id) => apiRequest(`/operating-expenses/${id}/`, { method: 'DELETE' });

export const fetchFragmanOwnerExpenses = () => apiRequest('/owner-expenses/');
export const createFragmanOwnerExpense = (formData) =>
  apiRequest('/owner-expenses/', { method: 'POST', body: formData });
export const markFragmanOwnerExpensePaid = (id) => jsonRequest(`/owner-expenses/${id}/mark-paid/`, 'POST', {});
export const deleteFragmanOwnerExpense = (id) => apiRequest(`/owner-expenses/${id}/`, { method: 'DELETE' });

// Unified Audit Logs (Admin/Owner Only)
export const fetchFragmanAuditLogs = (params = {}) => {
  const qs = new URLSearchParams(params).toString();
  return apiRequest(`/audit-logs/${qs ? `?${qs}` : ''}`);
};
