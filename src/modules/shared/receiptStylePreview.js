'use strict';

export const RECEIPT_DESIGNS = [
  { key: 'classic', label: 'Classic', hint: 'Traditional thermal monospace with dashed lines' },
  { key: 'modern', label: 'Modern', hint: 'Clean sans-serif look with solid dividers & shaded total' },
  { key: 'compact', label: 'Compact', hint: 'Tighter spacing to save thermal paper' },
];

export const DEFAULT_RECEIPT_STYLE = {
  receipt_design: 'classic',
  receipt_header_size: 16,
  receipt_body_size: 12,
  receipt_total_size: 15,
  receipt_line_spacing: 1.45,
};

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c]);
}

function money(n) {
  const num = Number(n) || 0;
  const hasFraction = Math.round(num * 100) % 100 !== 0;
  return `Rs. ${num.toLocaleString('en-PK', {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

function clamp(val, min, max, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

/**
 * Builds a live sample receipt HTML matching electron/print/receiptTemplate.js
 * so the Printer Settings preview reflects every design & font slider immediately.
 */
export function buildSampleReceiptHtml(settings = {}) {
  const design = RECEIPT_DESIGNS.some((d) => d.key === settings.receipt_design) ? settings.receipt_design : 'classic';
  const lang = ['urdu', 'english', 'both'].includes(settings.receipt_language) ? settings.receipt_language : 'urdu';
  const headerSize = clamp(settings.receipt_header_size, 12, 24, DEFAULT_RECEIPT_STYLE.receipt_header_size);
  const bodySize = clamp(settings.receipt_body_size, 9, 16, DEFAULT_RECEIPT_STYLE.receipt_body_size);
  const totalSize = clamp(settings.receipt_total_size, 12, 22, DEFAULT_RECEIPT_STYLE.receipt_total_size);
  const lineSpacing = clamp(settings.receipt_line_spacing, 1.1, 1.8, DEFAULT_RECEIPT_STYLE.receipt_line_spacing);

  const isModern = design === 'modern';
  const isCompact = design === 'compact';
  const fontStack = isModern
    ? "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif"
    : "'Courier New', Courier, monospace";
  const hrStyle = isModern ? '1px solid #222' : '1px dashed #000';
  const rowGap = isCompact ? '1px' : '2px';
  const blockGap = isCompact ? '5px' : '9px';

  const restaurantName = settings.restaurant_name || 'Your Restaurant';
  const headerLines = String(settings.receipt_header || 'Main Boulevard, Lahore\n0300-1234567')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const footer = settings.receipt_footer || 'Thank you for visiting!';

  const sampleItems = [
    { category: 'Karahi & BBQ', qty: 2, en: 'Chicken Karahi (Full)', ur: 'چکن کڑاہی', price: 3200 },
    { category: 'Naan & Roti', qty: 4, en: 'Garlic Naan', ur: 'گارلک نان', price: 320 },
    { category: 'Beverages', qty: 1, en: 'Mint Margarita', ur: 'منٹ مارگریٹا', price: 280 },
  ];

  const groupByCat = String(settings.receipt_group_by_category || '0') === '1';

  const renderSampleRow = (it) => {
    const nameHtml =
      lang === 'english'
        ? `<div class="en">${esc(it.en)}</div>`
        : lang === 'urdu'
          ? `<div class="ur">${esc(it.ur)}</div>`
          : `<div class="en">${esc(it.en)}</div><div class="ur">${esc(it.ur)}</div>`;
    return `
      <tr class="item">
        <td class="qty">${it.qty}x</td>
        <td class="name">${nameHtml}</td>
        <td class="amt">${money(it.price)}</td>
      </tr>`;
  };

  let rowsHtml = '';
  if (groupByCat) {
    const groups = new Map();
    for (const it of sampleItems) {
      if (!groups.has(it.category)) groups.set(it.category, []);
      groups.get(it.category).push(it);
    }
    for (const [cat, items] of groups.entries()) {
      rowsHtml += `<tr><td colspan="3"><div class="cat-heading">${esc(cat)}</div></td></tr>`;
      rowsHtml += items.map(renderSampleRow).join('');
    }
  } else {
    rowsHtml = sampleItems.map(renderSampleRow).join('');
  }

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  body {
    font-family: ${fontStack};
    font-size: ${bodySize}px;
    font-weight: ${isModern ? '600' : '700'};
    line-height: ${lineSpacing};
    color: #000;
    background: #fff;
    width: 100%;
    max-width: 72mm;
    margin: 0 auto;
    padding: 8px 6px;
  }
  .center { text-align: center; }
  .bold { font-weight: 700; }
  .name-title { font-size: ${headerSize}px; letter-spacing: 0.5px; }
  .hr { border-top: ${hrStyle}; margin: ${blockGap} 0; }
  .hr-solid { border-top: 1.5px solid #000; margin: ${blockGap} 0; }
  .section { margin: ${isCompact ? '4px' : '8px'} 0; }
  .meta-row { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
  .order-type-badge {
    display: inline-block;
    border: 1px solid #000;
    border-radius: ${isModern ? '999px' : '3px'};
    padding: 1px 8px;
    font-size: ${Math.max(9, bodySize - 2)}px;
    margin-top: 3px;
    ${isModern ? 'background: #000; color: #fff;' : ''}
  }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  td { padding: ${rowGap} 0; vertical-align: top; }
  td.qty { width: 26px; white-space: nowrap; }
  td.name { overflow-wrap: anywhere; }
  td.amt { width: 72px; text-align: right; white-space: nowrap; }
  .ur {
    direction: rtl;
    text-align: left;
    font-family: 'Jameel Noori Nastaleeq', 'Noto Nastaliq Urdu', Tahoma, sans-serif;
    font-size: ${lang === 'both' ? bodySize + 1 : bodySize + 2}px;
    line-height: ${Math.max(1.4, lineSpacing)};
  }
  ${lang === 'both' ? 'tr.item + tr.item td { border-top: 1px dotted #000; padding-top: 3px; }' : ''}
  .totals td { padding-top: 3px; }
  .cat-heading {
    font-size: ${Math.max(9, bodySize - 1)}px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.6px;
    border-bottom: 1px solid #000;
    padding-top: 6px;
    padding-bottom: 1px;
    margin-bottom: 2px;
  }
  .totals td.value { text-align: right; }
  .grand { font-size: ${totalSize}px; border-top: ${isModern ? '2px solid #000' : '1px solid #000'}; padding-top: 5px !important; ${isModern ? 'background: #f3f3f3; padding-bottom: 4px;' : ''} }
  .footer { margin-top: ${isCompact ? '6px' : '10px'}; }
</style>
</head>
<body>
  <div class="center bold name-title">${esc(restaurantName)}</div>
  ${headerLines.map((l) => `<div class="center">${esc(l)}</div>`).join('')}
  <div class="hr-solid"></div>
  <div class="section">
    <div class="meta-row"><span class="bold">Order #1042</span><span>Sample Preview</span></div>
    <div class="center order-type-badge">DINE-IN</div>
  </div>
  <div class="hr"></div>
  <table>${rowsHtml}</table>
  <div class="hr"></div>
  <table class="totals">
    <tr><td>Subtotal</td><td class="value">${money(3800)}</td></tr>
    <tr><td>Tax (0%)</td><td class="value">${money(0)}</td></tr>
    <tr class="bold grand"><td>TOTAL</td><td class="value">${money(3800)}</td></tr>
  </table>
  <div class="hr"></div>
  <div class="center footer">${esc(footer)}</div>
</body>
</html>`;
}
