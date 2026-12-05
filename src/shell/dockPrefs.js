'use strict';

import { MODULES } from './modules.js';

/**
 * The dock is intentionally fixed and simple: the same pages, in the same order,
 * every time. (Pinning / dragging / re-ordering was removed on purpose.)
 * SmartKode AI is NOT here - it opens only from the Dashboard.
 */
const DOCK_IDS = [
  'new-order',
  'menu-setup',
  'order-history',
  'customers',
  'business',
  'accounts',
  'whatsapp-deals',
  'settings',
];

export function getDockModules() {
  return DOCK_IDS.map((id) => MODULES.find((m) => m.id === id)).filter(Boolean);
}
