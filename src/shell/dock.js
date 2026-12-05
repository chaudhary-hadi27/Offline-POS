'use strict';

import { iconMarkup, coloredDockIconMarkup } from './icons.js';
import { attachRipple } from './ripple.js';
import { getPrefs, subscribeUiPrefs, UI_SIZE_MULTIPLIER } from './uiPrefs.js';
import { getDockModules } from './dockPrefs.js';
import { t, moduleText } from './lang.js';

const COLLAPSED_WIDTH = '0px';

/**
 * Left dock: large coloured icons with the page NAME written under each one,
 * so nobody has to hover or guess. Fixed list, fixed order (see dockPrefs.js).
 * The icon size slider in Settings still works - the dock scales with it.
 */
export function createDock({ onNavigate }) {
  let visible = false;
  let currentRoute = 'dashboard';

  // Default dock icon is ~38px; the labelled dock draws it ~1.35x bigger at Large (the approved size),
  // and follows Small / Medium / Large.
  const iconPx = () => Math.round((getPrefs().dockIconSize || 38) * 1.35 * ((UI_SIZE_MULTIPLIER[getPrefs().defaultUiSize] || 1.1) / 1.1));
  const expandedWidth = () => `${iconPx() + 52}px`;

  const el = document.createElement('nav');
  el.setAttribute('aria-label', 'Pages');
  el.className =
    'dock relative flex h-full flex-shrink-0 flex-col items-center overflow-hidden border-r border-border bg-surface-sidebar py-3 transition-colors';
  el.style.width = COLLAPSED_WIDTH;

  const listWrap = document.createElement('div');
  listWrap.className = 'flex w-full flex-1 flex-col items-center gap-1 overflow-y-auto overflow-x-hidden px-1.5';
  el.appendChild(listWrap);

  const buttons = new Map();

  function makeButton({ id, label, icon, secured }) {
    const size = iconPx();
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.dockModuleId = id;
    btn.setAttribute('aria-label', label);
    btn.className =
      'dock-item ripple-host relative flex w-full flex-shrink-0 flex-col items-center gap-1 rounded-2xl px-1 py-2 transition-all hover:bg-accent/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';
    btn.innerHTML = `
      <span class="relative flex items-center justify-center">
        ${coloredDockIconMarkup(icon, size)}
        ${
          secured
            ? `<span class="absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-surface-sidebar text-accent ring-1 ring-border">
                 <span class="h-2.5 w-2.5">${iconMarkup('lockSolid')}</span>
               </span>`
            : ''
        }
      </span>
      <span class="dock-label w-full text-center text-[12px] font-bold leading-tight text-ink-secondary">${label}</span>
    `;
    btn.addEventListener('click', () => onNavigate(id));
    attachRipple(btn);
    buttons.set(id, btn);
    return btn;
  }

  function applyActiveStyles() {
    buttons.forEach((btn, id) => {
      const active = id === currentRoute;
      btn.classList.toggle('bg-accent/15', active);
      btn.classList.toggle('ring-2', active);
      btn.classList.toggle('ring-accent', active);
      btn.querySelector('.dock-label')?.classList.toggle('text-ink', active);
      btn.querySelector('.dock-label')?.classList.toggle('text-ink-secondary', !active);
    });
  }

  function renderDock() {
    listWrap.innerHTML = '';
    buttons.clear();

    listWrap.appendChild(makeButton({ id: 'dashboard', label: t('home'), icon: 'home', secured: false }));
    const divider = document.createElement('span');
    divider.className = 'my-1 h-px w-10 flex-shrink-0 bg-border';
    listWrap.appendChild(divider);

    getDockModules().forEach((mod) => {
      listWrap.appendChild(
        makeButton({ id: mod.id, label: moduleText(mod), icon: mod.icon, secured: !!mod.secured })
      );
    });
    applyActiveStyles();
    if (visible) el.style.width = getPrefs().dockHidden ? COLLAPSED_WIDTH : expandedWidth();
  }

  renderDock();

  let lastSize = getPrefs().dockIconSize;
  let lastSizeName = getPrefs().defaultUiSize;
  subscribeUiPrefs((next) => {
    if (next.dockIconSize !== lastSize || next.defaultUiSize !== lastSizeName) {
      lastSize = next.dockIconSize;
      lastSizeName = next.defaultUiSize;
      renderDock();
    }
    if (visible) el.style.width = next.dockHidden ? COLLAPSED_WIDTH : expandedWidth();
  });

  function setActive(routeId) {
    currentRoute = routeId;
    applyActiveStyles();
  }

  function show() {
    if (visible) return;
    visible = true;
    renderDock();
    requestAnimationFrame(() => {
      el.style.width = getPrefs().dockHidden ? COLLAPSED_WIDTH : expandedWidth();
    });
  }

  function hide() {
    if (!visible) return;
    visible = false;
    el.style.width = COLLAPSED_WIDTH;
  }

  return { el, setActive, show, hide };
}
