'use strict';

import { esc } from '../shared/ui.js';
import { formatPkr } from '../shared/pkrFormat.js';

/* ------------------------------------------------------------------ text */
export const money = (n) => formatPkr(Math.round((Number(n) || 0) * 100) / 100);
export const signedMoney = (n) => `${n > 0 ? '+' : n < 0 ? '-' : ''}${formatPkr(Math.abs(Number(n) || 0))}`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "2026-12-04" -> "Fri, 04 Dec 2026" (day first, the way it is written in Pakistan). */
export function fmtDate(key, { withDay = true } = {}) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(key || ''));
  if (!m) return '';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return `${withDay ? DAYS[d.getDay()] + ', ' : ''}${m[3]} ${MONTHS[d.getMonth()]} ${m[1]}`;
}

export function fmtTime12(hhmm) {
  const [h, m] = String(hhmm || '0:0').split(':').map(Number);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "2026-12-04 19:45:12" (local) -> "04 Dec, 7:45 PM" */
export function fmtStamp(stamp) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(stamp || ''));
  if (!m) return '';
  return `${m[3]} ${MONTHS[Number(m[2]) - 1]}, ${fmtTime12(`${m[4]}:${m[5]}`)}`;
}

export const pad2 = (n) => String(n).padStart(2, '0');
export const dateKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
export function shiftKey(key, days) {
  const [y, m, d] = key.split('-').map(Number);
  return dateKey(new Date(y, m - 1, d + days));
}

/* ------------------------------------------------- Pakistan-friendly lists */
export const QUICK_AMOUNTS = [100, 200, 500, 1000, 2000, 5000];

// label is stored as typed here.
export const PETTY_CATEGORIES = [
  { label: 'Tea & Snacks' },
  { label: 'Cleaning' },
  { label: 'Fare / Delivery' },
  { label: 'Gas Cylinder' },
  { label: 'Bills' },
  { label: 'Staff Advance' },
  { label: 'Repair' },
  { label: 'Ice & Cold Drinks' },
  { label: 'Vegetables & Dairy' },
  { label: 'Bread & Naan' },
  { label: 'Packing' },
  { label: 'Charity' },
  { label: 'Other' },
];

export const DIFF_REASONS = [
  { label: 'Order not punched', for: 'over' },
  { label: 'Tip / Baksheesh', for: 'over' },
  { label: 'Udhaar given', for: 'short' },
  { label: 'Staff took cash', for: 'short' },
  { label: 'Expense not recorded', for: 'short' },
  { label: 'Wrong change', for: 'both' },
  { label: 'Counting mistake', for: 'both' },
  { label: 'Other', for: 'both' },
];


export const KIND_LABEL = {
  topup: { en: 'Top-up', tone: 'text-info' },
  spend: { en: 'Spent', tone: 'text-danger' },
  return: { en: 'Returned', tone: 'text-success' },
  till_spend: { en: 'Paid from box', tone: 'text-danger' },
  opening: { en: 'Opening', tone: 'text-ink-secondary' },
};

/* --------------------------------------------------------------- periods */
export const PRESETS = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'week', label: 'Last 7 Days' },
  { id: 'month', label: 'This Month' },
  { id: 'custom', label: 'Custom' },
];

/** Business-date range for a preset. todayKey = today's BUSINESS date (respects day start). */
export function rangeForPreset(preset, todayKey, custom = {}) {
  switch (preset) {
    case 'yesterday': { const k = shiftKey(todayKey, -1); return { from: k, to: k }; }
    case 'week': return { from: shiftKey(todayKey, -6), to: todayKey };
    case 'month': return { from: `${todayKey.slice(0, 8)}01`, to: todayKey };
    case 'custom': {
      const f = custom.from || todayKey;
      const t = custom.to || f;
      return t < f ? { from: t, to: f } : { from: f, to: t };
    }
    default: return { from: todayKey, to: todayKey };
  }
}

export function periodLabel(range) {
  return range.from === range.to ? fmtDate(range.from) : `${fmtDate(range.from, { withDay: false })} - ${fmtDate(range.to, { withDay: false })}`;
}

// Generic building blocks live in shared/ui.js - re-exported so business files keep one import.
export { esc, chip, btnPrimary, btnSecondary, inputCls, openFullPage, openDialog, NOTE_DENOMINATIONS } from '../shared/ui.js';
