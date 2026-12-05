'use strict';

import { posApi } from './posApi.js';
import { shellStore } from './state.js';
import { getModule } from './modules.js';
import { iconMarkup } from './icons.js';
import { getGatekeeperUnlockRemainingMs, lockGatekeeperNow } from './gatekeeper.js';
import { toaster } from './toast.js';
import { createNotificationBell } from './notificationBell.js';
import {
  getPrefs,
  getSlidersForRoute,
  routeTitle,
  setDockIconSize,
  setTopBarHeight,
  setPagePref,
  resetPagePrefs,
  resetAllPrefs,
  setDefaultUiSize,
  toggleThemeMode,
  toggleDockHidden,
  subscribeUiPrefs,
} from './uiPrefs.js';

const SUN_SVG = `<svg viewBox="0 0 24 24" class="h-full w-full" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`;
const MOON_SVG = `<svg viewBox="0 0 24 24" class="h-full w-full" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
const DOCK_SVG = `<svg viewBox="0 0 24 24" class="h-full w-full" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="9" y1="4" x2="9" y2="20"/></svg>`;

/**
 * Slim global top bar:
 *   [dock toggle + restaurant name]   [date]   [time + theme toggle + customize]
 */
export function createTopBar({ onNavigate, onVoice, onNotificationAction } = {}) {
  const el = document.createElement('header');
  el.className = 'flex w-full flex-shrink-0 select-none items-center border-b border-white/10 bg-[#111111] px-4 font-medium text-[#F5F5F5]';
  el.style.height = 'var(--topbar-height, 36px)';
  el.style.fontSize = 'calc(13px * var(--topbar-scale, 1))';
  const btnStyle = 'width: calc(24px * var(--topbar-scale, 1)); height: calc(24px * var(--topbar-scale, 1)); padding: calc(4px * var(--topbar-scale, 1));';
  el.innerHTML = `
    <div class="flex min-w-0 flex-1 items-center gap-2">
      <button type="button" id="tb-dock-toggle" title="Show / Hide Dock" aria-label="Show or hide navigation dock"
        style="${btnStyle}"
        class="hidden flex-shrink-0 items-center justify-center rounded-md text-white/80 transition-colors hover:bg-white/15 hover:text-[#F5C542]">
        ${DOCK_SVG}
      </button>
      <div id="tb-left" class="min-w-0 truncate text-white/75"></div>
    </div>
    <div class="flex flex-shrink-0 items-center justify-center gap-2">
      <span id="tb-date" class="font-nums"></span>
    </div>
    <div class="flex min-w-0 flex-1 items-center justify-end gap-2">
      <button type="button" id="tb-lock-now" title="Temporary unlock active — click to lock Admin area now"
        style="font-size: calc(11px * var(--topbar-scale, 1)); padding: calc(2px * var(--topbar-scale, 1)) calc(8px * var(--topbar-scale, 1));"
        class="hidden items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 font-semibold text-emerald-400 transition-colors hover:bg-emerald-500/25">
      </button>
      <button type="button" id="tb-calc-btn" title="Quick Calculator (F10)" aria-label="Open Calculator"
        style="${btnStyle}"
        class="flex items-center justify-center rounded-md text-white/80 transition-colors hover:bg-white/15 hover:text-[#F5C542]">
        <span class="h-full w-full">${iconMarkup('calculator')}</span>
      </button>
      <span id="tb-bell-slot" class="flex items-center"></span>
      <span id="tb-time" class="font-nums"></span>
      <button type="button" id="tb-ai-btn" title="SmartKode AI Assistant" aria-label="Open SmartKode AI Assistant"
        style="${btnStyle}"
        class="flex items-center justify-center rounded-md text-[#F5C542] transition-colors hover:bg-white/15">
        <span class="h-full w-full">${iconMarkup('sparkles')}</span>
      </button>
      <button type="button" id="tb-voice-btn" title="Voice Assistant (Alt+V)" aria-label="Open Voice Assistant (Alt+V)"
        style="${btnStyle}"
        class="flex items-center justify-center rounded-md border border-transparent text-white/80 transition-colors hover:border-white/15 hover:bg-white/15 hover:text-[#F5C542]">
        <span class="h-full w-full">${iconMarkup('mic')}</span>
      </button>
      <button type="button" id="tb-theme-toggle" title="Switch Light / Dark theme" aria-label="Toggle Light or Dark theme"
        style="${btnStyle}"
        class="flex items-center justify-center rounded-md text-white/80 transition-colors hover:bg-white/15 hover:text-[#F5C542]">
      </button>
      <button type="button" id="tb-customize-btn" title="Customize sizes"
        aria-expanded="false" aria-label="Customize view sizes"
        style="${btnStyle}"
        class="flex items-center justify-center rounded-md text-white/80 transition-colors hover:bg-white/15 hover:text-[#F5C542]">
        <svg viewBox="0 0 24 24" class="h-full w-full" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line x1="4" y1="7" x2="20" y2="7" />
          <circle cx="9" cy="7" r="2" fill="currentColor" />
          <line x1="4" y1="12" x2="20" y2="12" />
          <circle cx="15" cy="12" r="2" fill="currentColor" />
          <line x1="4" y1="17" x2="20" y2="17" />
          <circle cx="10" cy="17" r="2" fill="currentColor" />
        </svg>
      </button>
    </div>
  `;

  const bell = createNotificationBell({ btnStyle, onAct: (n) => onNotificationAction?.(n) });
  el.querySelector('#tb-bell-slot').appendChild(bell.el);

  const left = el.querySelector('#tb-left');
  const dateEl = el.querySelector('#tb-date');
  const timeEl = el.querySelector('#tb-time');
  const dockToggleBtn = el.querySelector('#tb-dock-toggle');
  const lockNowBtn = el.querySelector('#tb-lock-now');
  const calcBtn = el.querySelector('#tb-calc-btn');
  const aiBtn = el.querySelector('#tb-ai-btn');
  const voiceBtn = el.querySelector('#tb-voice-btn');
  const themeToggleBtn = el.querySelector('#tb-theme-toggle');

  aiBtn?.addEventListener('click', () => {
    try { sessionStorage.setItem('smartkode_ai_open_tab', 'assistant'); } catch {}
    onNavigate?.('smartkode-ai');
  });
  voiceBtn?.addEventListener('click', () => {
    onVoice?.();
  });
  const customizeBtn = el.querySelector('#tb-customize-btn');

  function syncLockPill() {
    const remMs = getGatekeeperUnlockRemainingMs();
    if (remMs > 0) {
      const mins = Math.ceil(remMs / 60000);
      lockNowBtn.textContent = `🔓 ${mins}m · Lock`;
      lockNowBtn.classList.remove('hidden');
      lockNowBtn.classList.add('inline-flex');
    } else {
      lockNowBtn.classList.add('hidden');
      lockNowBtn.classList.remove('inline-flex');
    }
  }

  lockNowBtn.addEventListener('click', () => {
    lockGatekeeperNow();
    toaster.show('Admin lock re-enabled.', { duration: 1800 });
  });
  window.addEventListener('pos:gk-lock-changed', syncLockPill);

  function syncTopControls() {
    const prefs = getPrefs();
    const route = shellStore.get().route;
    const isDash = route === 'dashboard';
    dockToggleBtn.classList.toggle('hidden', isDash);
    dockToggleBtn.classList.toggle('flex', !isDash);
    dockToggleBtn.setAttribute('aria-pressed', String(!prefs.dockHidden));
    dockToggleBtn.classList.toggle('text-[#F5C542]', !prefs.dockHidden);

    const isDark = prefs.themeMode === 'dark';
    themeToggleBtn.innerHTML = isDark ? SUN_SVG : MOON_SVG;
    themeToggleBtn.title = isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode';
    syncLockPill();
  }

  dockToggleBtn.addEventListener('click', () => {
    toggleDockHidden();
  });

  themeToggleBtn.addEventListener('click', () => {
    toggleThemeMode();
  });

  // Centered calculator modal with blurred backdrop
  const calcPopover = document.createElement('div');
  calcPopover.id = 'tb-calc-popover';
  calcPopover.className = 'fixed inset-0 z-[9999] hidden items-center justify-center p-4';
  document.body.appendChild(calcPopover);

  let calcOpen = false;
  let calcExpr = '';

  function evalCalc(expr) {
    const clean = String(expr || '')
      .replace(/×/g, '*')
      .replace(/÷/g, '/')
      .replace(/[^0-9+\-*/.%() ]/g, '');
    if (!clean.trim()) return '';
    try {
      // Safe arithmetic-only evaluation after strict character whitelist
      const res = Function(`"use strict"; return (${clean})`)();
      if (typeof res === 'number' && Number.isFinite(res)) {
        return String(+res.toFixed(4));
      }
      return 'Error';
    } catch {
      return 'Error';
    }
  }

  function renderCalc() {
    calcPopover.innerHTML = `
      <div class="calc-scrim fixed inset-0 bg-black/65 backdrop-blur-md"></div>
      <div class="modal-pop relative z-10 w-full max-w-sm rounded-2xl border border-border bg-surface p-5 text-ink shadow-modal">
        <div class="mb-3 flex items-center justify-between">
          <div class="flex items-center gap-2">
            <span class="flex h-7 w-7 items-center justify-center rounded-lg bg-accent/15 text-accent">
              <span class="h-4 w-4">${iconMarkup('calculator')}</span>
            </span>
            <span class="font-display text-base font-bold text-ink">Quick Calculator</span>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" id="calc-copy" class="rounded-lg border border-border px-2.5 py-1 text-xs font-semibold text-ink-secondary hover:border-accent hover:text-accent">Copy</button>
            <button type="button" id="calc-close" class="rounded-lg p-1 text-ink-muted hover:text-ink">
              <span class="block h-4 w-4">${iconMarkup('close')}</span>
            </button>
          </div>
        </div>
        <div class="mb-3.5 rounded-xl border border-border bg-surface-raised px-4 py-3.5 text-right font-nums text-3xl font-extrabold text-ink">
          <span id="calc-disp">${calcExpr || '0'}</span>
        </div>
        <div class="grid grid-cols-4 gap-2">
          ${['C', '⌫', '%', '÷', '7', '8', '9', '×', '4', '5', '6', '-', '1', '2', '3', '+', '0', '00', '.', '=']
            .map((k) => {
              const isEq = k === '=';
              const isOp = ['C', '⌫', '%', '÷', '×', '-', '+'].includes(k);
              return `<button type="button" data-ck="${k}"
                class="flex h-12 items-center justify-center rounded-xl border font-nums text-base font-bold transition-colors ${
                  isEq
                    ? 'border-accent bg-accent text-accent-ink hover:bg-accent-hover'
                    : isOp
                      ? 'border-border bg-surface-elevated text-accent hover:border-accent/50'
                      : 'border-border bg-surface-raised text-ink hover:border-accent/40'
                }">${k}</button>`;
            })
            .join('')}
        </div>
      </div>`;

    calcPopover.querySelector('.calc-scrim')?.addEventListener('click', () => setCalcOpen(false));
    calcPopover.querySelector('#calc-close')?.addEventListener('click', () => setCalcOpen(false));
    calcPopover.querySelectorAll('[data-ck]').forEach((b) => {
      b.addEventListener('click', () => pressCalcKey(b.dataset.ck));
    });
    calcPopover.querySelector('#calc-copy')?.addEventListener('click', () => {
      const txt = calcExpr || '0';
      navigator.clipboard?.writeText(txt).catch(() => {});
      toaster.success(`Copied ${txt}`);
    });
  }

  function pressCalcKey(k) {
    if (k === 'C') calcExpr = '';
    else if (k === '⌫') calcExpr = calcExpr.slice(0, -1);
    else if (k === '=') calcExpr = evalCalc(calcExpr);
    else if (k === '%') {
      const val = Number(evalCalc(calcExpr));
      if (Number.isFinite(val)) calcExpr = String(+(val / 100).toFixed(4));
    } else {
      if (calcExpr === 'Error') calcExpr = '';
      calcExpr += k;
    }
    const disp = calcPopover.querySelector('#calc-disp');
    if (disp) disp.textContent = calcExpr || '0';
  }

  function setCalcOpen(open) {
    calcOpen = open;
    calcBtn.classList.toggle('bg-white/20', open);
    calcBtn.classList.toggle('text-[#F5C542]', open);
    if (open) {
      if (popoverOpen) setPopoverOpen(false);
      renderCalc();
      calcPopover.classList.remove('hidden');
      calcPopover.classList.add('flex');
    } else {
      calcPopover.classList.add('hidden');
      calcPopover.classList.remove('flex');
    }
  }

  calcBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setCalcOpen(!calcOpen);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'F10') {
      e.preventDefault();
      setCalcOpen(!calcOpen);
      return;
    }
    if (!calcOpen) return;
    if (e.key === 'Escape') {
      setCalcOpen(false);
    } else if (e.key === 'Enter' || e.key === '=') {
      e.preventDefault();
      pressCalcKey('=');
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      pressCalcKey('⌫');
    } else if (e.key === 'c' || e.key === 'C') {
      pressCalcKey('C');
    } else if (/^[0-9.+\-*/%]$/.test(e.key)) {
      e.preventDefault();
      pressCalcKey(e.key === '*' ? '×' : e.key === '/' ? '÷' : e.key);
    }
  });

  // Floating customization popover attached to body so it is never clipped
  const popover = document.createElement('div');
  popover.id = 'ui-customize-popover';
  popover.className =
    'fixed right-3 z-[9999] hidden w-72 origin-top-right rounded-2xl border border-border bg-surface p-4 text-ink shadow-modal transition-all duration-150';
  popover.style.top = 'calc(var(--topbar-height, 36px) + 6px)';
  document.body.appendChild(popover);

  let popoverOpen = false;

  function renderPopover() {
    const route = shellStore.get().route;
    const sliders = getSlidersForRoute(route);
    const prefs = getPrefs();
    popover.innerHTML = `
      <div class="mb-3 flex items-center justify-between border-b border-border pb-2.5">
        <div>
          <p class="font-display text-sm font-bold text-ink">Customize View</p>
          <p class="text-[11px] font-medium text-ink-muted">${routeTitle(route)} &middot; Base: ${prefs.defaultUiSize}</p>
        </div>
        <button type="button" id="ui-reset-page" class="rounded-lg border border-border px-2.5 py-1 text-[11px] font-semibold text-ink-secondary transition-colors hover:border-accent hover:text-accent">
          Reset Page
        </button>
      </div>
      <div class="mb-3.5">
        <p class="mb-1.5 text-xs font-semibold text-ink-secondary">Size · Saiz</p>
        <div class="grid grid-cols-3 gap-1.5">
          ${[['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']].map(([k, l]) => `<button type="button" data-size="${k}" class="rounded-lg border px-2 py-1.5 text-xs font-bold transition-colors ${prefs.defaultUiSize === k ? 'border-accent bg-accent text-accent-ink' : 'border-border bg-surface-raised text-ink hover:border-accent'}">${l}</button>`).join('')}
        </div>
      </div>
      <div class="flex flex-col gap-3.5">
        ${sliders
          .map(
            (s) => `
          <label class="flex flex-col gap-1">
            <div class="flex items-center justify-between text-xs">
              <span class="font-semibold text-ink-secondary">${s.label}</span>
              <span data-val-for="${s.key}" class="font-nums font-bold text-accent">${s.value}${s.unit}</span>
            </div>
            <input type="range" data-slider-key="${s.key}" data-slider-scope="${s.scope}" data-slider-unit="${s.unit}"
              min="${s.min}" max="${s.max}" step="${s.step}" value="${s.value}"
              class="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-surface-raised accent-accent" />
          </label>`
          )
          .join('')}
      </div>
      <div class="mt-3.5 flex items-center justify-between border-t border-border pt-2.5">
        <span class="text-[11px] text-ink-muted">Saved automatically</span>
        <button type="button" id="ui-reset-all" class="text-[11px] font-semibold text-ink-muted transition-colors hover:text-accent">
          Reset All
        </button>
      </div>
    `;

    popover.querySelectorAll('[data-size]').forEach((b) => b.addEventListener('click', () => {
      setDefaultUiSize(b.dataset.size);
      renderPopover();
    }));

    popover.querySelectorAll('input[type="range"]').forEach((input) => {
      input.addEventListener('input', () => {
        const { sliderKey, sliderScope, sliderUnit } = input.dataset;
        const val = Number(input.value);
        const valEl = popover.querySelector(`[data-val-for="${sliderKey}"]`);
        if (valEl) valEl.textContent = `${val}${sliderUnit}`;
        if (sliderScope === 'global' && sliderKey === 'dockIconSize') {
          setDockIconSize(val);
        } else if (sliderScope === 'global' && sliderKey === 'topBarHeight') {
          setTopBarHeight(val);
        } else {
          setPagePref(shellStore.get().route, sliderKey, val);
        }
      });
    });

    popover.querySelector('#ui-reset-page')?.addEventListener('click', () => {
      resetPagePrefs(shellStore.get().route);
      renderPopover();
    });

    popover.querySelector('#ui-reset-all')?.addEventListener('click', () => {
      resetAllPrefs();
      renderPopover();
    });
  }

  function setPopoverOpen(open) {
    popoverOpen = open;
    customizeBtn.setAttribute('aria-expanded', String(open));
    customizeBtn.classList.toggle('bg-white/20', open);
    customizeBtn.classList.toggle('text-[#F5C542]', open);
    if (open) {
      renderPopover();
      popover.classList.remove('hidden');
    } else {
      popover.classList.add('hidden');
    }
  }

  customizeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setPopoverOpen(!popoverOpen);
  });

  document.addEventListener('click', (e) => {
    if (!popoverOpen) return;
    if (!popover.contains(e.target) && !customizeBtn.contains(e.target)) {
      setPopoverOpen(false);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && popoverOpen) setPopoverOpen(false);
  });

  function paint() {
    const now = new Date();
    dateEl.textContent = now.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    timeEl.textContent = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    syncLockPill();
  }

  let timer = null;
  function schedule() {
    paint();
    timer = setTimeout(schedule, 60000 - (Date.now() % 60000) + 50);
  }
  schedule();

  async function refreshName() {
    try {
      const s = await posApi.settings.getAll();
      left.textContent = s.restaurant_name || '';
    } catch {
      // the bar is decoration: never let it break the app
    }
  }
  refreshName();
  syncTopControls();

  const unsubPrefs = subscribeUiPrefs(() => {
    syncTopControls();
    if (popoverOpen) renderPopover();
  });

  let lastRoute = shellStore.get().route;
  shellStore.subscribe((state) => {
    if (state.route !== lastRoute) {
      lastRoute = state.route;
      refreshName();
      syncTopControls();
      if (popoverOpen) renderPopover();
    }
  });

  return {
    el,
    destroy: () => {
      clearTimeout(timer);
      unsubPrefs();
      window.removeEventListener('pos:gk-lock-changed', syncLockPill);
      popover.remove();
      calcPopover.remove();
    },
  };
}
