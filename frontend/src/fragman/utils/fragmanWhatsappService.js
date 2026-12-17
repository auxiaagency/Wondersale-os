import { sendFragmanSaleWhatsApp } from '../api/fragmanApi';

export async function sendFragmanWhatsAppReceipt(order, pdfBlob = null, onFeedback = null) {
  if (!order?.id) return false;
  try {
    const res = await sendFragmanSaleWhatsApp(order.id, pdfBlob);
    onFeedback?.({ success: true, message: res?.message || `Fragman bill #${order.invoice_number} sent to WhatsApp!` });
    return true;
  } catch (err) {
    onFeedback?.({ success: false, message: err?.message || 'Failed to send Fragman bill via WhatsApp.' });
    return false;
  }
}
