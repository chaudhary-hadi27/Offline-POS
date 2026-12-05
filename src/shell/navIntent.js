'use strict';

/**
 * "Open this page AND do this" hand-off (used by notifications).
 * A notification sets an intent, navigates, and the page picks it up once.
 */
let pending = null;

export function setIntent(route, intent) {
  pending = { route, intent };
  window.dispatchEvent(new CustomEvent('pos:intent', { detail: pending }));
}

export function takeIntent(route) {
  if (!pending || pending.route !== route) return null;
  const { intent } = pending;
  pending = null;
  return intent;
}
