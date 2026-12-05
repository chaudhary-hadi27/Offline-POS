'use strict';

import { iconMarkup } from './icons.js';
import { esc } from '../modules/shared/ui.js';
import { getNotifications, subscribeNotifications } from './notifications.js';

/** Bell button for the top bar + its list. Click an item to go and fix it. */
export function createNotificationBell({ btnStyle, onAct }) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'tb-bell-btn';
  btn.title = 'Notifications';
  btn.setAttribute('aria-label', 'Notifications');
  btn.setAttribute('aria-expanded', 'false');
  btn.style.cssText = `${btnStyle} position:relative;`;
  btn.className = 'flex items-center justify-center rounded-md text-white/80 transition-colors hover:bg-white/15 hover:text-[#F5C542]';

  const pop = document.createElement('div');
  pop.className = 'fixed right-3 z-[9999] hidden w-[26rem] max-w-[94vw] overflow-hidden rounded-2xl border border-border bg-surface text-ink shadow-modal';
  pop.style.top = 'calc(var(--topbar-height, 36px) + 6px)';
  document.body.appendChild(pop);

  let open = false;
  const setOpen = (v) => {
    open = v;
    btn.setAttribute('aria-expanded', String(v));
    pop.classList.toggle('hidden', !v);
    if (v) draw();
  };

  function draw() {
    const list = getNotifications();
    pop.innerHTML = `
      <div class="flex items-center justify-between border-b border-border px-4 py-3">
        <div><p class="font-display text-base font-extrabold text-ink">Notifications</p><p class="text-xs text-ink-secondary">${list.length ? `${list.length} to do` : 'Nothing to do'}</p></div>
        <button type="button" data-close class="flex h-8 w-8 items-center justify-center rounded-lg border border-border hover:border-accent hover:text-accent" aria-label="Close"><span class="h-4 w-4">${iconMarkup('close')}</span></button>
      </div>
      <div class="max-h-[60vh] overflow-y-auto p-2">
        ${list.length ? list.map((n, i) => `
          <button type="button" data-i="${i}" class="flex w-full items-start gap-3 rounded-xl px-3 py-3 text-left hover:bg-accent/10">
            <span class="mt-1 h-2.5 w-2.5 flex-shrink-0 rounded-full ${n.level === 'important' ? 'bg-warning' : 'bg-info'}"></span>
            <span class="min-w-0 flex-1"><span class="block text-sm font-bold text-ink">${esc(n.title)}</span><span class="block text-xs text-ink-secondary">${esc(n.hint)}</span></span>
            <span class="mt-0.5 h-4 w-4 flex-shrink-0 text-ink-muted">${iconMarkup('chevronRight')}</span>
          </button>`).join('')
          : '<p class="px-4 py-10 text-center text-sm text-ink-secondary">All clear. Nothing to do.</p>'}
      </div>`;
    pop.querySelector('[data-close]').addEventListener('click', () => setOpen(false));
    pop.querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => { setOpen(false); onAct(list[Number(b.dataset.i)]); }));
  }

  function paintBadge() {
    const n = getNotifications().length;
    btn.innerHTML = `<span class="h-full w-full">${iconMarkup('bell')}</span>${n ? `<span class="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#F5C542] px-1 text-[10px] font-extrabold leading-none text-black">${n > 9 ? '9+' : n}</span>` : ''}`;
    if (open) draw();
  }

  btn.addEventListener('click', (e) => { e.stopPropagation(); setOpen(!open); });
  document.addEventListener('click', (e) => { if (open && !pop.contains(e.target) && !btn.contains(e.target)) setOpen(false); });
  subscribeNotifications(paintBadge);
  paintBadge();
  return { el: btn, open: () => setOpen(true), close: () => setOpen(false) };
}
