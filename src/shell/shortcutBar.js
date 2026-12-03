'use strict';

import { iconMarkup } from './icons.js';
import { attachRipple } from './ripple.js';

const SHORTCUT_GROUPS = [
  {
    title: 'Global Navigation & Tools',
    items: [
      { keys: 'Alt + 1', label: 'Open New Order' },
      { keys: 'Alt + 2', label: 'Open Order History' },
      { keys: 'Alt + 3', label: 'Open Menu Setup' },
      { keys: 'Alt + 4', label: 'Open Admin Management' },
      { keys: 'Alt + 5', label: 'Open Settings' },
      { keys: 'Alt + H', label: 'Go to Dashboard' },
      { keys: 'Ctrl + K', label: 'Open Command Palette' },
      { keys: 'F10', label: 'Open Quick Calculator' },
      { keys: 'Ctrl + /', label: 'Open Keyboard Shortcuts' },
      { keys: 'Esc', label: 'Close active popup / dialog' },
    ],
  },
  {
    title: 'New Order & Sales Cart',
    items: [
      { keys: 'F9 / Ctrl+Enter', label: 'Complete Order' },
      { keys: 'F8', label: 'Pause / Hold Bill' },
      { keys: 'F7', label: 'Open Paused Bills' },
      { keys: 'F6', label: 'Open Order Discount Popup' },
      { keys: 'F4 / Esc', label: 'Clear Cart (with confirmation)' },
      { keys: '+ / =', label: 'Increase last item quantity (+1)' },
      { keys: '-', label: 'Decrease last item quantity (-1)' },
      { keys: '/ or Ctrl+F', label: 'Focus Menu Search' },
      { keys: 'Ctrl + P', label: 'Print / Reprint Last Order' },
    ],
  },
  {
    title: 'Numpad & Calculator Popups',
    items: [
      { keys: '↑ / ↓', label: 'Increase / Decrease value' },
      { keys: 'Enter', label: 'Apply / Calculate (=)' },
      { keys: 'Backspace', label: 'Remove last digit' },
      { keys: 'C', label: 'Clear Calculator display' },
    ],
  },
];

export function createShortcutBar({ onRequestOpen }) {
  const bar = document.createElement('button');
  bar.type = 'button';
  bar.title = 'Show all keyboard shortcuts (Ctrl+/)';
  bar.className =
    'ripple-host flex h-8 w-full items-center justify-between border-t border-border bg-surface-raised px-4 text-xs text-ink-secondary transition-colors hover:bg-surface-elevated hover:text-ink';
  attachRipple(bar);
  bar.addEventListener('click', onRequestOpen);

  function render() {
    bar.innerHTML = `
      <span class="flex items-center gap-2 font-semibold">
        <span class="h-3.5 w-3.5 text-accent">${iconMarkup('keyboard')}</span>
        <span>Shortcuts</span>
      </span>
      <span class="text-[11px] text-ink-muted">Click or press <kbd class="rounded border border-border-strong px-1.5 py-0.5 font-medium text-ink-secondary">Ctrl+/</kbd> to view all commands</span>
    `;
  }

  render();

  return { el: bar, render };
}

export function createShortcutSheet() {
  const overlay = document.createElement('div');
  overlay.className = 'fixed inset-0 z-50 hidden';
  overlay.innerHTML = `
    <div class="sheet-scrim absolute inset-0 bg-black/60 backdrop-blur-md"></div>
    <div class="sheet-slide-up absolute bottom-0 left-0 right-0 max-h-[82vh] overflow-y-auto rounded-t-2xl border-t border-border bg-surface p-6 shadow-modal">
      <div class="mb-4 flex items-center justify-between border-b border-border pb-3">
        <div class="flex items-center gap-2">
          <span class="h-5 w-5 text-accent">${iconMarkup('keyboard')}</span>
          <h2 class="font-display text-base font-bold text-ink">All Keyboard Shortcuts &amp; Commands</h2>
        </div>
        <button type="button" class="sheet-close ripple-host flex h-8 w-8 items-center justify-center rounded-lg text-ink-muted hover:bg-surface-raised hover:text-ink">
          <span class="h-4 w-4">${iconMarkup('close')}</span>
        </button>
      </div>
      <div id="sheet-body" class="flex flex-col gap-5"></div>
    </div>
  `;
  document.body.appendChild(overlay);

  const panel = overlay.querySelector('.sheet-slide-up');
  const scrim = overlay.querySelector('.sheet-scrim');
  const body = overlay.querySelector('#sheet-body');
  const closeBtn = overlay.querySelector('.sheet-close');
  attachRipple(closeBtn);

  function fillAll() {
    body.innerHTML = SHORTCUT_GROUPS.map(
      (grp) => `
      <section>
        <h3 class="mb-2 text-xs font-bold uppercase tracking-wider text-accent">${grp.title}</h3>
        <div class="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          ${grp.items
            .map(
              (s) => `
            <div class="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface-raised px-3.5 py-2">
              <span class="text-xs font-medium text-ink-secondary">${s.label}</span>
              <kbd class="flex-shrink-0 rounded-md border border-border-strong bg-surface px-2 py-0.5 font-nums text-[11px] font-bold text-ink">${s.keys}</kbd>
            </div>`
            )
            .join('')}
        </div>
      </section>`
    ).join('');
  }

  function isOpen() {
    return !overlay.classList.contains('hidden');
  }

  function open() {
    fillAll();
    overlay.classList.remove('hidden');
    requestAnimationFrame(() => panel.classList.add('is-open'));
  }

  function close() {
    panel.classList.remove('is-open');
    setTimeout(() => overlay.classList.add('hidden'), 280);
  }

  scrim.addEventListener('click', close);
  closeBtn.addEventListener('click', close);

  return { open, close, isOpen };
}
