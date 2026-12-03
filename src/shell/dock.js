'use strict';

import { iconMarkup, coloredDockIconMarkup } from './icons.js';
import { attachRipple } from './ripple.js';
import { getPrefs, toggleDockHidden, subscribeUiPrefs } from './uiPrefs.js';
import { toaster } from './toast.js';
import {
  getDockModules,
  isPinnedToDock,
  pinToDock,
  unpinFromDock,
  reorderDock,
  subscribeDockPrefs,
  ADMIN_HUB_CHILD_IDS,
} from './dockPrefs.js';
import { t } from './lang.js';

const COLLAPSED_WIDTH = '0px';

export function createDock({ onNavigate }) {
  let iconSize = getPrefs().dockIconSize || 38;
  let visible = false;
  let currentRoute = 'dashboard';
  const expandedWidth = () => `${Math.max(66, Math.round(iconSize * 1.75))}px`;

  const el = document.createElement('nav');
  el.setAttribute('aria-label', 'Module dock');
  el.className =
    'dock relative flex h-full flex-shrink-0 flex-col items-center overflow-hidden border-r border-border bg-surface-sidebar py-3 transition-colors';
  el.style.width = COLLAPSED_WIDTH;

  const tip = document.createElement('div');
  tip.className =
    'pointer-events-none fixed z-[9999] hidden whitespace-nowrap rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs font-semibold text-ink shadow-modal';
  document.body.appendChild(tip);
  const hideTip = () => tip.classList.add('hidden');

  function bindTip(btn, text) {
    btn.setAttribute('aria-label', text);
    btn.addEventListener('mouseenter', () => {
      const r = btn.getBoundingClientRect();
      tip.textContent = text;
      tip.style.left = `${r.right + 10}px`;
      tip.style.top = `${r.top + r.height / 2}px`;
      tip.style.transform = 'translateY(-50%)';
      tip.classList.remove('hidden');
    });
    btn.addEventListener('mouseleave', hideTip);
    btn.addEventListener('click', hideTip);
  }

  const listWrap = document.createElement('div');
  listWrap.className = 'flex w-full flex-1 flex-col items-center gap-1.5 overflow-y-auto px-1';
  el.appendChild(listWrap);

  const homeBtn = document.createElement('button');
  homeBtn.type = 'button';
  bindTip(homeBtn, 'Dashboard');
  homeBtn.className =
    'ripple-host mb-1 flex flex-shrink-0 items-center justify-center rounded-xl transition-all hover:scale-105 hover:bg-accent/10';
  homeBtn.addEventListener('click', () => onNavigate('dashboard'));
  attachRipple(homeBtn);
  listWrap.appendChild(homeBtn);

  const divider = document.createElement('span');
  divider.className = 'mb-1 h-px w-8 flex-shrink-0 bg-border';
  listWrap.appendChild(divider);

  const modulesContainer = document.createElement('div');
  modulesContainer.className = 'flex w-full flex-col items-center';
  modulesContainer.style.gap = 'calc(6px * var(--dock-scale, 1))';
  listWrap.appendChild(modulesContainer);

  const collapseBtn = document.createElement('button');
  collapseBtn.type = 'button';
  bindTip(collapseBtn, 'Hide Dock');
  collapseBtn.className =
    'mt-2 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-ink-muted transition-colors hover:border-accent hover:text-accent';
  collapseBtn.innerHTML = `<span class="h-4 w-4" style="transform: rotate(180deg);">${iconMarkup('chevronRight')}</span>`;
  collapseBtn.addEventListener('click', () => toggleDockHidden());
  el.appendChild(collapseBtn);

  const buttons = new Map();

  // Allow dropping an Admin Hub card anywhere onto the dock list
  listWrap.addEventListener('dragover', (e) => {
    if (e.dataTransfer.types.includes('text/x-pos-pin')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      el.classList.add('ring-2', 'ring-inset', 'ring-accent/50');
    }
  });
  listWrap.addEventListener('dragleave', (e) => {
    if (!listWrap.contains(e.relatedTarget)) {
      el.classList.remove('ring-2', 'ring-inset', 'ring-accent/50');
    }
  });
  listWrap.addEventListener('drop', (e) => {
    el.classList.remove('ring-2', 'ring-inset', 'ring-accent/50');
    const pinId = e.dataTransfer.getData('text/x-pos-pin');
    if (pinId && !e.target.closest('[data-dock-module-id]')) {
      e.preventDefault();
      if (pinToDock(pinId)) toaster.success('Added to dock.');
    }
  });

  function applyActiveStyles() {
    const effectiveActive =
      !buttons.has(currentRoute) && ADMIN_HUB_CHILD_IDS.includes(currentRoute)
        ? 'admin-hub'
        : currentRoute;

    buttons.forEach((btn, id) => {
      const isActive = id === effectiveActive;
      btn.classList.toggle('bg-accent/15', isActive);
      btn.classList.toggle('ring-2', isActive);
      btn.classList.toggle('ring-accent', isActive);
    });
    const isDash = currentRoute === 'dashboard';
    homeBtn.classList.toggle('bg-accent/15', isDash);
    homeBtn.classList.toggle('ring-2', isDash);
    homeBtn.classList.toggle('ring-accent', isDash);
  }

  function renderDockIcons({ animate = false } = {}) {
    const pad = Math.max(6, Math.round(iconSize * 0.22));
    const btnPx = iconSize + pad;
    const badgePx = Math.max(13, Math.round(iconSize * 0.4));
    const lockPx = Math.max(8, Math.round(badgePx * 0.6));

    homeBtn.style.width = `${btnPx}px`;
    homeBtn.style.height = `${btnPx}px`;
    homeBtn.innerHTML = coloredDockIconMarkup('home', iconSize);

    modulesContainer.innerHTML = '';
    buttons.clear();

    const mods = getDockModules();
    mods.forEach((mod, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const pinned = isPinnedToDock(mod.id);
      bindTip(btn, t(mod.id) || mod.title);
      btn.dataset.dockModuleId = mod.id;
      btn.draggable = true;
      btn.style.width = `${btnPx}px`;
      btn.style.height = `${btnPx}px`;
      btn.className =
        'dock-icon ripple-host relative flex flex-shrink-0 cursor-grab items-center justify-center rounded-xl transition-all hover:scale-105 hover:bg-accent/10 active:cursor-grabbing';
      if (animate) {
        btn.style.animationDelay = `${60 + index * 45}ms`;
      } else {
        btn.style.animation = 'none';
        btn.style.opacity = '1';
        btn.style.transform = 'none';
      }
      btn.innerHTML = `
        ${coloredDockIconMarkup(mod.icon, iconSize)}
        ${
          mod.secured
            ? `<span style="width:${badgePx}px;height:${badgePx}px;" class="absolute -bottom-0.5 -right-0.5 flex items-center justify-center rounded-full bg-surface-sidebar text-accent ring-1 ring-border shadow-sm">
                 <span style="width:${lockPx}px;height:${lockPx}px;">${iconMarkup('lockSolid')}</span>
               </span>`
            : ''
        }
      `;

      btn.addEventListener('click', () => onNavigate(mod.id));
      btn.addEventListener('contextmenu', (e) => {
        if (!pinned) return;
        e.preventDefault();
        hideTip();
        document.querySelectorAll('.dock-ctx-menu').forEach((m) => m.remove());
        const menu = document.createElement('div');
        menu.className = 'dock-ctx-menu fixed z-[9999] min-w-[165px] rounded-xl border border-border bg-surface p-1.5 shadow-modal';
        menu.style.left = `${Math.min(e.clientX + 6, window.innerWidth - 180)}px`;
        menu.style.top = `${Math.min(e.clientY, window.innerHeight - 90)}px`;
        menu.innerHTML = `
          <button type="button" data-dctx="open" class="flex w-full rounded-lg px-3 py-2 text-left text-xs font-semibold text-ink hover:bg-surface-elevated">
            Open ${t(mod.id) || mod.title}
          </button>
          <button type="button" data-dctx="unpin" class="flex w-full rounded-lg px-3 py-2 text-left text-xs font-semibold text-red-400 hover:bg-surface-elevated">
            Unpin from Dock
          </button>`;
        menu.querySelector('[data-dctx="open"]').addEventListener('click', () => {
          menu.remove();
          onNavigate(mod.id);
        });
        menu.querySelector('[data-dctx="unpin"]').addEventListener('click', () => {
          menu.remove();
          unpinFromDock(mod.id);
          toaster.show(`"${t(mod.id) || mod.title}" removed from dock.`, { duration: 1800 });
        });
        document.body.appendChild(menu);
        const closeMenu = (ev) => {
          if (!menu.contains(ev.target)) {
            menu.remove();
            document.removeEventListener('click', closeMenu);
          }
        };
        setTimeout(() => document.addEventListener('click', closeMenu), 0);
      });

      btn.addEventListener('dragstart', (e) => {
        hideTip();
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/x-pos-dock-reorder', mod.id);
        btn.classList.add('opacity-40');
      });
      btn.addEventListener('dragend', () => btn.classList.remove('opacity-40'));
      btn.addEventListener('dragover', (e) => {
        if (
          e.dataTransfer.types.includes('text/x-pos-dock-reorder') ||
          e.dataTransfer.types.includes('text/x-pos-pin')
        ) {
          e.preventDefault();
          btn.classList.add('ring-2', 'ring-accent');
        }
      });
      btn.addEventListener('dragleave', () => {
        btn.classList.remove('ring-2', 'ring-accent');
        applyActiveStyles();
      });
      btn.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        btn.classList.remove('ring-2', 'ring-accent');
        el.classList.remove('ring-2', 'ring-inset', 'ring-accent/50');

        const pinId = e.dataTransfer.getData('text/x-pos-pin');
        if (pinId) {
          if (pinToDock(pinId, mod.id)) toaster.success('Added to dock.');
          return;
        }
        const fromId = e.dataTransfer.getData('text/x-pos-dock-reorder');
        if (fromId && fromId !== mod.id) {
          reorderDock(fromId, mod.id);
        }
      });

      attachRipple(btn);
      buttons.set(mod.id, btn);
      modulesContainer.appendChild(btn);
    });

    applyActiveStyles();
    if (visible) el.style.width = getPrefs().dockHidden ? COLLAPSED_WIDTH : expandedWidth();
  }

  renderDockIcons({ animate: false });

  let currentLang = getPrefs().uiLang;
  subscribeUiPrefs((nextPrefs) => {
    if (nextPrefs.dockIconSize !== iconSize || nextPrefs.uiLang !== currentLang) {
      iconSize = nextPrefs.dockIconSize;
      currentLang = nextPrefs.uiLang;
      renderDockIcons({ animate: false });
    }
    if (visible) {
      el.style.width = nextPrefs.dockHidden ? COLLAPSED_WIDTH : expandedWidth();
    }
  });

  subscribeDockPrefs(() => {
    renderDockIcons({ animate: false });
  });

  function setActive(routeId) {
    currentRoute = routeId;
    applyActiveStyles();
  }

  function show() {
    if (visible) return;
    visible = true;
    renderDockIcons({ animate: true });
    requestAnimationFrame(() => {
      el.style.width = getPrefs().dockHidden ? COLLAPSED_WIDTH : expandedWidth();
    });
  }

  function hide() {
    if (!visible) return;
    visible = false;
    hideTip();
    el.style.width = COLLAPSED_WIDTH;
  }

  return { el, setActive, show, hide };
}
