'use strict';

/**
 * Renders a receipt as printable HTML sized for an 80mm thermal roll.
 * Pure string templating - no Electron APIs here - so this function
 * can be unit tested with plain Node and reused if we ever add a
 * "reprint preview" screen.
 */

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

/**
 * Settings > Printer > "Item names on receipt":
 *   'urdu'    - Urdu name only (English only for items that have no Urdu name)
 *   'english' - English name only
 *   'both'    - English name, with the Urdu name on the line under it
 * 'urdu' is the default because that is how receipts have always printed.
 * The English name is always stored with the order (item_name_snapshot), so
 * this is purely a print-time choice - old orders reprint in whatever
 * language is selected now.
 */
const RECEIPT_LANGUAGES = ['urdu', 'english', 'both'];
const RECEIPT_DESIGNS = ['classic', 'modern', 'compact'];
const DEFAULT_RECEIPT_STYLE = {
  receipt_design: 'classic',
  receipt_header_size: 16,
  receipt_body_size: 12,
  receipt_total_size: 15,
  receipt_line_spacing: 1.45,
};

function receiptDesign(settings) {
  const v = String(settings?.receipt_design || '').toLowerCase();
  return RECEIPT_DESIGNS.includes(v) ? v : 'classic';
}

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

function receiptLanguage(settings) {
  const v = String(settings?.receipt_language || '').toLowerCase();
  return RECEIPT_LANGUAGES.includes(v) ? v : 'urdu';
}

/** The name cell's inner HTML for one line item, per the language mode. */
function itemNameHtml(item, mode) {
  const en = escapeHtml(item.item_name_snapshot);
  const urName = item.item_name_urdu_snapshot && String(item.item_name_urdu_snapshot).trim();
  const ur = urName ? escapeHtml(urName) : '';
  if (mode === 'english' || !ur) return `<div class="en">${en}</div>`;
  if (mode === 'urdu') return `<div class="ur">${ur}</div>`;
  return `<div class="en">${en}</div><div class="ur">${ur}</div>`; // both
}

// A bill past this many line items switches to "compact" spacing
// (tighter row/divider margins) below - a genuinely large order
// (big dine-in tables, catering, bulk delivery) otherwise burns
// noticeably more thermal paper on whitespace than on content, and a
// longer roll per receipt is a real, recurring cost on high-volume
// days. Item names/quantities/prices themselves never shrink or get
// abbreviated - only the breathing room between rows tightens up.
const HEAVY_BILL_ITEM_THRESHOLD = 15;

/** Full value, always - never abbreviated to "1.2K". Whole-rupee
 *  amounts (the overwhelming majority here) print without decimals
 *  ("Rs. 12,500") so the number stays compact even when it's large;
 *  a genuine fractional amount still prints its cents in full so
 *  nothing is silently rounded away. */
function money(n) {
  const num = Number(n) || 0;
  const hasFraction = Math.round(num * 100) % 100 !== 0;
  const formatted = num.toLocaleString('en-PK', {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return `Rs. ${formatted}`;
}

function formatDateTime(iso) {
  const d = new Date(iso.replace(' ', 'T') + 'Z'); // SQLite datetime('now') is UTC, no offset suffix
  return d.toLocaleString('en-PK', {
    year: 'numeric', month: 'short', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  });
}

/**
 * FALLBACK ONLY - see measureReceiptHeightMm() in printReceipt.js,
 * which measures the receipt's actual rendered height in the hidden
 * print window and uses that instead. This heuristic (guessing the
 * printed height in millimetres from content - header lines, item
 * rows, whether there's a customer block) is kept only as a safety
 * net for the rare case that measurement itself fails, so a print job
 * never goes out with a completely unset page height.
 * Electron's webContents.print() needs a real page HEIGHT for custom
 * paper sizes - it has no equivalent of the CSS "@page { size: 80mm
 * auto }" used above, which is fine for on-screen/PDF rendering but is
 * NOT what actually gets sent to a physical printer via `deviceName`.
 * Without an explicit, matching pageSize, Chromium falls back to a
 * default (Letter/A4-ish) page for the *physical* print job while our
 * CSS still centers a much narrower 80mm-wide receipt inside it - so
 * most of the content lands to the right of the printable 80mm roll
 * width and never reaches the paper. Deliberately erring on the tall
 * side here (rather than exact) is the safe direction: a page a bit
 * too tall just leaves a little blank paper before the next cut, but
 * a page too short truncates real content off the receipt - which is
 * exactly the failure mode a hand-maintained guess is prone to the
 * moment the template above changes without this being updated to
 * match (see the BUG HISTORY note in printReceipt.js).
 */
function estimateReceiptHeightMm(order, settings) {
  const headerLines = String(settings.receipt_header || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const hasCustomerBlock = !!(order.customer_name || order.customer_phone || order.customer_address);
  const customerLineCount = [order.customer_name, order.customer_phone, order.customer_address].filter(Boolean).length;
  // Mirrors buildReceiptHtml()'s own compact-mode threshold below -
  // rows print a touch tighter on heavy bills, so the fallback guess
  // has to shrink its per-row/per-hr numbers to match, or it drifts
  // (tall) exactly on the bills where an accurate guess matters most.
  const isHeavyBill = order.items.length > HEAVY_BILL_ITEM_THRESHOLD;
  const hrMm = isHeavyBill ? 4.5 : 6;
  const perItemMm = isHeavyBill ? 5.5 : 6.5;

  let mm = 0;
  mm += 7; // restaurant name (bold, larger font)
  mm += headerLines.length * 5;
  mm += hrMm; // solid hr under the header
  mm += 5; // "Order #N   date/time" row
  mm += 7; // order-type badge row
  mm += hrMm; // hr
  if (hasCustomerBlock) {
    mm += 4 + customerLineCount * 5 + hrMm; // label + detail lines + trailing hr
  }
  // One row per item. Urdu rows print taller, and 'both' mode stacks an
  // English line over the Urdu one.
  const mode = receiptLanguage(settings);
  if (order.items.length === 0) mm += perItemMm;
  for (const item of order.items) {
    const hasUrdu = !!(item.item_name_urdu_snapshot && String(item.item_name_urdu_snapshot).trim());
    if (mode === 'english' || !hasUrdu) mm += perItemMm;
    else if (mode === 'urdu') mm += perItemMm + 1.5;
    else mm += perItemMm * 2 + 1;
  }
  mm += hrMm; // hr after items
  mm += 5 + 5 + 8; // subtotal + tax + grand total (larger font, top border, extra padding)
  const itemDiscSum = order.items.reduce((s, it) => s + (Number(it.discount_amount) || 0), 0);
  if (itemDiscSum > 0) mm += 5;
  if (order.discount_amount) mm += 5;
  if (order.delivery_charge) mm += 5; // optional delivery charge row
  mm += hrMm; // hr
  mm += 6; // footer line
  mm += 8; // @page top+bottom margin (4mm each)

  const withBuffer = mm * 1.2 + 20; // generous safety margin - see note above on erring tall
  return Math.min(Math.max(withBuffer, 120), 1500);
}

function buildReceiptHtml(order, settings) {
  const widthMm = settings.receipt_width_mm || '80';
  const restaurantName = settings.restaurant_name || 'Restaurant';
  const footer = settings.receipt_footer || 'Thank you for visiting!';
  const isHeavyBill = order.items.length > HEAVY_BILL_ITEM_THRESHOLD;
  const design = receiptDesign(settings);
  const headerSize = clampNum(settings.receipt_header_size, 12, 24, DEFAULT_RECEIPT_STYLE.receipt_header_size);
  const bodySize = clampNum(settings.receipt_body_size, 9, 16, DEFAULT_RECEIPT_STYLE.receipt_body_size);
  const totalSize = clampNum(settings.receipt_total_size, 12, 22, DEFAULT_RECEIPT_STYLE.receipt_total_size);
  const baseLineHeight = clampNum(settings.receipt_line_spacing, 1.1, 1.8, DEFAULT_RECEIPT_STYLE.receipt_line_spacing);
  const effectiveLineHeight = isHeavyBill ? Math.max(1.15, +(baseLineHeight - 0.15).toFixed(2)) : baseLineHeight;
  const isCompact = design === 'compact';
  const isModern = design === 'modern';
  const fontStack = isModern
    ? "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif"
    : "'Courier New', Courier, monospace";
  const hrStyle = isModern ? '1px solid #222' : '1px dashed #000';
  const rowGapPx = isCompact || isHeavyBill ? '1px' : '2px';
  const blockGapPx = isCompact || isHeavyBill ? '5px' : '9px';

  // Header supports multiple lines (e.g. address on one line, phone
  // on the next) - each non-empty line prints as its own centered row
  // instead of being crammed together.
  const headerLines = String(settings.receipt_header || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  // Item names follow Settings > Printer > "Item names on receipt"
  // (see receiptLanguage() above). A row whose FIRST line is Urdu gets
  // the `urdu-first` class so its qty/amount line up with that taller line.
  const langMode = receiptLanguage(settings);
  const groupByCat = String(settings.receipt_group_by_category || '0') === '1';

  const renderItemRow = (item) => {
    const hasUrdu = !!(item.item_name_urdu_snapshot && String(item.item_name_urdu_snapshot).trim());
    const urduFirst = langMode === 'urdu' && hasUrdu;
    const itemDisc = Number(item.discount_amount) || 0;
    const netPrice = Math.max(0, (Number(item.total_price) || 0) - itemDisc);
    return `
      <tr class="item${urduFirst ? ' urdu-first' : ''}">
        <td class="qty">${item.quantity}x</td>
        <td class="name">${itemNameHtml(item, langMode)}${itemDisc > 0 ? `<div style="font-size:10px;opacity:0.75;">Disc -${money(itemDisc)}</div>` : ''}</td>
        <td class="amt">${money(netPrice)}</td>
      </tr>`;
  };

  let lineRows = '';
  if (groupByCat) {
    const groups = new Map();
    for (const item of order.items) {
      const cat = (item.item_category || item.category || 'Other').trim() || 'Other';
      if (!groups.has(cat)) groups.set(cat, []);
      groups.get(cat).push(item);
    }
    for (const [cat, catItems] of groups.entries()) {
      lineRows += `<tr class="cat-row"><td colspan="3"><div class="cat-heading">${escapeHtml(cat)}</div></td></tr>`;
      lineRows += catItems.map(renderItemRow).join('');
    }
  } else {
    lineRows = order.items.map(renderItemRow).join('');
  }
  const totalItemDiscount = order.items.reduce((s, it) => s + (Number(it.discount_amount) || 0), 0);

  const customerBlock =
    order.customer_name || order.customer_phone || order.customer_address
      ? `
      <div class="section">
        <div class="label">${order.order_type === 'Delivery' ? 'DELIVER TO' : 'CUSTOMER'}</div>
        ${order.customer_name ? `<div class="bold">${escapeHtml(order.customer_name)}</div>` : ''}
        ${order.customer_phone ? `<div>${escapeHtml(order.customer_phone)}</div>` : ''}
        ${order.customer_address ? `<div>${escapeHtml(order.customer_address)}</div>` : ''}
      </div>
      <div class="hr"></div>`
      : '';

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  /* 4mm side margins (was 3mm) - most 80mm thermal print heads have a
     couple mm of dead zone right at the paper edge before ink/heat
     transfer is fully reliable, and a slightly wider gutter also
     keeps the price column (below) from ever looking flush against
     the cut edge. printReceipt.js's PAGE_VERTICAL_MARGIN_MM (top +
     bottom) and the body width formula below both have to match this
     number - they're not derived from it automatically. */
  @page { size: ${widthMm}mm auto; margin: 4mm; }
  * { box-sizing: border-box; }
  body {
    font-family: ${fontStack};
    font-size: ${bodySize}px;
    font-weight: ${isModern ? '600' : '700'};
    line-height: ${effectiveLineHeight};
    color: #000;
    width: ${Number(widthMm) - 8}mm;
    margin: 0 auto;
  }
  .center { text-align: center; }
  .bold { font-weight: 700; }
  .name-title { font-size: ${headerSize}px; letter-spacing: 0.5px; }
  .hr { border-top: ${hrStyle}; margin: ${blockGapPx} 0; }
  .hr-solid { border-top: 1.5px solid #000; margin: ${blockGapPx} 0; }
  .section { margin: ${isCompact || isHeavyBill ? '4px' : '8px'} 0; }
  .section > div { margin: 2px 0; }
  .label { font-size: ${Math.max(9, bodySize - 2)}px; letter-spacing: 0.5px; color: #444; margin-bottom: 3px; }
  .meta-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
  .meta-row > span:last-child { text-align: right; white-space: nowrap; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: ${rowGapPx} 0; vertical-align: top; }
  /* The items table has fixed column widths (qty | name | amount), so a
     long name can only wrap inside its own column - it can never push
     the amount column around, and every row lines up with the next. */
  table.items { table-layout: fixed; }
  td.qty { width: 26px; white-space: nowrap; }
  /* A line item is never split across a page break. */
  tr.item { break-inside: avoid; page-break-inside: avoid; }
  /* A menu item typed without spaces ("CHICKENBIRYANISPECIAL", a long
     Urdu compound) sets a min-content width the table cannot shrink
     below. Without this, that single word widens the whole table past
     the body width and the amount column prints off the right edge of
     the roll - worse on 58mm than 80mm, but reachable on both. Forcing
     the name to break mid-word keeps every column inside the paper at
     ANY roll width; the name simply wraps onto a second line instead. */
  td.name { overflow-wrap: anywhere; word-break: break-word; }
  /* The 3mm right-padding is the "push the numbers back a bit" gutter
     - separate from the @page margin above, so the amount column
     never sits flush against the receipt's own right edge even
     though it's still fully right-aligned within it. */
  td.amt { width: 76px; text-align: right; white-space: nowrap; padding-right: 3mm; }
  .name .en { line-height: 1.35; }
  /* Urdu item names print right-to-left in the Nastaliq style if the
     printer's system has an Urdu font installed (e.g. "Jameel Noori
     Nastaleeq" or "Noto Nastaliq Urdu"), falling back to whatever
     generic sans-serif font can still render the Arabic script. */
  /* Nastaliq has tall ascenders/deep descenders - a looser line-height
     keeps the dots and tails from colliding with the line above/below.
     Urdu stays flush-left like the English line so both start at the
     same edge. */
  .name .ur {
    direction: rtl;
    text-align: left;
    unicode-bidi: plaintext;
    font-family: 'Jameel Noori Nastaleeq', 'Noto Nastaliq Urdu', 'Noto Naskh Arabic', Tahoma, sans-serif;
    font-size: ${langMode === 'both' ? '13px' : '14px'};
    line-height: ${isHeavyBill ? '1.55' : '1.8'};
  }
  tr.urdu-first td.qty, tr.urdu-first td.amt { padding-top: ${isHeavyBill ? '3px' : '5px'}; }
  ${
    langMode === 'both'
      ? `/* Two lines per item: a hairline between items keeps a long order readable. */
  tr.item td { padding-top: ${isHeavyBill ? '3px' : '5px'}; padding-bottom: ${isHeavyBill ? '3px' : '5px'}; }
  tr.item + tr.item td { border-top: 1px dotted #000; }`
      : ''
  }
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
  .totals td.label-cell { text-align: left; }
  .totals td.value { text-align: right; padding-right: 3mm; }
  .grand { font-size: ${totalSize}px; border-top: ${isModern ? '2px solid #000' : '1px solid #000'}; padding-top: 5px !important; ${isModern ? 'background: #f3f3f3; padding-bottom: 4px;' : ''} }
  .footer { margin-top: ${isCompact ? '6px' : '10px'}; }
  .order-type-badge {
    display: inline-block;
    border: 1px solid #000;
    border-radius: ${isModern ? '999px' : '3px'};
    padding: 1px 8px;
    font-size: ${Math.max(9, bodySize - 2)}px;
    letter-spacing: 0.5px;
    margin-top: 3px;
    ${isModern ? 'background: #000; color: #fff;' : ''}
  }
</style>
</head>
<body>
  <div class="center bold name-title">${escapeHtml(restaurantName)}</div>
  ${headerLines.map((line) => `<div class="center">${escapeHtml(line)}</div>`).join('')}
  <div class="hr-solid"></div>

  <div class="section">
    <div class="meta-row"><span class="bold">Order #${order.id}</span><span>${formatDateTime(order.created_at)}</span></div>
    <div class="center order-type-badge">${escapeHtml(order.order_type).toUpperCase()}</div>
  </div>
  <div class="hr"></div>

  ${customerBlock}

  <table class="items">${lineRows}</table>
  <div class="hr"></div>

  <table class="totals">
    <tr><td class="label-cell">Subtotal</td><td class="value">${money(order.subtotal)}</td></tr>
    ${
      totalItemDiscount > 0
        ? `<tr><td class="label-cell">Item Discounts</td><td class="value">-${money(totalItemDiscount)}</td></tr>`
        : ''
    }
    ${
      order.discount_amount
        ? `<tr><td class="label-cell">Order Discount</td><td class="value">-${money(order.discount_amount)}</td></tr>`
        : ''
    }
    <tr><td class="label-cell">Tax (${order.tax_rate}%)</td><td class="value">${money(order.tax_amount)}</td></tr>
    ${
      order.delivery_charge
        ? `<tr><td class="label-cell">Delivery Charge</td><td class="value">${money(order.delivery_charge)}</td></tr>`
        : ''
    }
    <tr class="bold grand"><td class="label-cell">TOTAL</td><td class="value">${money(order.total)}</td></tr>
  </table>

  <div class="hr"></div>
  <div class="center footer">${escapeHtml(footer)}</div>
</body>
</html>`;
}

module.exports = {
  buildReceiptHtml,
  money,
  formatDateTime,
  estimateReceiptHeightMm,
  receiptLanguage,
  RECEIPT_LANGUAGES,
  RECEIPT_DESIGNS,
  DEFAULT_RECEIPT_STYLE,
};
