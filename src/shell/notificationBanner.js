'use strict';

import { iconMarkup } from './icons.js';
import { esc } from '../modules/shared/ui.js';
import { getBannerItem, countImportantHidden, dismissBanner, subscribeNotifications } from './notifications.js';

/**
 * The fixed row right under the top bar: ONE important task at a time.
 * Click the row to go and fix it. Cross = hide for now (still in the bell).
 * It disappears by itself when the task is done.
 */
export function createNotificationBanner({ onAct, onMore }) {
  const el = document.createElement('div');
  el.className = 'hidden';
  el.setAttribute('role', 'alert');

  function render() {
    const n = getBannerItem();
    if (!n) {
      el.className = 'hidden';
      el.innerHTML = '';
      return;
    }
    const more = countImportantHidden();
    el.className = 'flex flex-shrink-0 items-center gap-3 border-b border-warning/50 bg-warning-soft px-5 py-2.5';
    el.innerHTML = `
      <span class="h-6 w-6 flex-shrink-0 text-warning">${iconMarkup('alertTriangle')}</span>
      <button type="button" data-go class="min-w-0 flex-1 text-left">
        <span class="block truncate text-[15px] font-extrabold text-ink">${esc(n.title)}</span>
        <span class="block truncate text-sm font-medium text-ink-secondary">${esc(n.hint)}</span>
      </button>
      ${more > 0 ? `<button type="button" data-more class="flex-shrink-0 text-sm font-bold text-ink-secondary hover:text-accent">+${more} more</button>` : ''}
      <button type="button" data-go class="flex-shrink-0 rounded-xl bg-accent px-4 py-2 text-sm font-bold text-accent-ink hover:bg-accent-hover">Fix now</button>
      <button type="button" data-x title="Hide for now" aria-label="Hide notification" class="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl border border-border text-ink hover:border-accent hover:text-accent"><span class="h-5 w-5">${iconMarkup('close')}</span></button>`;
    el.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => onAct(n)));
    el.querySelector('[data-more]')?.addEventListener('click', () => onMore?.());
    el.querySelector('[data-x]').addEventListener('click', () => dismissBanner(n.id));
  }

  subscribeNotifications(render);
  render();
  return { el };
}
