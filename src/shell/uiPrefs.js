'use strict';

import { MODULES } from './modules.js';
import { shellStore } from './state.js';

const STORAGE_KEY = 'pos.uiPrefs.v1';

export const DEFAULT_DOCK_ICON_SIZE = 38;
export const DEFAULT_TOPBAR_HEIGHT = 36;
export const UI_SIZE_MULTIPLIER = { small: 0.92, medium: 1, large: 1.1 };

const DEFAULT_PAGE_PREFS = {
  'new-order': {
    sidebarWidth: 224,
    itemCardMin: 230,
    cartWidth: 400,
  },
  'menu-setup': { sidebarWidth: 224, contentScale: 100 },
  customers: { sidebarWidth: 224, contentScale: 100 },
  settings: { sidebarWidth: 224, contentScale: 100 },
  expenses: { sidebarWidth: 224, contentScale: 100 },
  inventory: { sidebarWidth: 224, contentScale: 100 },
  analytics: { sidebarWidth: 224, contentScale: 100 },
  accounts: { sidebarWidth: 224, contentScale: 100 },
  'order-history': { sidebarWidth: 224, contentScale: 100 },
  'whatsapp-deals': { contentScale: 100 },
  'admin-hub': { sidebarWidth: 224, contentScale: 100 },
  dashboard: { contentScale: 100 },
};

const SIDEBAR_ROUTES = new Set([
  'new-order',
  'menu-setup',
  'customers',
  'settings',
  'expenses',
  'inventory',
  'analytics',
  'accounts',
  'order-history',
  'admin-hub',
]);

function cloneDefaults() {
  const pages = {};
  for (const [k, v] of Object.entries(DEFAULT_PAGE_PREFS)) pages[k] = { ...v };
  return {
    themeMode: 'dark',
    themeTone: 20, // 0 = pure black/white, 20 = default deep black, 100 = charcoal/warm cream
    accentIntensity: 'balanced',
    accentShade: 'warm',
    defaultUiSize: 'medium',
    uiLang: 'en', // 'en' = simple English (default), 'ur' = Roman Urdu
    cartAccountDisplay: 'both', // 'both' | 'icon' | 'name'
    dockHidden: false,
    categorySidebarHidden: false,
    dockIconSize: DEFAULT_DOCK_ICON_SIZE,
    topBarHeight: DEFAULT_TOPBAR_HEIGHT,
    pages,
  };
}

function loadPrefs() {
  const base = cloneDefaults();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    if (parsed?.themeMode === 'light' || parsed?.themeMode === 'dark') base.themeMode = parsed.themeMode;
    if (Number.isFinite(parsed?.themeTone)) base.themeTone = Math.max(0, Math.min(100, Math.round(parsed.themeTone)));
    if (['subtle', 'balanced', 'bold'].includes(parsed?.accentIntensity)) base.accentIntensity = parsed.accentIntensity;
    if (['lemon', 'warm', 'gold', 'amber', 'orange', 'deep-orange'].includes(parsed?.accentShade)) base.accentShade = parsed.accentShade;
    if (['small', 'medium', 'large'].includes(parsed?.defaultUiSize)) base.defaultUiSize = parsed.defaultUiSize;
    if (typeof parsed?.dockHidden === 'boolean') base.dockHidden = parsed.dockHidden;
    if (typeof parsed?.categorySidebarHidden === 'boolean') base.categorySidebarHidden = parsed.categorySidebarHidden;
    if (['en', 'ur'].includes(parsed?.uiLang)) base.uiLang = parsed.uiLang;
    if (['both', 'icon', 'name'].includes(parsed?.cartAccountDisplay)) base.cartAccountDisplay = parsed.cartAccountDisplay;
    if (Number.isFinite(parsed?.dockIconSize)) {
      base.dockIconSize = Math.max(28, Math.min(52, parsed.dockIconSize));
    }
    if (Number.isFinite(parsed?.topBarHeight)) {
      base.topBarHeight = Math.max(28, Math.min(60, parsed.topBarHeight));
    }
    if (parsed?.pages && typeof parsed.pages === 'object') {
      for (const [route, vals] of Object.entries(parsed.pages)) {
        if (!base.pages[route]) base.pages[route] = {};
        Object.assign(base.pages[route], vals);
      }
    }
  } catch {
    // ignore corrupt storage and fall back to defaults
  }
  return base;
}

let prefs = loadPrefs();
const listeners = new Set();

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

function lerpHex(hexA, hexB, t) {
  const a = parseInt(hexA.slice(1), 16);
  const b = parseInt(hexB.slice(1), 16);
  const r = Math.round(((a >> 16) & 255) + (((b >> 16) & 255) - ((a >> 16) & 255)) * t);
  const g = Math.round(((a >> 8) & 255) + (((b >> 8) & 255) - ((a >> 8) & 255)) * t);
  const bl = Math.round((a & 255) + ((b & 255) - (a & 255)) * t);
  return `#${((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1)}`;
}

function mix3(c0, c50, c100, tone) {
  return tone <= 50 ? lerpHex(c0, c50, tone / 50) : lerpHex(c50, c100, (tone - 50) / 50);
}

export function applyThemeAttributes() {
  const root = document.documentElement;
  if (!root?.dataset) return;
  root.dataset.theme = prefs.themeMode;
  root.dataset.accentIntensity = prefs.accentIntensity;
  if (prefs.accentShade && prefs.accentShade !== 'warm') {
    root.dataset.accentShade = prefs.accentShade;
  } else {
    delete root.dataset.accentShade;
  }

  if (root.style) {
    const tone = Number.isFinite(prefs.themeTone) ? prefs.themeTone : 20;
    if (prefs.themeMode === 'dark') {
      // 0 = Pure Black (#000000), 50 = Deep Black (#141414), 100 = Charcoal (#262626)
      root.style.setProperty('--bg-main', mix3('#000000', '#141414', '#262626', tone));
      root.style.setProperty('--bg-sidebar', mix3('#060606', '#1A1A1A', '#2E2E2E', tone));
      root.style.setProperty('--bg-card', mix3('#0C0C0C', '#1F1F1F', '#343434', tone));
      root.style.setProperty('--bg-raised', mix3('#080808', '#191919', '#2E2E2E', tone));
      root.style.setProperty('--bg-elevated', mix3('#151515', '#292929', '#3F3F3F', tone));
      root.style.setProperty('--border-default', mix3('#1E1E1E', '#303030', '#4B4B4B', tone));
    } else {
      // 0 = Crisp White (#FFFFFF), 50 = Soft Off-White (#F5F3EE), 100 = Warm Cream (#EAE6DC)
      root.style.setProperty('--bg-main', mix3('#FFFFFF', '#F5F3EE', '#EAE6DC', tone));
      root.style.setProperty('--bg-sidebar', mix3('#FFFFFF', '#FAF8F5', '#F0ECE3', tone));
      root.style.setProperty('--bg-card', mix3('#FFFFFF', '#FAF8F5', '#F2EFE8', tone));
      root.style.setProperty('--bg-raised', mix3('#FAFAFA', '#F2EFE9', '#E6E1D6', tone));
      root.style.setProperty('--bg-elevated', mix3('#F3F3F3', '#EAE6DE', '#DDD7CA', tone));
      root.style.setProperty('--border-default', mix3('#E5E5E5', '#E2DDD3', '#CFC8BA', tone));
    }
  }
}

export function applyCssVars(routeId = shellStore.get().route) {
  applyThemeAttributes();
  const root = document.documentElement;
  if (!root?.style) return;

  const baseMult = UI_SIZE_MULTIPLIER[prefs.defaultUiSize] || 1;
  const page = prefs.pages[routeId] || {};
  const newOrder = prefs.pages['new-order'] || DEFAULT_PAGE_PREFS['new-order'];

  const cardMin = Number(newOrder.itemCardMin) || DEFAULT_PAGE_PREFS['new-order'].itemCardMin;
  const effectiveCardMin = Math.round(cardMin * baseMult);
  const thumbH = Math.round(92 + ((effectiveCardMin - 160) / (300 - 160)) * 96);
  const cardScale = Math.max(0.84, Math.min(1.22, effectiveCardMin / 230));

  const sidebarW = Math.round((Number(page.sidebarWidth) || 224) * baseMult);
  const sidebarScale = Math.max(0.82, Math.min(1.28, sidebarW / 224));

  const cartW = Math.round((Number(newOrder.cartWidth) || 400) * baseMult);
  const cartScale = Math.max(0.85, Math.min(1.22, cartW / 400));
  const dockScale = Math.max(0.78, Math.min(1.3, (prefs.dockIconSize * baseMult) / DEFAULT_DOCK_ICON_SIZE));
  const rawContentScale = (Number(page.contentScale) || 100) / 100;
  const effectiveContentScale = +(rawContentScale * baseMult).toFixed(3);
  const topBarH = Math.round((Number(prefs.topBarHeight) || DEFAULT_TOPBAR_HEIGHT) * baseMult);
  const topBarScale = +(Math.max(0.75, Math.min(1.75, topBarH / DEFAULT_TOPBAR_HEIGHT))).toFixed(3);

  root.style.setProperty('--dock-icon-size', `${Math.round(prefs.dockIconSize * baseMult)}px`);
  root.style.setProperty('--dock-scale', String(dockScale));
  root.style.setProperty('--topbar-height', `${topBarH}px`);
  root.style.setProperty('--topbar-scale', String(topBarScale));
  root.style.setProperty('--sidebar-width', `${sidebarW}px`);
  root.style.setProperty('--sidebar-scale', String(sidebarScale));
  root.style.setProperty('--cart-width', `${cartW}px`);
  root.style.setProperty('--cart-scale', String(cartScale));
  root.style.setProperty('--item-card-min', `${effectiveCardMin}px`);
  root.style.setProperty('--item-thumb-h', `${thumbH}px`);
  root.style.setProperty('--item-card-scale', String(cardScale));
  root.style.setProperty('--content-scale', String(routeId === 'new-order' ? 1 : effectiveContentScale));
}

function notify(routeId = shellStore.get().route) {
  applyCssVars(routeId);
  listeners.forEach((fn) => fn(prefs, routeId));
}

export function getPrefs() {
  return prefs;
}

export function getPagePrefs(routeId) {
  return prefs.pages[routeId] || {};
}

export function setThemeMode(mode) {
  if (mode !== 'light' && mode !== 'dark') return;
  prefs.themeMode = mode;
  save();
  notify();
}

export function setThemeTone(tone) {
  prefs.themeTone = Math.max(0, Math.min(100, Math.round(Number(tone) ?? 50)));
  save();
  notify();
}

export function toggleThemeMode() {
  setThemeMode(prefs.themeMode === 'dark' ? 'light' : 'dark');
  return prefs.themeMode;
}

export function setAccentIntensity(intensity) {
  if (!['subtle', 'balanced', 'bold'].includes(intensity)) return;
  prefs.accentIntensity = intensity;
  save();
  notify();
}

export function setAccentShade(shade) {
  if (!['lemon', 'warm', 'gold', 'amber', 'orange', 'deep-orange'].includes(shade)) return;
  prefs.accentShade = shade;
  save();
  notify();
}

export function setDefaultUiSize(size) {
  if (!['small', 'medium', 'large'].includes(size)) return;
  prefs.defaultUiSize = size;
  save();
  notify();
}

export function setUiLang(lang) {
  if (!['en', 'ur'].includes(lang)) return;
  prefs.uiLang = lang;
  save();
  notify();
}

export function setCartAccountDisplay(mode) {
  if (!['both', 'icon', 'name'].includes(mode)) return;
  prefs.cartAccountDisplay = mode;
  save();
  notify();
}

export function setDockHidden(hidden) {
  prefs.dockHidden = Boolean(hidden);
  save();
  notify();
}

export function toggleDockHidden() {
  setDockHidden(!prefs.dockHidden);
  return prefs.dockHidden;
}

export function setCategorySidebarHidden(hidden) {
  prefs.categorySidebarHidden = Boolean(hidden);
  save();
  notify();
}

export function toggleCategorySidebarHidden() {
  setCategorySidebarHidden(!prefs.categorySidebarHidden);
  return prefs.categorySidebarHidden;
}

export function setDockIconSize(sizePx) {
  const clamped = Math.max(28, Math.min(52, Math.round(Number(sizePx) || DEFAULT_DOCK_ICON_SIZE)));
  prefs.dockIconSize = clamped;
  save();
  notify();
}

export function setTopBarHeight(heightPx) {
  const clamped = Math.max(28, Math.min(60, Math.round(Number(heightPx) || DEFAULT_TOPBAR_HEIGHT)));
  prefs.topBarHeight = clamped;
  save();
  notify();
}

export function setPagePref(routeId, key, value) {
  if (!prefs.pages[routeId]) prefs.pages[routeId] = {};
  prefs.pages[routeId][key] = Number(value);
  save();
  notify(routeId);
}

export function resetPagePrefs(routeId) {
  const def = DEFAULT_PAGE_PREFS[routeId];
  prefs.pages[routeId] = def ? { ...def } : {};
  save();
  notify(routeId);
}

export function resetAllPrefs() {
  prefs = cloneDefaults();
  save();
  notify(shellStore.get().route);
}

export function subscribeUiPrefs(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function routeTitle(routeId) {
  if (routeId === 'dashboard') return 'Dashboard';
  if (routeId === 'admin-hub') return 'Admin Hub';
  return MODULES.find((m) => m.id === routeId)?.title || 'Current Page';
}

/**
 * Returns the contextual slider descriptors for the active route.
 */
export function getSlidersForRoute(routeId) {
  const page = prefs.pages[routeId] || {};
  const list = [
    {
      scope: 'global',
      key: 'topBarHeight',
      label: 'Top Header Size',
      min: 28,
      max: 60,
      step: 2,
      unit: 'px',
      value: prefs.topBarHeight ?? DEFAULT_TOPBAR_HEIGHT,
    },
    {
      scope: 'global',
      key: 'dockIconSize',
      label: 'Dock Icons',
      min: 28,
      max: 52,
      step: 2,
      unit: 'px',
      value: prefs.dockIconSize,
    },
  ];

  if (SIDEBAR_ROUTES.has(routeId)) {
    list.push({
      scope: 'page',
      key: 'sidebarWidth',
      label: routeId === 'new-order' ? 'Categories Width' : 'Sidebar Width',
      min: 168,
      max: 320,
      step: 4,
      unit: 'px',
      value: page.sidebarWidth ?? 224,
    });
  }

  if (routeId === 'new-order') {
    list.push(
      {
        scope: 'page',
        key: 'itemCardMin',
        label: 'Items Size',
        min: 160,
        max: 300,
        step: 5,
        unit: 'px',
        value: page.itemCardMin ?? DEFAULT_PAGE_PREFS['new-order'].itemCardMin,
      },
      {
        scope: 'page',
        key: 'cartWidth',
        label: 'Cart Width',
        min: 320,
        max: 540,
        step: 8,
        unit: 'px',
        value: page.cartWidth ?? DEFAULT_PAGE_PREFS['new-order'].cartWidth,
      }
    );
  } else {
    list.push({
      scope: 'page',
      key: 'contentScale',
      label: 'Content Size',
      min: 85,
      max: 120,
      step: 5,
      unit: '%',
      value: page.contentScale ?? 100,
    });
  }

  return list;
}

// Keep CSS variables synced whenever the user navigates between pages
applyCssVars(shellStore.get().route);
shellStore.subscribe((state) => {
  applyCssVars(state.route);
});
