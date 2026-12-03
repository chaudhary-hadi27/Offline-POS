'use strict';

import { MODULES } from './modules.js';
import { iconMarkup } from './icons.js';
import { attachRippleAll } from './ripple.js';
import { posApi } from './posApi.js';
import { t } from './lang.js';
import { cardDecorSvg } from '../modules/shared/bentoCard.js';

function moduleCard(mod) {
  const isHero = mod.id === 'new-order';

  if (isHero) {
    return `
      <button
        type="button"
        data-module-id="${mod.id}"
        class="module-card ripple-host group relative flex min-h-[146px] flex-col justify-between gap-4 overflow-hidden rounded-2xl border border-accent-hover/40
               bg-accent p-5 text-left text-accent-ink shadow-card transition-all duration-200 ease-ubuntu
               hover:-translate-y-0.5 hover:bg-accent-hover hover:shadow-card-hover active:translate-y-0
               focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
      >
        ${cardDecorSvg(mod.id)}
        <div class="relative z-10 flex w-full items-start justify-between gap-3">
          <span class="flex h-10 w-10 items-center justify-center rounded-xl bg-accent-ink text-accent shadow-sm transition-transform duration-200 group-hover:scale-105">
            <span class="h-5 w-5">${iconMarkup(mod.icon)}</span>
          </span>
          <span class="flex items-center gap-1 rounded-full bg-accent-ink/15 px-2.5 py-0.5 text-[11px] font-bold text-accent-ink">
            Active
          </span>
        </div>
        <div class="relative z-10">
          <span class="block font-display text-base font-extrabold text-accent-ink">${t(mod.id) || mod.title}</span>
          <span class="mt-0.5 block text-xs font-semibold text-accent-ink/80">${t(mod.id + '_sub') || mod.subtitle}</span>
        </div>
      </button>
    `;
  }

  const lockBadge = mod.secured
    ? `<span class="flex h-5 w-5 items-center justify-center rounded-full bg-accent/15 text-accent" title="PIN / Lock Protected">
         <span class="h-3 w-3">${iconMarkup('lock')}</span>
       </span>`
    : '';

  return `
    <button
      type="button"
      data-module-id="${mod.id}"
      class="module-card ripple-host group relative flex min-h-[146px] flex-col justify-between gap-4 overflow-hidden rounded-2xl border border-border
             bg-surface p-5 text-left shadow-card transition-all duration-200 ease-ubuntu
             hover:-translate-y-0.5 hover:border-accent/60 hover:bg-surface-elevated hover:shadow-card-hover active:translate-y-0
             focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
    >
      ${cardDecorSvg(mod.id)}
      <div class="relative z-10 flex w-full items-start justify-between gap-3">
        <span class="flex h-10 w-10 items-center justify-center rounded-xl bg-surface-raised text-accent ring-1 ring-border transition-colors group-hover:bg-accent group-hover:text-accent-ink group-hover:ring-accent">
          <span class="h-5 w-5">${iconMarkup(mod.icon)}</span>
        </span>
        <div class="flex items-center gap-1.5">
          ${lockBadge}
          <span class="h-4 w-4 text-ink-muted transition-transform group-hover:translate-x-0.5 group-hover:text-accent">${iconMarkup('chevronRight')}</span>
        </div>
      </div>
      <div class="relative z-10">
        <span class="block font-display text-[15px] font-bold text-ink">${t(mod.id) || mod.title}</span>
        <span class="mt-0.5 block text-xs text-ink-secondary">${t(mod.id + '_sub') || mod.subtitle}</span>
      </div>
    </button>
  `;
}

export function renderDashboard({ onNavigate }) {
  const cashierModules = MODULES.filter((m) => m.block === 'cashier');
  const adminHubCard = {
    id: 'admin-hub',
    title: 'Admin Management',
    subtitle: 'Reports, Cash, Expenses, Stock & Customers',
    icon: 'lock',
    secured: true,
  };
  const adminModules = [
    adminHubCard,
    ...MODULES.filter((m) => m.id === 'whatsapp-deals' || m.id === 'settings'),
  ];

  const el = document.createElement('div');
  el.className = 'h-full w-full overflow-y-auto bg-surface-main px-8 py-8 md:px-12';
  el.innerHTML = `
    <header class="mb-8 flex flex-wrap items-center justify-between gap-4">
      <div>
        <p class="text-xs font-medium uppercase tracking-wider text-ink-muted">Dashboard</p>
        <h1 id="restaurant-name" class="font-display text-2xl font-bold text-ink">Restaurant POS</h1>
      </div>
      <div class="flex items-center gap-3">
        <button type="button" id="open-smartkode-ai-btn" title="SmartKode AI"
          class="ripple-host flex items-center gap-2 rounded-xl border border-accent/35 bg-accent/10 px-3.5 py-2 text-sm font-semibold text-accent transition-colors hover:bg-accent hover:text-accent-ink">
          <span class="h-4 w-4">${iconMarkup('sparkles')}</span>
          <span>SmartKode AI</span>
        </button>
        <button type="button" id="open-palette-btn"
          class="ripple-host flex items-center gap-2 rounded-xl border border-border bg-surface-raised px-3.5 py-2 text-sm text-ink-secondary transition-colors hover:border-accent/40 hover:text-accent">
          <span class="h-4 w-4">${iconMarkup('search')}</span>
          Search modules
          <span class="ml-2 rounded-md border border-border bg-surface px-1.5 py-0.5 text-[11px] font-medium text-ink-muted">Ctrl K</span>
        </button>
      </div>
    </header>

    <section class="mb-10">
      <div class="mb-3 flex items-center gap-2">
        <h2 class="font-display text-sm font-bold uppercase tracking-wide text-ink-secondary">Cashier</h2>
        <span class="h-px flex-1 bg-border"></span>
      </div>
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        ${cashierModules.map(moduleCard).join('')}
      </div>
    </section>

    <section class="rounded-2xl border border-border bg-surface-raised p-5">
      <div class="mb-3 flex items-center gap-2">
        <span class="h-4 w-4 text-accent">${iconMarkup('lock')}</span>
        <h2 class="font-display text-sm font-bold uppercase tracking-wide text-ink-secondary">Admin &middot; Secured</h2>
        <span class="h-px flex-1 bg-border"></span>
      </div>
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        ${adminModules.map(moduleCard).join('')}
      </div>
    </section>
  `;

  el.querySelectorAll('[data-module-id]').forEach((card) => {
    card.addEventListener('click', () => onNavigate(card.dataset.moduleId));
  });
  el.querySelector('#open-smartkode-ai-btn')?.addEventListener('click', () => {
    try { sessionStorage.setItem('smartkode_ai_open_tab', 'assistant'); } catch {}
    onNavigate('smartkode-ai');
  });
  el.querySelector('#open-palette-btn').addEventListener('click', () => onNavigate('__open-palette__'));
  attachRippleAll(el, '.ripple-host');

  posApi.settings
    .getAll()
    .then((settings) => {
      const nameEl = el.querySelector('#restaurant-name');
      if (nameEl && settings?.restaurant_name) nameEl.textContent = settings.restaurant_name;
    })
    .catch((err) => console.error('[dashboard] failed to load header data', err));

  return el;
}
