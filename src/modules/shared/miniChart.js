'use strict';

/**
 * Small dependency-free chart helpers, generalized from the bar chart
 * already used on the Analytics page (src/modules/analytics.js) so
 * Customer Profiles can reuse the same visual language instead of
 * pulling in a charting library.
 */

/**
 * Renders a simple bar chart from `[{ label, value }]`.
 * @param {Array<{label:string, value:number}>} series
 * @param {object} [opts]
 * @param {(n:number)=>string} [opts.formatValue] - used in bar tooltips
 * @param {string} [opts.emptyMessage]
 */
export function renderBarChart(series, opts = {}) {
  const { formatValue = (n) => String(n), emptyMessage = 'Nothing to show yet.' } = opts;
  if (!series || series.length === 0) {
    return `<div class="flex h-32 items-center justify-center text-sm text-ink-muted">${emptyMessage}</div>`;
  }

  const width = 560;
  const height = 160;
  const padding = 22;
  const max = Math.max(...series.map((d) => d.value), 1);
  const barWidth = (width - padding * 2) / series.length;

  const bars = series
    .map((d, i) => {
      const barHeight = (d.value / max) * (height - padding * 2);
      const x = padding + i * barWidth + barWidth * 0.15;
      const y = height - padding - barHeight;
      const w = barWidth * 0.7;
      return `
        <g class="chart-bar-group">
          <title>${d.label}: ${formatValue(d.value)}</title>
          <rect x="${x}" y="${y}" width="${w}" height="${Math.max(barHeight, 1)}" rx="3"
            fill="#DC2626" class="chart-bar" opacity="0.85" />
          ${series.length <= 12 ? `<text x="${x + w / 2}" y="${height - padding + 14}" text-anchor="middle" font-size="9" fill="#6B7280">${d.label}</text>` : ''}
        </g>`;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${width} ${height + 10}" class="w-full" style="max-height:190px">
      <line x1="${padding}" y1="${height - padding}" x2="${width - padding}" y2="${height - padding}" stroke="#E5E7EB" />
      ${bars}
    </svg>
    <style>.chart-bar-group:hover .chart-bar { opacity: 1; }</style>
  `;
}

/**
 * Renders a ranked horizontal-bar list from `[{ label, value, sublabel }]`
 * (the same visual pattern as Analytics' "Top Selling Items").
 */
export function renderHorizontalBars(items, opts = {}) {
  const { formatSublabel = (item) => String(item.value), emptyMessage = 'Nothing to show yet.' } = opts;
  if (!items || items.length === 0) {
    return `<p class="text-sm text-ink-muted">${emptyMessage}</p>`;
  }
  const maxValue = Math.max(...items.map((i) => i.value), 1);
  return items
    .map(
      (item, i) => `
      <div class="mb-3 last:mb-0">
        <div class="mb-1 flex items-center justify-between text-sm">
          <span class="text-ink"><span class="text-ink-muted">${i + 1}.</span> ${item.label}</span>
          <span class="font-nums text-ink-secondary">${formatSublabel(item)}</span>
        </div>
        <div class="h-1.5 rounded-full bg-surface-raised">
          <div class="h-1.5 rounded-full bg-accent" style="width:${(item.value / maxValue) * 100}%"></div>
        </div>
      </div>`
    )
    .join('');
}

/**
 * Renders a clean multi-series line & area chart with Y-axis gridlines,
 * axis labels, and interactive point tooltips.
 * @param {Array<object>} series
 * @param {object} [opts]
 */
export function renderLineAreaChart(series, opts = {}) {
  const {
    keys = ['revenue', 'profit'],
    labels = ['Sales', 'Net Profit'],
    colors = ['#FACC15', '#34D399'],
    labelKey = 'day',
    formatValue = (n) => String(Math.round(Number(n) || 0)),
    emptyMessage = 'No data available in this range.',
  } = opts;

  if (!Array.isArray(series) || series.length === 0) {
    return `<div class="flex h-44 items-center justify-center text-xs text-ink-muted">${emptyMessage}</div>`;
  }

  const w = 640;
  const h = 210;
  const padL = 54;
  const padR = 14;
  const padT = 16;
  const padB = 28;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;

  const allVals = series.flatMap((d) => keys.map((k) => Number(d[k] || 0)));
  const rawMax = Math.max(...allVals, 1);
  const minVal = Math.min(0, ...allVals);
  const span = Math.max(rawMax - minVal, 1);

  const yFor = (val) => padT + innerH - ((val - minVal) / span) * innerH;
  const xFor = (i) => padL + (series.length === 1 ? innerW / 2 : (i / (series.length - 1)) * innerW);

  const gridSteps = [0, 0.25, 0.5, 0.75, 1];
  const gridHtml = gridSteps
    .map((t) => {
      const val = minVal + span * t;
      const y = yFor(val);
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="currentColor" class="text-border" stroke-opacity="0.6" stroke-dasharray="3 3" />
        <text x="${padL - 8}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="9.5" fill="currentColor" class="text-ink-muted">${formatValue(val)}</text>`;
    })
    .join('');

  const gradId = `areaGrad-${Math.random().toString(36).slice(2, 8)}`;
  const primaryPts = series.map((d, i) => `${xFor(i).toFixed(1)},${yFor(Number(d[keys[0]] || 0)).toFixed(1)}`);
  const baseLineY = yFor(Math.max(0, minVal)).toFixed(1);
  const areaPath = `M ${xFor(0).toFixed(1)},${baseLineY} L ${primaryPts.join(' L ')} L ${xFor(series.length - 1).toFixed(1)},${baseLineY} Z`;

  const linesHtml = keys
    .map((k, idx) => {
      const pts = series.map((d, i) => `${xFor(i).toFixed(1)},${yFor(Number(d[k] || 0)).toFixed(1)}`).join(' ');
      const dots = series
        .map((d, i) => {
          const val = Number(d[k] || 0);
          return `<circle cx="${xFor(i).toFixed(1)}" cy="${yFor(val).toFixed(1)}" r="3.2" fill="${colors[idx]}" class="opacity-80 hover:opacity-100"><title>${d[labelKey] || ''}: ${labels[idx]} = ${formatValue(val)}</title></circle>`;
        })
        .join('');
      return `
        <polyline fill="none" stroke="${colors[idx]}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" points="${pts}" />
        ${dots}`;
    })
    .join('');

  const firstLbl = series[0]?.[labelKey] || '';
  const midLbl = series.length > 2 ? (series[Math.floor(series.length / 2)]?.[labelKey] || '') : '';
  const lastLbl = series.length > 1 ? (series[series.length - 1]?.[labelKey] || '') : '';

  return `
    <div class="space-y-2">
      <div class="flex flex-wrap items-center gap-4 text-xs">
        ${keys
          .map(
            (k, i) => `
          <span class="inline-flex items-center gap-1.5 text-ink-secondary">
            <span class="h-2.5 w-2.5 rounded-full" style="background:${colors[i]}"></span>
            ${labels[i]}
          </span>`
          )
          .join('')}
      </div>
      <svg viewBox="0 0 ${w} ${h}" class="w-full h-52 overflow-visible">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${colors[0]}" stop-opacity="0.22" />
            <stop offset="100%" stop-color="${colors[0]}" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        ${gridHtml}
        <path d="${areaPath}" fill="url(#${gradId})" />
        ${linesHtml}
        <text x="${padL}" y="${h - 5}" font-size="9.5" fill="currentColor" class="text-ink-muted">${firstLbl}</text>
        ${midLbl ? `<text x="${(padL + innerW / 2).toFixed(1)}" y="${h - 5}" text-anchor="middle" font-size="9.5" fill="currentColor" class="text-ink-muted">${midLbl}</text>` : ''}
        ${lastLbl ? `<text x="${w - padR}" y="${h - 5}" text-anchor="end" font-size="9.5" fill="currentColor" class="text-ink-muted">${lastLbl}</text>` : ''}
      </svg>
    </div>`;
}
