'use strict';

import { chip } from './ui.js';

/**
 * Shared view-mode toggle: "Box wise" (cards) / "Row wise" (table list).
 * Returns { html, on } where `on` is 'box' | 'row'.
 * Caller renders html where the toggle should live and switches the list
 * between card grid and table rows based on the returned `mode`.
 *
 * @param {object} o
 * @param {string} o.mode - current mode 'box' | 'row'
 * @param {(mode:string)=>void} o.onChange - called when user switches
 * @param {string} [o.label] - aria / tooltip label
 */
export function renderViewToggle({ mode = 'box', onChange } = {}) {
  const isBox = mode === 'box';
  const html = `
    <div class="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface-raised px-0.5 py-0.5 text-xs font-bold text-ink-secondary">
      <button type="button" data-view="box"
        class="ripple-host rounded-lg px-3 py-1.5 transition-colors ${isBox ? 'bg-accent text-accent-ink border-accent' : 'text-ink hover:bg-surface-hover hover:border-accent/40'}">
        Box
      </button>
      <button type="button" data-view="row"
        class="ripple-host rounded-lg px-3 py-1.5 transition-colors ${!isBox ? 'bg-accent text-accent-ink border-accent' : 'text-ink hover:bg-surface-hover hover:border-accent/40'}">
        Row
      </button>
    </div>`;
  return { html, on: isBox ? 'box' : 'row' };
}

export function wireViewToggle(el, { mode, onChange }) {
  el.querySelectorAll('[data-view]').forEach((b) => {
    b.addEventListener('click', () => {
      const next = b.dataset.view;
      if (next === mode) return;
      el.querySelectorAll('[data-view]').forEach((x) => {
        const active = x.dataset.view === next;
        x.className = `ripple-host rounded-lg px-3 py-1.5 transition-colors ${active ? 'bg-accent text-accent-ink border-accent' : 'text-ink hover:bg-surface-hover hover:border-accent/40'}`;
      });
      onChange(next);
    });
  });
}
