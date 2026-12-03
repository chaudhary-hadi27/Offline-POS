'use strict';

import { MODULES } from './modules.js';

const PINNED_KEY = 'pos.dockPinned.v1';
const ORDER_KEY = 'pos.dockOrder.v1';

export const ADMIN_HUB_MODULE = {
  id: 'admin-hub',
  title: 'Admin',
  subtitle: 'All secured management tools',
  icon: 'shield',
  secured: true,
  block: 'admin',
};

// All secured modules except whatsapp-deals and settings (which stay directly on the dock)
export const ADMIN_HUB_CHILD_IDS = MODULES.filter(
  (m) => m.secured && m.id !== 'whatsapp-deals' && m.id !== 'settings'
).map((m) => m.id);

const BASE_DOCK_IDS = [
  'new-order',
  'menu-setup',
  'order-history',
  'admin-hub',
  'whatsapp-deals',
  'settings',
];

function readJsonArray(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [...fallback];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
  } catch {}
  return [...fallback];
}

let pinnedIds = readJsonArray(PINNED_KEY, []).filter((id) => ADMIN_HUB_CHILD_IDS.includes(id));
let orderIds = readJsonArray(ORDER_KEY, BASE_DOCK_IDS);

const listeners = new Set();

function save() {
  try {
    localStorage.setItem(PINNED_KEY, JSON.stringify(pinnedIds));
    localStorage.setItem(ORDER_KEY, JSON.stringify(orderIds));
  } catch {}
}

function notify() {
  listeners.forEach((fn) => fn());
}

export function getAdminHubModules() {
  return MODULES.filter((m) => ADMIN_HUB_CHILD_IDS.includes(m.id));
}

export function isPinnedToDock(id) {
  return pinnedIds.includes(id);
}

/**
 * Returns the ordered list of module descriptors currently shown on the dock.
 */
export function getDockModules() {
  const allowedSet = new Set([...BASE_DOCK_IDS, ...pinnedIds]);
  const merged = [...orderIds.filter((id) => allowedSet.has(id))];
  for (const id of allowedSet) {
    if (!merged.includes(id)) merged.push(id);
  }
  orderIds = merged;

  return merged
    .map((id) => (id === 'admin-hub' ? ADMIN_HUB_MODULE : MODULES.find((m) => m.id === id)))
    .filter(Boolean);
}

export function pinToDock(moduleId, beforeId = null) {
  if (!ADMIN_HUB_CHILD_IDS.includes(moduleId)) return false;
  if (!pinnedIds.includes(moduleId)) {
    pinnedIds = [...pinnedIds, moduleId];
  }
  // Position in orderIds
  orderIds = orderIds.filter((id) => id !== moduleId);
  if (beforeId && orderIds.includes(beforeId)) {
    const idx = orderIds.indexOf(beforeId);
    orderIds.splice(idx, 0, moduleId);
  } else {
    // Insert right after admin-hub by default
    const adminIdx = orderIds.indexOf('admin-hub');
    if (adminIdx >= 0) orderIds.splice(adminIdx + 1, 0, moduleId);
    else orderIds.push(moduleId);
  }
  save();
  notify();
  return true;
}

export function unpinFromDock(moduleId) {
  if (!pinnedIds.includes(moduleId)) return false;
  pinnedIds = pinnedIds.filter((id) => id !== moduleId);
  orderIds = orderIds.filter((id) => id !== moduleId);
  save();
  notify();
  return true;
}

export function reorderDock(fromId, toId) {
  if (!fromId || !toId || fromId === toId) return;
  const current = getDockModules().map((m) => m.id);
  const fromIdx = current.indexOf(fromId);
  const toIdx = current.indexOf(toId);
  if (fromIdx === -1 || toIdx === -1) return;
  const [moved] = current.splice(fromIdx, 1);
  current.splice(toIdx, 0, moved);
  orderIds = current;
  save();
  notify();
}

export function subscribeDockPrefs(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
