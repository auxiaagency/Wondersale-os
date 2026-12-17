/**
 * Fragman Receipt PDF Generator (isolated from Wondersale).
 */
export async function generateFragmanReceiptPdfDoc(invoiceNumber = 'bill', targetElement = null) {
  const element = targetElement || document.getElementById('printable-pos-receipt') || document.getElementById('fragman-printable-receipt');
  if (!element) return null;

  const [{ default: html2canvas }, { default: jsPDF }] = await Promise.all([
    import('html2canvas'),
    import('jspdf'),
  ]);

  const container = document.createElement('div');
  container.style.position = 'fixed';
  container.style.left = '-9999px';
  container.style.top = '0';
  container.style.width = '380px';
  container.style.background = '#ffffff';
  container.style.zIndex = '-9999';

  const clonedElement = element.cloneNode(true);
  clonedElement.id = 'fragman-printable-receipt-pdf-clone';
  clonedElement.style.width = '100%';
  clonedElement.style.maxWidth = '360px';
  clonedElement.style.height = 'auto';
  clonedElement.style.maxHeight = 'none';
  clonedElement.style.overflow = 'visible';
  clonedElement.style.backgroundColor = '#ffffff';
  clonedElement.style.color = '#000000';

  container.appendChild(clonedElement);
  document.body.appendChild(container);

  try {
    if (document.fonts && document.fonts.ready) {
      await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 600))]);
    }
    const canvas = await html2canvas(clonedElement, {
      scale: 3,
      useCORS: true,
      backgroundColor: '#ffffff',
      logging: false,
      width: clonedElement.offsetWidth || 360,
      height: clonedElement.scrollHeight || clonedElement.offsetHeight,
    });

    const imgData = canvas.toDataURL('image/png');
    const targetWidthMm = 78;
    const targetHeightMm = targetWidthMm * (canvas.height / canvas.width);

    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: [targetWidthMm, targetHeightMm],
      compress: true,
    });
    pdf.addImage(imgData, 'PNG', 0, 0, targetWidthMm, targetHeightMm, undefined, 'FAST');
    return pdf;
  } finally {
    if (container.parentNode) container.parentNode.removeChild(container);
  }
}

export async function generateFragmanReceiptPdfBlob(invoiceNumber = 'bill', targetElement = null) {
  try {
    const pdf = await generateFragmanReceiptPdfDoc(invoiceNumber, targetElement);
    return pdf ? pdf.output('blob') : null;
  } catch {
    return null;
  }
}

export async function saveFragmanReceiptAsPdf(invoiceNumber = 'bill', targetElement = null) {
  const pdf = await generateFragmanReceiptPdfDoc(invoiceNumber, targetElement);
  if (!pdf) return;
  const safeInv = String(invoiceNumber).replace(/[^\w\-]/g, '_');
  pdf.save(`Fragman_Invoice_${safeInv}.pdf`);
}
