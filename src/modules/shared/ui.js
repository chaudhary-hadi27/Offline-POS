'use strict';

/**
 * Shared look-and-feel building blocks (large, clear, theme tokens only).
 * Every module can import these instead of re-writing buttons, chips,
 * dialogs and full-page layers.
 */
import { iconMarkup } from '../../shell/icons.js';

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);


/* ------------------------------------------------------------ DOM helpers */
const overlayStack = [];
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !overlayStack.length) return;
  const top = overlayStack[overlayStack.length - 1];
  e.stopPropagation();
  top.close();
});

/**
 * Full-page layer (category viewer, history). The close (X) sits at the LEFT of
 * the header, inside the POS - never under the Windows window controls.
 */
export function openFullPage({ title = '', subtitle = '', onClose = null, headerLeft = '', headerRight = '' } = {}) {
  const el = document.createElement('div');
  el.className = 'fixed inset-0 z-40 flex flex-col bg-surface-main';
  el.innerHTML = `
    <header class="flex flex-wrap items-center gap-3 border-b border-border bg-surface px-5 py-3">
      <button type="button" data-fp="close" title="Close (Esc)" aria-label="Close"
        class="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl border border-border bg-surface-raised text-ink transition-colors hover:border-accent hover:text-accent">
        <span class="h-6 w-6">${iconMarkup('close')}</span>
      </button>
      <div data-fp="left" class="flex items-center gap-2">${headerLeft}</div>
      <div class="min-w-0 flex-1">
        <h1 data-fp="title" class="truncate font-display text-xl font-extrabold text-ink">${esc(title)}</h1>
        <p data-fp="subtitle" class="truncate text-sm text-ink-secondary">${esc(subtitle)}</p>
      </div>
      <div data-fp="right" class="flex flex-wrap items-center gap-2">${headerRight}</div>
    </header>
    <div data-fp="body" class="min-h-0 flex-1 overflow-y-auto"></div>`;
  document.body.appendChild(el);
  const api = {
    el,
    body: el.querySelector('[data-fp="body"]'),
    q: (sel) => el.querySelector(sel),
    setTitle(t, s = '') {
      el.querySelector('[data-fp="title"]').textContent = t;
      el.querySelector('[data-fp="subtitle"]').textContent = s;
    },
    close() {
      const i = overlayStack.indexOf(api);
      if (i >= 0) overlayStack.splice(i, 1);
      el.remove();
      if (onClose) onClose();
    },
  };
  el.querySelector('[data-fp="close"]').addEventListener('click', () => api.close());
  overlayStack.push(api);
  return api;
}

/** Centered dialog with the same Esc handling. */
export function openDialog({ title, subtitle = '', body = '', maxWidth = 'max-w-2xl', onClose = null } = {}) {
  const el = document.createElement('div');
  el.className = 'fixed inset-0 z-[60] flex items-center justify-center p-4';
  el.innerHTML = `
    <div data-dlg="scrim" class="absolute inset-0 bg-black/60 backdrop-blur-sm"></div>
    <div class="modal-pop relative flex max-h-[92vh] w-full ${maxWidth} flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-modal">
      <header class="flex items-start gap-3 border-b border-border px-6 py-4">
        <button type="button" data-dlg="close" title="Close (Esc)" aria-label="Close"
          class="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl border border-border bg-surface-raised text-ink hover:border-accent hover:text-accent">
          <span class="h-5 w-5">${iconMarkup('close')}</span>
        </button>
        <div class="min-w-0 flex-1">
          <h2 class="font-display text-lg font-extrabold text-ink">${esc(title)}</h2>
          ${subtitle ? `<p class="text-sm text-ink-secondary">${esc(subtitle)}</p>` : ''}
        </div>
      </header>
      <div data-dlg="body" class="min-h-0 flex-1 overflow-y-auto px-6 py-5">${body}</div>
    </div>`;
  document.body.appendChild(el);
  const api = {
    el,
    body: el.querySelector('[data-dlg="body"]'),
    q: (sel) => el.querySelector(sel),
    close() {
      const i = overlayStack.indexOf(api);
      if (i >= 0) overlayStack.splice(i, 1);
      el.remove();
      if (onClose) onClose();
    },
  };
  el.querySelector('[data-dlg="close"]').addEventListener('click', () => api.close());
  el.querySelector('[data-dlg="scrim"]').addEventListener('click', () => api.close());
  overlayStack.push(api);
  return api;
}

export const chip = (active, extra = '') =>
  `rounded-xl border px-3 py-2 text-left text-sm font-semibold transition-colors ${
    active ? 'border-accent bg-accent text-accent-ink' : 'border-border bg-surface-raised text-ink hover:border-accent'
  } ${extra}`;

export const btnPrimary =
  'inline-flex items-center justify-center gap-2 rounded-xl bg-accent px-5 py-3 text-sm font-bold text-accent-ink shadow-sm transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50';
export const btnSecondary =
  'inline-flex items-center justify-center gap-2 rounded-xl border border-border bg-surface-raised px-4 py-2.5 text-sm font-semibold text-ink transition-colors hover:border-accent hover:text-accent disabled:cursor-not-allowed disabled:opacity-50';
export const inputCls =
  'w-full rounded-xl border border-border bg-surface-raised px-3.5 py-3 text-base font-semibold text-ink placeholder:font-normal placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/30';


/** Pakistani notes, biggest first (used when counting or handing over cash). */
export const NOTE_DENOMINATIONS = [5000, 1000, 500, 100, 50, 20, 10];
