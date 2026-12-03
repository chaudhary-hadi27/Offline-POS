'use strict';

function money(n) {
  const num = Number(n) || 0;
  const hasFraction = Math.round(num * 100) % 100 !== 0;
  return `Rs. ${num.toLocaleString('en-PK', { minimumFractionDigits: hasFraction ? 2 : 0, maximumFractionDigits: 2 })}`;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/**
 * Shared header account selector showing live account balance in a dark-friendly pill.
 */
export function renderHeaderAccountSelector({
  id = 'header-account-swap',
  label = 'Account:',
  accounts = [],
  selectedId = '',
  includeAll = false,
  allLabel = 'All Accounts',
} = {}) {
  const list = accounts.filter((a) => !a.is_petty);
  const allTotal = list.reduce((s, a) => s + Number(a.current_balance || 0), 0);
  const opts = [
    includeAll ? `<option value="" ${!selectedId ? 'selected' : ''}>${esc(allLabel)} (${money(allTotal)})</option>` : '',
    ...list.map(
      (a) =>
        `<option value="${a.id}" ${String(a.id) === String(selectedId) ? 'selected' : ''}>${esc(a.name)} (${money(a.current_balance)})</option>`
    ),
  ].join('');

  return `
    <label class="flex items-center gap-2 rounded-xl border border-border bg-surface-raised px-3 py-1.5 text-xs font-medium text-ink-secondary">
      <span>${esc(label)}</span>
      <select id="${esc(id)}" class="cursor-pointer bg-surface-raised font-bold text-accent focus:outline-none">
        ${opts}
      </select>
    </label>`;
}

export function wireHeaderAccountSelector(root, { id = 'header-account-swap', onChange } = {}) {
  const el = root.querySelector(`#${id}`);
  if (!el || typeof onChange !== 'function') return;
  el.addEventListener('change', (e) => onChange(e.target.value));
}
