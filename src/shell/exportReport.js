'use strict';

function escXml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Export tabular data to RFC-4180 CSV (with UTF-8 BOM so Excel opens Urdu/PKR cleanly).
 */
export function exportToCsv(filename, headers, rows) {
  const escapeCsv = (val) => {
    const str = String(val ?? '');
    if (/[",\n\r]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
    return str;
  };
  const lines = [headers.map(escapeCsv).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsv).join(','));
  }
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(blob, filename.endsWith('.csv') ? filename : `${filename}.csv`);
}

// --- Minimal zero-dependency OOXML (.xlsx) generator (store-mode ZIP + CRC32) ---
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const enc = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const data = typeof entry.data === 'string' ? enc.encode(entry.data) : entry.data;
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8
    lv.setUint16(8, 0, true); // store
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    localParts.push(local, data);
    centralParts.push(central);
    offset += local.length + data.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, eocd], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

function colLetter(idx) {
  let s = '';
  let n = idx + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/**
 * Export tabular data to a genuine Excel-compatible .xlsx workbook (one sheet).
 */
export function exportToXlsx(filename, sheetName, headers, rows) {
  exportToXlsxWorkbook(filename, [{ name: sheetName, headers, rows }]);
}

/**
 * Multi-sheet .xlsx workbook. sheets = [{ name, headers, rows }].
 * Used by Cash & Sales ("Save to Excel": Summary, Categories, Items, Petty Cash, Daily Cash).
 */
export function exportToXlsxWorkbook(filename, sheets) {
  const used = new Set();
  const list = sheets.map((sh, i) => {
    let name = String(sh.name || `Sheet${i + 1}`).replace(/[\\/*?:[\]]/g, '').slice(0, 31) || `Sheet${i + 1}`;
    while (used.has(name.toLowerCase())) name = `${name.slice(0, 28)}_${i + 1}`;
    used.add(name.toLowerCase());
    return { ...sh, name };
  });

  const sheetXmlFor = (headers, rows) => {
    const allRows = [headers, ...rows];
    const colWidths = headers.map((h, ci) => {
      const maxLen = allRows.reduce((m, r) => Math.max(m, String(r[ci] ?? '').length), String(h).length);
      return Math.min(Math.max(maxLen + 4, 12), 45);
    });
    const colsXml = `<cols>${colWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`;
    const sheetRowsXml = allRows
      .map((row, rIdx) => {
        const rNum = rIdx + 1;
        const styleAttr = rIdx === 0 ? ' s="1"' : '';
        const cells = row
          .map((val, cIdx) => {
            const ref = `${colLetter(cIdx)}${rNum}`;
            if (typeof val === 'number' && Number.isFinite(val)) return `<c r="${ref}"${styleAttr}><v>${val}</v></c>`;
            return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t>${escXml(val)}</t></is></c>`;
          })
          .join('');
        return `<row r="${rNum}">${cells}</row>`;
      })
      .join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${colsXml}
  <sheetData>${sheetRowsXml}</sheetData>
</worksheet>`;
  };

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF3F4F6"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${list.map((sh, i) => `<sheet name="${escXml(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>
</workbook>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${list.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('\n  ')}
  <Relationship Id="rId${list.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  ${list.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n  ')}
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const blob = buildZip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
    { name: 'xl/styles.xml', data: stylesXml },
    ...list.map((sh, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXmlFor(sh.headers, sh.rows) })),
  ]);
  triggerDownload(blob, filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`);
}

/**
 * Print / Save-as-PDF report using a hidden iframe so it never navigates away from the POS.
 */
export function exportToPdf(title, subtitle, headers, rows, summaryPairs = []) {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  const summaryHtml = summaryPairs.length
    ? `<div class="summary">${summaryPairs
        .map(([k, v]) => `<div class="sum-card"><div class="sum-k">${escHtml(k)}</div><div class="sum-v">${escHtml(v)}</div></div>`)
        .join('')}</div>`
    : '';

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${escHtml(title)}</title>
<style>
  @page { size: A4 landscape; margin: 14mm; }
  body { font-family: system-ui, -apple-system, sans-serif; color: #111827; font-size: 11px; margin: 0; }
  h1 { font-size: 18px; margin: 0 0 4px 0; }
  .sub { color: #6b7280; font-size: 12px; margin-bottom: 14px; }
  .summary { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 14px; }
  .sum-card { border: 1px solid #e5e7eb; border-radius: 8px; padding: 8px 12px; min-width: 130px; }
  .sum-k { font-size: 10px; color: #6b7280; text-transform: uppercase; }
  .sum-v { font-size: 14px; font-weight: 700; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #e5e7eb; padding: 6px 8px; text-align: left; }
  th { background: #f3f4f6; font-weight: 700; }
  tr:nth-child(even) td { background: #fafafa; }
</style>
</head>
<body>
  <h1>${escHtml(title)}</h1>
  <div class="sub">${escHtml(subtitle || `Generated ${new Date().toLocaleString()}`)}</div>
  ${summaryHtml}
  <table>
    <thead><tr>${headers.map((h) => `<th>${escHtml(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${escHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>
  </table>
</body>
</html>`;

  const doc = iframe.contentWindow.document;
  doc.open();
  doc.write(html);
  doc.close();
  setTimeout(() => {
    iframe.contentWindow.focus();
    iframe.contentWindow.print();
    setTimeout(() => iframe.remove(), 1500);
  }, 200);
}

/**
 * Clean responsive SVG bar chart for real database metrics.
 */
export function renderBarChartSvg(items, { labelKey = 'label', valueKey = 'value', color = '#E95420', formatValue = (v) => String(v), emptyText = 'No data in range.' } = {}) {
  if (!items || items.length === 0) {
    return `<p class="py-8 text-center text-sm text-ink-muted">${escHtml(emptyText)}</p>`;
  }
  const maxVal = Math.max(...items.map((d) => Math.max(0, Number(d[valueKey]) || 0)), 1);
  const w = 680;
  const h = 210;
  const padL = 68;
  const padR = 14;
  const padT = 26;
  const padB = 34;
  const chartW = w - padL - padR;
  const chartH = h - padT - padB;
  const step = chartW / items.length;
  const barW = Math.min(38, Math.max(10, step * 0.6));

  const shortVal = (v) => {
    const n = Number(v || 0);
    if (n >= 1000000) return `${(n / 1000000).toFixed(1).replace(/\.0$/, '')}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    return String(Math.round(n));
  };

  const yTicks = [1, 0.5, 0].map((ratio) => {
    const tv = Math.round(maxVal * ratio);
    const ty = padT + chartH * (1 - ratio);
    return `
      <line x1="${padL}" y1="${ty.toFixed(1)}" x2="${w - padR}" y2="${ty.toFixed(1)}" stroke="currentColor" stroke-opacity="${ratio === 0 ? '0.2' : '0.1'}" ${ratio > 0 ? 'stroke-dasharray="3 3"' : ''} />
      <text x="${padL - 8}" y="${(ty + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="currentColor" opacity="0.6">${escHtml(formatValue ? formatValue(tv) : shortVal(tv))}</text>`;
  }).join('');

  const bars = items
    .map((d, i) => {
      const val = Math.max(0, Number(d[valueKey]) || 0);
      const bh = (val / maxVal) * chartH;
      const x = padL + i * step + (step - barW) / 2;
      const y = padT + chartH - bh;
      const label = String(d[labelKey] ?? '').slice(0, 10);
      return `
        <g>
          <title>${escHtml(d[labelKey])}: ${escHtml(formatValue(val))}</title>
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(bh, 2).toFixed(1)}" rx="4" fill="${color}" opacity="0.88" />
          ${val > 0 ? `<text x="${(x + barW / 2).toFixed(1)}" y="${Math.max(12, y - 5).toFixed(1)}" text-anchor="middle" font-size="9" font-weight="600" fill="currentColor" opacity="0.78">${escHtml(shortVal(val))}</text>` : ''}
          <text x="${(x + barW / 2).toFixed(1)}" y="${(h - 10).toFixed(1)}" text-anchor="middle" font-size="10" fill="currentColor" opacity="0.65">${escHtml(label)}</text>
        </g>`;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${w} ${h}" class="h-52 w-full text-ink">
      ${yTicks}
      ${bars}
    </svg>`;
}
