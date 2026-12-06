'use strict';

import { MODULES } from './modules.js';
import { iconMarkup } from './icons.js';
import { attachRippleAll } from './ripple.js';
import { posApi } from './posApi.js';
import { moduleText } from './lang.js';

// One fitting icon per dashboard box (shown big, top right).
const DASH_ICON = {
  'new-order': 'cart',
  'menu-setup': 'utensils',
  'order-history': 'history',
  customers: 'users',
  business: 'banknote',
  accounts: 'bank',
  'whatsapp-deals': 'whatsapp',
  settings: 'settings',
};

/** Every dashboard box is yellow. Big icon top right, name + hint bottom left. No decoration lines. */
function moduleCard(mod) {
  const icon = DASH_ICON[mod.id] || mod.icon;
  const lock = mod.secured
    ? `<span class="absolute -bottom-1 -left-1 flex h-5 w-5 items-center justify-center rounded-full bg-accent text-accent-ink ring-2 ring-accent-ink" title="PIN / Lock Protected"><span class="h-3 w-3">${iconMarkup('lock')}</span></span>`
    : '';
  return `
    <button
      type="button"
      data-module-id="${mod.id}"
      class="module-card ripple-host group relative flex min-h-[164px] flex-col justify-between gap-4 overflow-hidden rounded-2xl bg-accent p-5 text-left text-accent-ink shadow-card
             transition-all duration-200 ease-ubuntu hover:-translate-y-0.5 hover:bg-accent-hover hover:shadow-card-hover active:translate-y-0
             focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
    >
      <span class="absolute right-4 top-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-ink text-accent shadow-sm transition-transform duration-200 group-hover:scale-110">
        <span class="h-7 w-7">${iconMarkup(icon)}</span>
        ${lock}
      </span>
      <span></span>
      <span class="relative z-10 block">
        <span class="block font-display text-2xl font-extrabold leading-tight tracking-tight text-accent-ink">${moduleText(mod)}</span>
        <span class="mt-1 block text-xs font-medium leading-snug text-accent-ink/60">${moduleText(mod, { subtitle: true })}</span>
      </span>
    </button>
  `;
}

export function renderDashboard({ onNavigate }) {
  const cashierModules = MODULES.filter((m) => m.block === 'cashier');
  // Dashboard "Admin" section: the simple Cash & Sales page + the rest of the secured tools.
  const adminModules = MODULES.filter((m) => ['business', 'accounts', 'customers', 'whatsapp-deals', 'settings'].includes(m.id));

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
