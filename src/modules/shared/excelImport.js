'use strict';

import { iconMarkup } from '../../shell/icons.js';
import { attachRippleAll } from '../../shell/ripple.js';
import { toaster } from '../../shell/toast.js';
import { exportToXlsx } from '../../shell/exportReport.js';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function normalizeHeader(h) {
  return String(h || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Parse currency / numeric strings like "Rs. 1,500.50" or "PKR 800" into a clean number.
 */
export function cleanNumber(val, fallback = 0) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
  const str = String(val ?? '')
    .replace(/rs\.?|pkr|,/gi, '')
    .trim();
  if (!str) return fallback;
  const n = Number(str);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Convert Excel serial date, DD/MM/YYYY, DD-MM-YYYY, or YYYY-MM-DD into YYYY-MM-DD.
 */
export function cleanDate(val, fallback = null) {
  if (val == null || val === '') return fallback;
  if (typeof val === 'number' && val > 20000 && val < 80000) {
    const utc = new Date(Math.round((val - 25569) * 86400 * 1000));
    if (!Number.isNaN(utc.getTime())) return utc.toISOString().slice(0, 10);
  }
  const str = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
  const dmy = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (dmy) {
    const d = dmy[1].padStart(2, '0');
    const m = dmy[2].padStart(2, '0');
    const y = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
    return `${y}-${m}-${d}`;
  }
  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return fallback;
}

// --- Zero-dependency ZIP reader for .xlsx ---
async function inflateEntry(bytes, method) {
  if (method === 0) return bytes;
  if (method === 8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Browser decompression is unavailable; please save as CSV.');
    }
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(buf);
  }
  throw new Error(`Unsupported ZIP compression method (${method}).`);
}

async function readZipEntries(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  // Find End of Central Directory (0x06054b50) from end
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('Invalid .xlsx file (ZIP directory not found).');

  const cdCount = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);
  const dec = new TextDecoder('utf-8');
  const map = new Map();

  for (let idx = 0; idx < cdCount; idx++) {
    if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localOffset = view.getUint32(cdOffset + 42, true);
    const name = dec.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const compData = bytes.subarray(dataStart, dataStart + compSize);
    map.set(name, { method, compData });
  }
  return map;
}

function colRefToIndex(ref) {
  const letters = String(ref || '').replace(/[0-9]/g, '').toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function parseXml(xmlText) {
  return new DOMParser().parseFromString(xmlText, 'application/xml');
}

async function parseXlsx(arrayBuffer) {
  const entries = await readZipEntries(arrayBuffer);
  const dec = new TextDecoder('utf-8');

  async function getText(path) {
    const entry = entries.get(path);
    if (!entry) return null;
    const raw = await inflateEntry(entry.compData, entry.method);
    return dec.decode(raw);
  }

  // Shared strings
  const sharedStrings = [];
  const ssXml = await getText('xl/sharedStrings.xml');
  if (ssXml) {
    const doc = parseXml(ssXml);
    doc.querySelectorAll('si').forEach((si) => {
      const parts = [];
      si.querySelectorAll('t').forEach((t) => parts.push(t.textContent || ''));
      sharedStrings.push(parts.join(''));
    });
  }

  // Sheets list
  const sheets = [];
  const wbXml = await getText('xl/workbook.xml');
  const relsXml = await getText('xl/_rels/workbook.xml.rels');
  const relMap = new Map();
  if (relsXml) {
    parseXml(relsXml)
      .querySelectorAll('Relationship')
      .forEach((r) => {
        relMap.set(r.getAttribute('Id'), r.getAttribute('Target'));
      });
  }

  if (wbXml) {
    parseXml(wbXml)
      .querySelectorAll('sheet')
      .forEach((s) => {
        const name = s.getAttribute('name') || 'Sheet1';
        const rId = s.getAttribute('r:id') || s.getAttribute('id');
        let target = relMap.get(rId) || '';
        if (target.startsWith('/')) target = target.slice(1);
        if (target && !target.startsWith('xl/')) target = `xl/${target}`;
        if (target) sheets.push({ name, path: target });
      });
  }

  if (sheets.length === 0) {
    for (const k of entries.keys()) {
      if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(k)) {
        sheets.push({ name: k.split('/').pop().replace('.xml', ''), path: k });
      }
    }
  }

  const resultSheets = [];
  for (const sh of sheets) {
    const xml = await getText(sh.path);
    if (!xml) continue;
    const doc = parseXml(xml);
    const rows = [];
    doc.querySelectorAll('sheetData > row').forEach((rowEl) => {
      const rowArr = [];
      rowEl.querySelectorAll('c').forEach((c) => {
        const ref = c.getAttribute('r');
        const colIdx = ref ? colRefToIndex(ref) : rowArr.length;
        const t = c.getAttribute('t') || '';
        let val = '';
        if (t === 'inlineStr') {
          const parts = [];
          c.querySelectorAll('is t').forEach((tn) => parts.push(tn.textContent || ''));
          val = parts.join('');
        } else {
          const vEl = c.querySelector('v');
          const rawVal = vEl ? vEl.textContent || '' : '';
          if (t === 's') {
            val = sharedStrings[Number(rawVal)] ?? '';
          } else if (t === 'b') {
            val = rawVal === '1' ? 'TRUE' : 'FALSE';
          } else if (t === 'str' || t === 'e') {
            val = rawVal;
          } else if (rawVal !== '' && !Number.isNaN(Number(rawVal))) {
            val = Number(rawVal);
          } else {
            val = rawVal;
          }
        }
        while (rowArr.length < colIdx) rowArr.push('');
        rowArr[colIdx] = val;
      });
      if (rowArr.some((v) => String(v ?? '').trim() !== '')) {
        rows.push(rowArr);
      }
    });
    if (rows.length > 0) {
      resultSheets.push({ name: sh.name, rows });
    }
  }

  return resultSheets;
}

function parseDelimitedText(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/)[0] || '';
  const commaCount = (firstLine.match(/,/g) || []).length;
  const semiCount = (firstLine.match(/;/g) || []).length;
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const delim = tabCount > commaCount && tabCount > semiCount ? '\t' : semiCount > commaCount ? ';' : ',';

  const rows = [];
  let cur = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      cur.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      cur.push(field.trim());
      if (cur.some((v) => v !== '')) rows.push(cur);
      cur = [];
      field = '';
    } else {
      field += ch;
    }
  }
  cur.push(field.trim());
  if (cur.some((v) => v !== '')) rows.push(cur);
  return [{ name: 'Sheet1', rows }];
}

function parseHtmlTableXls(htmlText) {
  const doc = new DOMParser().parseFromString(htmlText, 'text/html');
  const rows = [];
  doc.querySelectorAll('tr').forEach((tr) => {
    const cells = [];
    tr.querySelectorAll('th, td').forEach((cell) => cells.push((cell.textContent || '').trim()));
    if (cells.some((v) => v !== '')) rows.push(cells);
  });
  return rows.length ? [{ name: 'Sheet1', rows }] : [];
}

export async function parseSpreadsheetFile(file) {
  const name = (file?.name || '').toLowerCase();
  const buf = await file.arrayBuffer();

  if (name.endsWith('.xlsx')) {
    return parseXlsx(buf);
  }
  if (name.endsWith('.csv') || name.endsWith('.tsv') || name.endsWith('.txt')) {
    return parseDelimitedText(new TextDecoder('utf-8').decode(buf));
  }
  if (name.endsWith('.xls')) {
    const txt = new TextDecoder('utf-8').decode(buf);
    if (/<table|<tr/i.test(txt)) return parseHtmlTableXls(txt);
    if (txt.includes('\t') || txt.includes(',')) return parseDelimitedText(txt);
    throw new Error('Legacy binary .xls files are not supported directly. Please Save As .xlsx or .csv in Excel.');
  }
  throw new Error('Please choose an .xlsx, .csv, or .tsv file.');
}

/**
 * Shared Excel/CSV Import Modal with auto column mapping, preview table, sample template download,
 * and row-by-row resilient import.
 *
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} opts.templateFilename
 * @param {Array<{key: string, label: string, required?: boolean, aliases?: string[], sample?: any}>} opts.fields
 * @param {(rowObj: object, rowIndex: number) => string|null} [opts.validateRow] Return error string to skip, or null if valid.
 * @param {(rowObj: object) => Promise<void>} opts.onImportRow
 * @param {() => Promise<void>} [opts.onDone]
 */
export function openExcelImportModal({
  title = 'Import from Excel / CSV',
  templateFilename = 'import-template',
  fields = [],
  validateRow = null,
  onImportRow,
  onDone,
}) {
  const overlay = document.createElement('div');
  overlay.className = 'fixed inset-0 z-50 flex items-center justify-center p-4';

  let sheets = [];
  let activeSheetIdx = 0;
  let headers = [];
  let dataRows = [];
  let mapping = {}; // field.key -> columnIndex (-1 if unmapped)

  function autoMapColumns() {
    mapping = {};
    const normHeaders = headers.map(normalizeHeader);
    for (const f of fields) {
      const candidates = [f.key, f.label, ...(f.aliases || [])].map(normalizeHeader);
      let found = normHeaders.findIndex((h) => candidates.includes(h));
      if (found < 0) {
        found = normHeaders.findIndex((h) => h && candidates.some((c) => h.includes(c) || c.includes(h)));
      }
      mapping[f.key] = found;
    }
  }

  function loadSheet(idx) {
    activeSheetIdx = idx;
    const rawRows = sheets[idx]?.rows || [];
    headers = (rawRows[0] || []).map((h, i) => String(h || '').trim() || `Column ${i + 1}`);
    dataRows = rawRows.slice(1);
    autoMapColumns();
  }

  function buildMappedRow(rawRow) {
    const obj = {};
    for (const f of fields) {
      const colIdx = mapping[f.key];
      obj[f.key] = colIdx >= 0 ? rawRow[colIdx] ?? '' : '';
    }
    return obj;
  }

  function renderBody() {
    const previewRows = dataRows.slice(0, 8);
    overlay.innerHTML = `
      <div class="scrim fixed inset-0 bg-black/60 backdrop-blur-sm"></div>
      <div class="relative z-10 flex max-h-[88vh] w-full max-w-4xl flex-col rounded-2xl border border-border bg-surface p-6 shadow-modal">
        <div class="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
          <div>
            <h3 class="font-display text-lg font-bold text-ink">${esc(title)}</h3>
            <p class="text-xs text-ink-secondary">Supports Excel (.xlsx) and CSV/TSV files with any column order</p>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" id="imp-template-btn"
              class="ripple-host rounded-xl border border-border bg-surface-raised px-3 py-1.5 text-xs font-semibold text-ink-secondary hover:border-accent hover:text-accent">
              Download Sample Excel
            </button>
            <button type="button" class="close-btn rounded-lg p-1 text-ink-muted hover:text-ink">${iconMarkup('close')}</button>
          </div>
        </div>

        <div class="mb-4 flex flex-wrap items-center gap-3">
          <label class="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-accent/60 bg-accent/10 px-4 py-2.5 text-xs font-bold text-accent hover:bg-accent/15">
            <span>Choose Excel / CSV File</span>
            <input id="imp-file" type="file" accept=".xlsx,.csv,.tsv,.txt,.xls" class="hidden" />
          </label>
          ${
            sheets.length > 1
              ? `<label class="flex items-center gap-2 text-xs text-ink-secondary">
                  <span>Sheet:</span>
                  <select id="imp-sheet" class="rounded-lg border border-border bg-surface-raised px-2.5 py-1.5 text-xs text-ink">
                    ${sheets.map((s, i) => `<option value="${i}" ${i === activeSheetIdx ? 'selected' : ''}>${esc(s.name)} (${Math.max(0, s.rows.length - 1)} rows)</option>`).join('')}
                  </select>
                </label>`
              : ''
          }
          ${dataRows.length > 0 ? `<span class="text-xs font-semibold text-ink-secondary">Found ${dataRows.length} row(s)</span>` : ''}
        </div>

        <div class="flex-1 overflow-y-auto pr-1">
          ${
            headers.length === 0
              ? `<div class="rounded-2xl border border-dashed border-border bg-surface-raised p-10 text-center">
                  <p class="text-sm font-semibold text-ink">Select an Excel (.xlsx) or CSV file to preview &amp; map columns</p>
                  <p class="mt-1 text-xs text-ink-muted">You can download a sample template above or upload your existing sheet — we'll match your columns automatically.</p>
                </div>`
              : `
                <div class="mb-4 rounded-xl border border-border bg-surface-raised p-3.5">
                  <p class="mb-2.5 text-xs font-bold uppercase tracking-wide text-ink-muted">Column Mapping</p>
                  <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    ${fields
                      .map(
                        (f) => `
                      <label class="flex flex-col gap-1 text-xs">
                        <span class="font-semibold text-ink-secondary">${esc(f.label)}${f.required ? ' <span class="text-red-400">*</span>' : ''}</span>
                        <select data-map-field="${esc(f.key)}" class="rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-ink">
                          <option value="-1">-- Not Mapped --</option>
                          ${headers.map((h, idx) => `<option value="${idx}" ${mapping[f.key] === idx ? 'selected' : ''}>${esc(h)}</option>`).join('')}
                        </select>
                      </label>`
                      )
                      .join('')}
                  </div>
                </div>

                <div class="overflow-x-auto rounded-xl border border-border bg-surface-raised p-3">
                  <p class="mb-2 text-xs font-bold uppercase tracking-wide text-ink-muted">Preview (first ${previewRows.length} of ${dataRows.length} rows)</p>
                  <table class="w-full text-left text-xs">
                    <thead class="border-b border-border text-[11px] uppercase text-ink-muted">
                      <tr>
                        <th class="px-2 py-1.5">#</th>
                        ${fields.map((f) => `<th class="px-2 py-1.5">${esc(f.label)}</th>`).join('')}
                        <th class="px-2 py-1.5">Status</th>
                      </tr>
                    </thead>
                    <tbody class="divide-y divide-border">
                      ${previewRows
                        .map((raw, i) => {
                          const obj = buildMappedRow(raw);
                          const err = validateRow ? validateRow(obj, i) : null;
                          return `
                            <tr class="${err ? 'bg-red-500/5' : ''}">
                              <td class="px-2 py-1.5 text-ink-muted">${i + 1}</td>
                              ${fields.map((f) => `<td class="px-2 py-1.5 text-ink">${esc(obj[f.key] ?? '')}</td>`).join('')}
                              <td class="px-2 py-1.5 font-semibold ${err ? 'text-red-400' : 'text-emerald-400'}">${err ? esc(err) : 'Ready'}</td>
                            </tr>`;
                        })
                        .join('')}
                    </tbody>
                  </table>
                </div>`
          }
        </div>

        <div class="mt-4 flex items-center justify-end gap-2 border-t border-border pt-3">
          <button type="button" class="close-btn rounded-xl border border-border px-4 py-2 text-sm text-ink-secondary">Cancel</button>
          <button type="button" id="imp-run-btn" ${dataRows.length === 0 ? 'disabled' : ''}
            class="ripple-host rounded-xl bg-accent px-5 py-2 text-sm font-bold text-accent-ink hover:bg-accent-hover disabled:opacity-40">
            Import ${dataRows.length || ''} Rows
          </button>
        </div>
      </div>`;

    const close = () => overlay.remove();
    overlay.querySelector('.scrim').addEventListener('click', close);
    overlay.querySelectorAll('.close-btn').forEach((b) => b.addEventListener('click', close));
    attachRippleAll(overlay, '.ripple-host');

    overlay.querySelector('#imp-template-btn')?.addEventListener('click', () => {
      const tmplHeaders = fields.map((f) => f.label);
      const tmplRow = fields.map((f) => f.sample ?? '');
      exportToXlsx(templateFilename, tmplHeaders, [tmplRow], 'Template');
      toaster.success('Sample Excel template downloaded.');
    });

    overlay.querySelector('#imp-file')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        sheets = await parseSpreadsheetFile(file);
        if (!sheets.length || !sheets[0].rows.length) {
          toaster.error('The selected file has no rows.');
          return;
        }
        loadSheet(0);
        renderBody();
      } catch (err) {
        toaster.error(err.message);
      }
    });

    overlay.querySelector('#imp-sheet')?.addEventListener('change', (e) => {
      loadSheet(Number(e.target.value));
      renderBody();
    });

    overlay.querySelectorAll('[data-map-field]').forEach((sel) => {
      sel.addEventListener('change', (e) => {
        mapping[sel.dataset.mapField] = Number(e.target.value);
        renderBody();
      });
    });

    overlay.querySelector('#imp-run-btn')?.addEventListener('click', async () => {
      const missingReq = fields.filter((f) => f.required && (mapping[f.key] == null || mapping[f.key] < 0));
      if (missingReq.length > 0) {
        toaster.error(`Map required column(s): ${missingReq.map((f) => f.label).join(', ')}`);
        return;
      }
      const btn = overlay.querySelector('#imp-run-btn');
      btn.disabled = true;
      btn.textContent = 'Importing...';

      let imported = 0;
      let skipped = 0;
      let firstErr = '';
      for (let i = 0; i < dataRows.length; i++) {
        const obj = buildMappedRow(dataRows[i]);
        const vErr = validateRow ? validateRow(obj, i) : null;
        if (vErr) {
          skipped++;
          if (!firstErr) firstErr = `Row ${i + 1}: ${vErr}`;
          continue;
        }
        try {
          await onImportRow(obj);
          imported++;
        } catch (err) {
          skipped++;
          if (!firstErr) firstErr = `Row ${i + 1}: ${err.message}`;
        }
      }

      if (imported > 0) {
        toaster.success(`Imported ${imported} record(s)${skipped ? ` (${skipped} skipped)` : ''}.`);
      } else {
        toaster.error(firstErr || 'No valid rows were imported.');
      }
      close();
      if (onDone) await onDone();
    });
  }

  document.body.appendChild(overlay);
  renderBody();
}
