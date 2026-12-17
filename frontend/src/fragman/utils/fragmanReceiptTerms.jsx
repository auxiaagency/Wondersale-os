import React from 'react';

export const DEFAULT_FRAGMAN_TERMS = `1. **Check before you leave.** Please verify fragrance name, bottle size, quantity, and seal condition at the counter.
2. **No return on opened or sprayed bottles.** Due to hygiene and fragrance integrity, opened, unsealed, or used perfumes cannot be returned or exchanged.
3. **Exchange window.** Unopened, sealed bottles in original packaging may be exchanged within 2 days with this original bill.
4. **Storage care.** Store perfumes in a cool, dry place away from direct sunlight and heat.
5. **Prices and taxes.** Prices include applicable GST unless stated otherwise.
6. **Bill is proof of purchase.** Please retain this bill for any support or exchange.`;

export const FRAGMAN_TERMS_KEY = 'fragman_receipt_terms_text';
export const FRAGMAN_TERMS_FONT_KEY = 'fragman_receipt_terms_font_size';

export function getFragmanTermsText(storeConfig = null) {
  if (storeConfig?.receipt_terms_text?.trim()) {
    return storeConfig.receipt_terms_text;
  }
  try {
    const saved = localStorage.getItem(FRAGMAN_TERMS_KEY);
    if (saved && saved.trim()) return saved;
  } catch {}
  return DEFAULT_FRAGMAN_TERMS;
}

export function getFragmanTermsFontSize(storeConfig = null) {
  if (storeConfig?.receipt_terms_font_size) return storeConfig.receipt_terms_font_size;
  try {
    const saved = localStorage.getItem(FRAGMAN_TERMS_FONT_KEY);
    if (saved) return saved;
  } catch {}
  return '0.58rem';
}

export function syncFragmanTermsCache(storeConfig) {
  if (!storeConfig) return;
  try {
    if (storeConfig.receipt_terms_text) localStorage.setItem(FRAGMAN_TERMS_KEY, storeConfig.receipt_terms_text);
    if (storeConfig.receipt_terms_font_size) localStorage.setItem(FRAGMAN_TERMS_FONT_KEY, storeConfig.receipt_terms_font_size);
  } catch {}
}

export function renderFragmanFormattedTerms(rawText) {
  if (!rawText) return null;
  return rawText.split('\n').map((line, lineIdx) => {
    if (!line.trim()) return <div key={lineIdx} style={{ height: '4px' }} />;
    const parts = line.split(/(\*\*[^*]+\*\*)/g);
    return (
      <div key={lineIdx} style={{ marginBottom: '2.5px', lineHeight: 1.35 }}>
        {parts.map((part, partIdx) => {
          if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
            return (
              <strong key={partIdx} style={{ fontWeight: 800, color: '#000000' }}>
                {part.slice(2, -2)}
              </strong>
            );
          }
          return <span key={partIdx}>{part}</span>;
        })}
      </div>
    );
  });
}
