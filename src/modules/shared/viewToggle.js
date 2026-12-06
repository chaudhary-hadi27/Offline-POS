'use strict';

import { iconMarkup } from '../../shell/icons.js';

/**
 * Shared view-mode toggle: icon buttons - grid icon = "Box" (cards), list icon = "Row" (table list).
 * Returns { html, on }. The html has NO behaviour by itself: after putting it in the page call
 * wireViewToggle(container, { mode, onChange }) so the buttons really switch the view.
 *
 * @param {object} o
 * @param {string} o.mode - current mode 'box' | 'row'
 */
const BTN = 'ripple-host flex h-9 w-9 items-center justify-center rounded-lg transition-colors';
const on = 'bg-accent text-accent-ink';
const off = 'text-ink-secondary hover:bg-surface-hover hover:text-ink';

export function renderViewToggle({ mode = 'box' } = {}) {
  const isBox = mode === 'box';
  const html = `
    <div data-view-toggle role="group" aria-label="View style" class="inline-flex items-center gap-1 rounded-xl border border-border bg-surface-raised p-0.5">
      <button type="button" data-view="box" title="Box view" aria-label="Box view" aria-pressed="${isBox}" class="${BTN} ${isBox ? on : off}"><span class="h-5 w-5">${iconMarkup('viewGrid')}</span></button>
      <button type="button" data-view="row" title="Row view" aria-label="Row view" aria-pressed="${!isBox}" class="${BTN} ${!isBox ? on : off}"><span class="h-5 w-5">${iconMarkup('viewList')}</span></button>
    </div>`;
  return { html, on: isBox ? 'box' : 'row' };
}

/** Makes the toggle(s) inside `el` work. Keeps its own current mode, so it is safe to call once per render. */
export function wireViewToggle(el, { mode = 'box', onChange } = {}) {
  let current = mode;
  el.querySelectorAll('[data-view-toggle]').forEach((group) => {
    group.querySelectorAll('[data-view]').forEach((b) => {
      b.addEventListener('click', () => {
        const next = b.dataset.view;
        if (next === current) return;
        current = next;
        group.querySelectorAll('[data-view]').forEach((x) => {
          const active = x.dataset.view === next;
          x.className = `${BTN} ${active ? on : off}`;
          x.setAttribute('aria-pressed', String(active));
        });
        onChange?.(next);
      });
    });
  });
}
