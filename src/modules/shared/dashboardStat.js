'use strict';

import { esc } from './ui.js';
import { iconMarkup } from '../../shell/icons.js';

const money = (n) => {
  const num = Number(n) || 0;
  const hasFraction = Math.round(num * 100) % 100 !== 0;
  return `Rs. ${num.toLocaleString('en-PK', {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
};

/**
 * Shared dashboard stat card.
 *
 * Clean production box: icon on top, big value, small label, optional sub.
 * Default tone = accent (yellow brand) so all dashboard boxes read as one
 * yellow-themed row. No useless borders/lines - just a soft raised surface
 * with a subtle hover lift.
 *
 * @param {object} o
 * @param {string} o.label - small uppercase label
 * @param {string|number} o.value - big value (money auto-formatted when money:true)
 * @param {string} o.icon - icon name (rendered big on top of the box)
 * @param {string} [o.sub] - small helper line under the value
 * @param {string} [o.tone='accent'] - 'accent'|'warning'|'success'|'info'|'danger'|'neutral'
 * @param {boolean} [o.money] - format value as PKR money
 * @param {boolean} [o.clickable] - hover pointer + ripple-ish press
 * @param {string} [o.act] - data-act value wired by caller (e.g. 'sales')
 */
export function renderStatCard({
  label = '',
  value = '-',
  icon = 'utensils',
  sub = '',
  tone = 'accent',
  money: isMoney = false,
  clickable = false,
  act = null,
} = {}) {
  const toneMap = {
    accent: { bg: 'bg-accent', ink: 'text-accent-ink', soft: 'bg-accent/10', label: 'text-accent-ink/80' },
    warning: { bg: 'bg-warning', ink: 'text-warning-ink', soft: 'bg-warning/10', label: 'text-warning/80' },
    success: { bg: 'bg-success', ink: 'text-success-ink', soft: 'bg-success/10', label: 'text-success/80' },
    info: { bg: 'bg-info', ink: 'text-info-ink', soft: 'bg-info/10', label: 'text-info/80' },
    danger: { bg: 'bg-danger', ink: 'text-danger-ink', soft: 'bg-danger/10', label: 'text-danger/80' },
    neutral: { bg: 'bg-surface-raised', ink: 'text-ink', soft: 'bg-surface', label: 'text-ink-secondary' },
  };
  const t = toneMap[tone] || toneMap.accent;
  const val = isMoney ? money(value) : String(value);

  return `
      <div class="relative overflow-hidden rounded-2xl ${t.bg} p-5 shadow-card transition-all duration-150 hover:-translate-y-1 hover:shadow-card-hover ${clickable ? 'cursor-pointer' : ''}"${act ? ` data-act="${esc(act)}"` : ''}>
      <div class="absolute right-4 top-4 h-6 w-6 rounded-full ${t.soft} flex items-center justify-center text-[10px] font-bold ${t.ink}">
        ${iconMarkup(icon)}
      </div>
      <p class="text-[10px] font-bold uppercase tracking-wider ${t.label}">${esc(label)}</p>
      <p class="mt-1.5 font-nums text-3xl font-extrabold tabular-nums ${t.ink}">${esc(val)}</p>
      ${sub ? `<p class="mt-1 text-[11px] ${t.label}">${esc(sub)}</p>` : ''}
    </div>`;
}
