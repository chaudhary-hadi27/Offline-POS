'use strict';

import { iconMarkup } from './icons.js';
import { attachRippleAll } from './ripple.js';
import { getPrefs, toggleCategorySidebarHidden, subscribeUiPrefs } from './uiPrefs.js';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const lastOptsMap = new WeakMap();

/**
 * Shared vertical category / filter sidebar with:
 * - Proportional scaling of padding, icons, text, and badges via `--sidebar-scale`
 * - Consistent Show/Hide toggle persisted globally across all sidebar pages
 * - Black & Yellow design tokens (neutral sidebar bg, yellow active state with dark ink)
 */
export function renderCategorySidebar(
  containerEl,
  opts = {}
) {
  if (!containerEl) return;
  lastOptsMap.set(containerEl, opts);

  const { title = 'Categories', headerIcon = 'filter', items = [], activeKey = '', onSelect, onReorder } = opts;
  const hidden = getPrefs().categorySidebarHidden;

  // Bind global visibility listener once per container element
  if (!containerEl.dataset.sidebarWired) {
    containerEl.dataset.sidebarWired = '1';
    let prevHidden = hidden;
    subscribeUiPrefs((nextPrefs) => {
      if (nextPrefs.categorySidebarHidden !== prevHidden) {
        prevHidden = nextPrefs.categorySidebarHidden;
        if (containerEl.isConnected && lastOptsMap.has(containerEl)) {
          renderCategorySidebar(containerEl, lastOptsMap.get(containerEl));
        }
      }
    });
  }

  if (hidden) {
    containerEl.className =
      'flex w-10 flex-shrink-0 flex-col items-center overflow-hidden border-r border-border bg-surface-sidebar py-3 transition-[width] duration-200 ease-ubuntu';
    containerEl.style.width = '40px';
    containerEl.innerHTML = `
      <button type="button" data-sidebar-toggle title="Show ${esc(title)}" aria-label="Show ${esc(title)} sidebar" aria-expanded="false"
        class="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface text-ink-secondary transition-colors hover:border-accent hover:text-accent">
        <span class="h-4 w-4">${iconMarkup('chevronRight')}</span>
      </button>
    `;
    containerEl.querySelector('[data-sidebar-toggle]')?.addEventListener('click', () => {
      toggleCategorySidebarHidden();
    });
    return;
  }

  containerEl.className =
    'flex flex-shrink-0 flex-col overflow-hidden border-r border-border bg-surface-sidebar transition-[width] duration-200 ease-ubuntu';
  containerEl.style.width = 'var(--sidebar-width, 224px)';

  containerEl.innerHTML = `
    <div class="flex items-center justify-between gap-2 border-b border-border"
      style="padding: calc(12px * var(--sidebar-scale, 1)) calc(14px * var(--sidebar-scale, 1));">
      <div class="flex min-w-0 items-center" style="gap: calc(9px * var(--sidebar-scale, 1));">
        <span class="flex flex-shrink-0 items-center justify-center rounded-lg bg-accent text-accent-ink"
          style="width: calc(28px * var(--sidebar-scale, 1)); height: calc(28px * var(--sidebar-scale, 1));">
          <span style="width: calc(15px * var(--sidebar-scale, 1)); height: calc(15px * var(--sidebar-scale, 1));">${iconMarkup(headerIcon)}</span>
        </span>
        <span class="truncate font-display font-bold text-ink"
          style="font-size: calc(14px * var(--sidebar-scale, 1));">${esc(title)}</span>
      </div>
      <button type="button" data-sidebar-toggle title="Hide ${esc(title)}" aria-label="Hide ${esc(title)} sidebar" aria-expanded="true"
        class="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-surface-elevated hover:text-accent">
        <span class="h-4 w-4" style="transform: rotate(180deg);">${iconMarkup('chevronRight')}</span>
      </button>
    </div>
    <div class="flex flex-1 flex-col overflow-y-auto" data-sidebar-list
      style="gap: calc(7px * var(--sidebar-scale, 1)); padding: calc(11px * var(--sidebar-scale, 1));">
      ${items
        .map((item) => {
          const isActive = String(item.key) === String(activeKey);
          const dragAttr = item.draggable ? 'draggable="true"' : '';
          const dragCursor = item.draggable ? 'cursor-grab active:cursor-grabbing' : '';
          const countMarkup =
            item.count !== undefined && item.count !== null
              ? `<span class="ml-2 flex-shrink-0 rounded-full font-nums font-semibold ${
                  isActive ? 'bg-black/15 text-accent-ink' : 'bg-transparent text-ink-muted opacity-70'
                }" style="padding: calc(2px * var(--sidebar-scale, 1)) calc(8px * var(--sidebar-scale, 1)); font-size: calc(11.5px * var(--sidebar-scale, 1));">${item.count}</span>`
              : '';
          return `
            <button type="button" data-sidebar-key="${esc(item.key)}" ${dragAttr}
              class="sidebar-cat-btn ripple-host flex w-full items-center justify-between gap-2 rounded-xl border text-left font-semibold transition-all ${dragCursor}
                     ${
                       isActive
                         ? 'border-accent bg-accent text-accent-ink shadow-card'
                         : 'border-transparent bg-transparent text-ink-muted hover:bg-surface-elevated hover:text-ink'
                     }"
              style="padding: calc(9px * var(--sidebar-scale, 1)) calc(12px * var(--sidebar-scale, 1)); font-size: calc(13.5px * var(--sidebar-scale, 1));">
              <span class="flex min-w-0 flex-1 items-center" style="gap: calc(8px * var(--sidebar-scale, 1));">
                ${
                  item.icon
                    ? `<span class="flex-shrink-0 ${isActive ? 'text-accent-ink' : 'text-ink-muted opacity-60'}"
                         style="width: calc(16px * var(--sidebar-scale, 1)); height: calc(16px * var(--sidebar-scale, 1));">${iconMarkup(item.icon)}</span>`
                    : ''
                }
                <span class="truncate">${esc(item.label)}</span>
              </span>
              ${countMarkup}
            </button>`;
        })
        .join('')}
    </div>
  `;

  containerEl.querySelector('[data-sidebar-toggle]')?.addEventListener('click', () => {
    toggleCategorySidebarHidden();
  });

  containerEl.querySelectorAll('.sidebar-cat-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (onSelect) onSelect(btn.dataset.sidebarKey);
    });
  });

  attachRippleAll(containerEl, '.sidebar-cat-btn');

  if (onReorder) {
    let draggedKey = null;
    containerEl.querySelectorAll('.sidebar-cat-btn[draggable="true"]').forEach((btn) => {
      btn.addEventListener('dragstart', (e) => {
        draggedKey = btn.dataset.sidebarKey;
        e.dataTransfer.effectAllowed = 'move';
        btn.classList.add('opacity-40');
      });
      btn.addEventListener('dragend', () => btn.classList.remove('opacity-40'));
      btn.addEventListener('dragover', (e) => {
        e.preventDefault();
        btn.classList.add('ring-2', 'ring-accent/50');
      });
      btn.addEventListener('dragleave', () => btn.classList.remove('ring-2', 'ring-accent/50'));
      btn.addEventListener('drop', (e) => {
        e.preventDefault();
        btn.classList.remove('ring-2', 'ring-accent/50');
        const targetKey = btn.dataset.sidebarKey;
        if (!draggedKey || draggedKey === targetKey) return;
        onReorder(draggedKey, targetKey);
      });
    });
  }
}
