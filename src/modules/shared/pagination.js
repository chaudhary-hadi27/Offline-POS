'use strict';

/**
 * Shared Lazy-Window / Pagination helper to keep large tables fast and crash-free
 * even when thousands of expenses, orders, stock movements, or transactions exist.
 */
export function paginateArray(rows = [], page = 1, pageSize = 50) {
  const totalItems = rows.length;
  const size = Math.max(10, Number(pageSize) || 50);
  const totalPages = Math.max(1, Math.ceil(totalItems / size));
  const safePage = Math.max(1, Math.min(totalPages, Number(page) || 1));
  const start = (safePage - 1) * size;
  const items = rows.slice(start, start + size);
  return {
    items,
    page: safePage,
    pageSize: size,
    totalItems,
    totalPages,
    startIndex: totalItems === 0 ? 0 : start + 1,
    endIndex: start + items.length,
  };
}

export function renderPaginationBarHtml({ page, pageSize, totalItems, totalPages, startIndex, endIndex, idPrefix = 'pg' }) {
  if (totalItems <= 10) return '';
  return `
    <div class="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-raised px-3.5 py-2 text-xs text-ink-secondary" data-pg-bar="${idPrefix}">
      <div class="flex items-center gap-2">
        <span>Showing <strong class="font-nums text-ink">${startIndex}–${endIndex}</strong> of <strong class="font-nums text-ink">${totalItems}</strong></span>
        <select id="${idPrefix}-size" class="rounded-lg border border-border bg-surface px-2 py-1 text-xs text-ink">
          ${[25, 50, 100, 200].map((n) => `<option value="${n}" ${n === pageSize ? 'selected' : ''}>${n} / page</option>`).join('')}
        </select>
      </div>
      <div class="flex items-center gap-1.5">
        <button type="button" id="${idPrefix}-prev" ${page <= 1 ? 'disabled' : ''}
          class="rounded-lg border border-border bg-surface px-2.5 py-1 font-semibold text-ink hover:border-accent disabled:opacity-40">← Prev</button>
        <span class="px-2 font-nums font-semibold text-ink">Page ${page} / ${totalPages}</span>
        <button type="button" id="${idPrefix}-next" ${page >= totalPages ? 'disabled' : ''}
          class="rounded-lg border border-border bg-surface px-2.5 py-1 font-semibold text-ink hover:border-accent disabled:opacity-40">Next →</button>
      </div>
    </div>`;
}

export function wirePaginationBar(container, { idPrefix = 'pg', page = 1, totalPages = 1, onPageChange, onPageSizeChange }) {
  container.querySelector(`#${idPrefix}-prev`)?.addEventListener('click', () => {
    if (page > 1 && onPageChange) onPageChange(page - 1);
  });
  container.querySelector(`#${idPrefix}-next`)?.addEventListener('click', () => {
    if (page < totalPages && onPageChange) onPageChange(page + 1);
  });
  container.querySelector(`#${idPrefix}-size`)?.addEventListener('change', (e) => {
    if (onPageSizeChange) onPageSizeChange(Number(e.target.value));
  });
}
