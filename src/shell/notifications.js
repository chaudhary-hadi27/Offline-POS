'use strict';

import { posApi } from './posApi.js';

/**
 * One list of "things you should do". The list is computed fresh by the app
 * (nothing stored), so a finished task simply disappears. The only thing
 * remembered is which important ones were crossed out of the top row.
 * level: 'important' (top row + bell) | 'info' (bell only)
 */
const DISMISS_KEY = 'pos.notif.dismissed.v1';
const listeners = new Set();
let items = [];
let dismissed = new Set();
let timer = null;

try { dismissed = new Set(JSON.parse(localStorage.getItem(DISMISS_KEY) || '[]')); } catch { /* ignore */ }

const saveDismissed = () => {
  try { localStorage.setItem(DISMISS_KEY, JSON.stringify([...dismissed].slice(-200))); } catch { /* ignore */ }
};
const emit = () => listeners.forEach((fn) => fn(items));

export const getNotifications = () => items;
/** The one important notification shown in the row under the top bar (null if none). */
export const getBannerItem = () => items.find((n) => n.level === 'important' && !dismissed.has(n.id)) || null;
export const countImportantHidden = () => items.filter((n) => n.level === 'important' && !dismissed.has(n.id)).length - (getBannerItem() ? 1 : 0);

export function subscribeNotifications(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function refreshNotifications() {
  try {
    items = (await posApi.business.alerts()) || [];
  } catch {
    items = [];
  }
  emit();
}

/** Cross button on the top row: hides it there; it stays in the bell until the task is done. */
export function dismissBanner(id) {
  dismissed.add(id);
  saveDismissed();
  emit();
}

export function startNotifications() {
  refreshNotifications();
  clearInterval(timer);
  timer = setInterval(refreshNotifications, 60 * 1000);
  // Any page that changes money data fires this after saving.
  window.addEventListener('pos:data-changed', refreshNotifications);
}
