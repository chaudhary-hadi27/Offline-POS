'use strict';

import { posApi } from '../shell/posApi.js';
import { toaster } from '../shell/toast.js';
import { iconMarkup } from '../shell/icons.js';
import { businessDateKey } from '../shell/businessDay.js';
import { exportToXlsxWorkbook } from '../shell/exportReport.js';
import { takeIntent } from '../shell/navIntent.js';
import { openExcelImportModal, cleanDate, cleanNumber } from './shared/excelImport.js';
import { renderStatCard } from './shared/dashboardStat.js';
import { renderViewToggle, wireViewToggle } from './shared/viewToggle.js';
import {
  esc, money, signedMoney, fmtDate, fmtTime12, fmtStamp, openDialog, chip, btnPrimary, btnSecondary, inputCls,
  KIND_LABEL, PRESETS, rangeForPreset, periodLabel,
} from './business/ui.js';
import { openPettyDialog, openOpeningDialog, openCloseDayDialog, openMissingOrderDialog } from './business/dialogs.js';
import { openItemsPage, openHistoryPage, openSalesPage } from './business/pages.js';

const card = 'rounded-2xl border border-border bg-surface p-5 shadow-card';
const h2 = 'font-display text-base font-extrabold text-ink';
const ROWS_ON_PAGE = 5; // keeps the page tidy; "View All" shows the rest

/**
 * Cash & Sales - one simple page: sales, items, cash box and petty cash.
 * Everything follows Settings > Day starts at (the "business day").
 * Accounts (Cash in Hand, JazzCash, Bank...) live on their own Accounts page.
 */
export function renderBusinessCash({ onNavigate } = {}) {
  const root = document.createElement('div');
  root.className = 'flex h-full w-full flex-col overflow-hidden bg-surface-main';
  root.innerHTML = '<div class="flex h-full items-center justify-center text-sm text-ink-muted">Loading...</div>';

  // picks = category names the owner added (starts EMPTY). hidden = item keys hidden from this page.
  const S = { dayStart: '00:00', todayKey: '', preset: 'today', custom: {}, range: null, cat: '', data: null, items: [], picks: [], hidden: new Set(), menuRow: null, viewMode: 'row', reqId: 0 };

  /* --------------------------------------------------------------- data */
  async function boot() {
    try {
      const settings = await posApi.settings.getAll();
      S.dayStart = settings?.day_start_time || '00:00';
      const saved = JSON.parse(settings?.biz_categories || 'null');
      if (saved && Array.isArray(saved.names)) S.picks = saved.names;
      S.pickAllLegacy = !!saved?.all;
      S.hidden = new Set(JSON.parse(settings?.biz_hidden_items || '[]'));
    } catch { /* keep defaults */ }
    S.todayKey = businessDateKey(new Date(), S.dayStart);
    S.range = rangeForPreset('today', S.todayKey);
    await load();
    runIntent(takeIntent('business'));
  }

  const saveSetting = (key, value) => posApi.settings.set({ [key]: JSON.stringify(value) }).catch(() => {});
  const savePicks = () => saveSetting('biz_categories', { names: S.picks });
  const saveHidden = () => saveSetting('biz_hidden_items', [...S.hidden]);

  async function load() {
    // Business day can roll over while the page stays open: re-check it on every load.
    const nowKey = businessDateKey(new Date(), S.dayStart);
    if (nowKey !== S.todayKey) {
      S.todayKey = nowKey;
      if (S.preset !== 'custom') S.range = rangeForPreset(S.preset, S.todayKey, S.custom);
    }
    if (S.range.to > S.todayKey) S.range = { from: S.range.from > S.todayKey ? S.todayKey : S.range.from, to: S.todayKey };
    const myReq = ++S.reqId; // quick filter clicks: only the LAST answer may draw
    try {
      const [data, items] = await Promise.all([
        posApi.business.overview({ from: S.range.from, to: S.range.to, category: S.cat || null }),
        posApi.business.items({ from: S.range.from, to: S.range.to }),
      ]);
      if (myReq !== S.reqId) return;
      S.data = data;
      S.items = items.items;
      const menuCats = [...new Set(S.items.map((i) => i.category))];
      if (S.pickAllLegacy) { S.picks = menuCats; S.pickAllLegacy = false; savePicks(); } // old "select all" setting
      S.picks = S.picks.filter((n) => menuCats.includes(n)); // a category deleted from the menu drops out
      if (S.cat && !S.picks.includes(S.cat)) S.cat = '';
    } catch (e) {
      if (myReq !== S.reqId) return;
      root.innerHTML = `<div class="m-auto max-w-md rounded-2xl border border-border bg-surface p-8 text-center"><p class="font-bold text-danger">Could not load Cash & Sales</p><p class="mt-2 text-sm text-ink-secondary">${esc(e.message)}</p><button type="button" data-retry class="${btnPrimary} mt-4">Try again</button></div>`;
      root.querySelector('[data-retry]')?.addEventListener('click', () => { S.preset = 'today'; S.range = rangeForPreset('today', S.todayKey); load(); });
      return;
    }
    draw();
  }

  const menuCategories = () => [...new Set(S.items.map((i) => i.category))].sort((a, b) => a.localeCompare(b));
  const scopeItems = () => S.items.filter((i) => S.picks.includes(i.category));
  const visibleItems = () => scopeItems().filter((i) => !S.hidden.has(i.key) && (!S.cat || i.category === S.cat));

  /* --------------------------------------------------------------- draw */
  function draw() {
    const keepScroll = root.querySelector('[data-scroll]')?.scrollTop || 0;
    root.innerHTML = `
      <header class="border-b border-border bg-surface px-6 py-4">
        <div class="flex flex-wrap items-center gap-3">
          <div class="mr-auto min-w-0">
            <h1 class="font-display text-2xl font-extrabold text-ink">Cash & Sales</h1>
            <p class="text-sm text-ink-secondary">Business day starts at <strong class="text-ink">${esc(fmtTime12(S.dayStart))}</strong> · ${esc(periodLabel(S.range))}</p>
          </div>
          <button type="button" data-act="import" class="${btnSecondary}"><span class="h-4 w-4">${iconMarkup('download')}</span> Import from Excel</button>
          <button type="button" data-act="export" class="${btnPrimary}"><span class="h-4 w-4">${iconMarkup('download')}</span> Save to Excel</button>
          ${renderViewToggle({ mode: S.viewMode }).html}
        </div>
        ${headerFilters()}
      </header>
      <div data-scroll class="min-h-0 flex-1 overflow-y-auto">
        <div class="mx-auto flex w-full max-w-[1400px] flex-col gap-5 p-6">
          ${heroCard()}
          ${itemsCard()}
          ${graphCard()}
        </div>
      </div>`;
    root.querySelector('[data-scroll]').scrollTop = keepScroll;
    wire();
  }

  /** Time filter lives in the header: one row of chips, applies to the whole page and to Excel. */
  function headerFilters() {
    return `<div class="mt-3 flex flex-wrap items-center gap-2">
      ${PRESETS.map((p) => `<button type="button" data-preset="${p.id}" class="${chip(S.preset === p.id, '!py-2')}">${p.label}</button>`).join('')}
      ${S.preset === 'custom' ? `
        <input data-from type="date" value="${S.range.from}" max="${S.todayKey}" class="${inputCls} !w-44 !py-2" />
        <span class="text-sm text-ink-muted">to</span>
        <input data-to type="date" value="${S.range.to}" max="${S.todayKey}" class="${inputCls} !w-44 !py-2" />` : ''}
    </div>`;
  }

  /** Total Sales + the Cash Box (where the Petty Cash card was). Items and graph follow below. */
  function heroCard() {
    const s = S.data.sales;
    return `
      <div class="grid grid-cols-1 items-start gap-5 lg:grid-cols-3">
        ${renderStatCard({
          label: 'Total Sales',
          value: s.total,
          icon: 'banknote',
          sub: `${s.orders.toLocaleString('en-PK')} orders · ${s.itemsSold.toLocaleString('en-PK')} items · ${money(s.cash)} cash · ${money(s.other)} bank/wallet`,
          tone: 'accent',
          money: true,
          clickable: true,
          act: 'sales',
        })}
        <div class="lg:col-span-2">${cashBoxCard()}</div>
      </div>`;
  }

  /** Petty cash can only be changed for ONE day, or for a period that includes today (entries are added "now"). */
  function pettyTarget() {
    const one = S.range.from === S.range.to;
    const includesToday = S.range.to === S.todayKey;
    if (one && S.range.from !== S.todayKey) return { ok: true, date: S.range.from, label: `Entries will be added to ${fmtDate(S.range.from)}.` };
    if (includesToday) return { ok: true, date: undefined, label: '' };
    return { ok: false, date: undefined, label: 'Pick one day, or a period that ends today, to add petty cash entries.' };
  }

  function cashBoxCard() {
    const c = S.data.cashBox;
    const one = c.isSingleDay;
    const counted = c.counted != null;
    const diff = counted ? c.difference : 0;
    const matched = Math.abs(diff) < 0.5;
    const tone = !counted ? 'text-ink-muted' : matched ? 'text-success' : diff > 0 ? 'text-warning' : 'text-danger';
    const box = !counted ? 'border-border bg-surface-raised' : matched ? 'border-success/40 bg-success-soft' : diff > 0 ? 'border-warning/50 bg-warning-soft' : 'border-danger/40 bg-danger-soft';
    const sub = !counted ? (one ? 'Count the cash to check' : 'Pick one day to count') : matched ? 'Cash matches' : diff > 0 ? 'Extra cash in the box' : 'Cash is missing';
    const status = (ok, text) => `<span class="whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-bold ${ok ? 'bg-success-soft text-success' : 'bg-warning-soft text-warning'}">${text}</span>`;
    const line = (label, value, valueTone = 'text-ink') => `<div class="flex items-center justify-between py-1 text-sm"><span class="text-ink-secondary">${label}</span><span class="font-bold tabular-nums ${valueTone}">${value}</span></div>`;
    const btn = '!px-3 !py-1.5 !text-xs';

    // Yesterday's result: the "previous difference" the owner should see before today's count.
    const pv = c.previous;
    let prevBanner = '';
    if (pv) {
      const pd = pv.difference;
      const pTone = pv.counted == null ? 'border-warning/50 bg-warning-soft text-ink' : Math.abs(pd) < 0.5 ? 'border-success/40 bg-success-soft text-ink' : 'border-danger/40 bg-danger-soft text-ink';
      const pText = pv.counted == null ? 'was not counted' : Math.abs(pd) < 0.5 ? 'matched' : pd > 0 ? `was over by ${money(pd)}` : `was short by ${money(-pd)}`;
      prevBanner = `<button type="button" data-act="history-days" class="mb-3 flex w-full items-center justify-between gap-2 rounded-xl border ${pTone} px-3 py-2 text-left text-xs font-semibold"><span>Previous day (${esc(fmtDate(pv.date, { withDay: false }))}) ${pText}</span><span class="font-bold text-accent">View</span></button>`;
    }

    const gap = one && c.openingSet && c.openingGap != null && Math.abs(c.openingGap) >= 0.5
      ? `<p class="mb-3 rounded-xl border border-warning/50 bg-warning-soft px-3 py-2 text-xs font-semibold text-ink">Opening is ${money(Math.abs(c.openingGap))} ${c.openingGap > 0 ? 'more' : 'less'} than ${c.openingGapEstimated ? 'the estimate' : 'the last counted cash'} (${money(c.expectedOpening)}).</p>` : '';

    const openingBlock = `<div class="rounded-xl border border-border bg-surface-raised p-3">
      <div class="flex items-center justify-between gap-2"><span class="text-sm font-bold text-ink">${one ? 'Opening' : 'Opening (first day)'}</span>${one ? status(c.openingSet, c.openingSet ? 'Confirmed' : c.suggestedEstimated ? 'Estimate' : 'Not set') : ''}</div>
      <p class="mt-1 font-display text-xl font-extrabold tabular-nums text-ink">${money(c.opening)}</p>
      ${one && !c.openingSet ? `<p class="text-xs text-ink-secondary">${c.suggestedOpening != null ? (c.suggestedEstimated ? 'Estimated: an earlier day was not counted.' : "Yesterday's closing.") : 'Enter the cash in the box.'}</p>
        <div class="mt-2 flex flex-wrap gap-2">
          ${c.suggestedOpening != null ? `<button type="button" data-act="opening-confirm" class="${btnPrimary} ${btn}">Confirm</button>` : ''}
          <button type="button" data-act="opening-edit" class="${btnSecondary} ${btn}">${c.suggestedOpening != null ? 'Change' : 'Enter amount'}</button>
          ${c.suggestedEstimated ? `<button type="button" data-act="history-days" class="${btnSecondary} ${btn}">Count earlier day</button>` : ''}</div>`
        : one && !counted ? `<button type="button" data-act="opening-edit" class="mt-1 text-xs font-bold text-accent hover:underline">Change</button>` : ''}
    </div>`;

    const countBlock = `<div class="rounded-xl border border-border bg-surface-raised p-3">
      <div class="flex items-center justify-between gap-2"><span class="text-sm font-bold text-ink">${one ? 'Closing (counted)' : 'Closing (last day)'}</span>${one ? status(counted, counted ? 'Counted' : 'Not counted') : ''}</div>
      <p class="mt-1 font-display text-xl font-extrabold tabular-nums ${counted ? 'text-ink' : 'text-ink-muted'}">${counted ? money(c.counted) : '-'}</p>
      ${one ? `<div class="mt-2 flex flex-wrap gap-2">
        <button type="button" data-act="close-day" class="${counted ? btnSecondary : btnPrimary} ${btn}">${counted ? (c.changedAfterCount ? 'Count again' : 'Edit count') : 'Count cash'}</button>
        ${counted ? `<button type="button" data-act="reopen-day" class="${btnSecondary} ${btn}">Re-open</button>` : ''}</div>` : ''}
    </div>`;

    let help = '';
    if (!one) {
      help = `${c.unclosedDays ? `<p class="mt-3 rounded-xl border border-warning/50 bg-warning-soft px-3 py-2 text-xs font-semibold text-ink">${c.unclosedDays} day${c.unclosedDays > 1 ? 's' : ''} in this period ${c.unclosedDays > 1 ? 'were' : 'was'} not counted.</p>` : ''}
        <button type="button" data-act="history-days" class="${btnSecondary} mt-3 w-full">Daily cash history</button>`;
    } else if (counted && !matched) {
      help = `<div class="mt-3 flex flex-wrap gap-2">
        ${diff > 0 ? `<button type="button" data-act="missing-order" class="${btnPrimary} flex-1">Add missing order</button>` : `<button type="button" data-act="forgotten-expense" class="${btnPrimary} flex-1">Add forgotten expense</button>`}</div>
        <p class="mt-2 text-xs text-ink-secondary">${diff > 0 ? 'More cash than orders recorded. If an order was not punched, add it and the difference goes to 0.' : 'Less cash than expected. If cash was spent without writing it down, add that expense.'}${c.reason ? ` <strong class="text-ink">Reason: ${esc(c.reason)}.</strong>` : ''}</p>
        ${c.changedAfterCount ? '<p class="mt-2 rounded-xl border border-warning/50 bg-warning-soft px-3 py-2 text-xs font-semibold text-ink">Something changed after you counted (new order, cancelled order or expense). Count again to be sure.</p>' : ''}`;
    }

    return `<section class="${card}">
      <header class="mb-3 flex items-center justify-between gap-2"><h2 class="${h2}">Cash Box</h2></header>
      ${prevBanner}${gap}
      <div class="grid grid-cols-1 gap-5 xl:grid-cols-2">
      <div>
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">${openingBlock}${countBlock}</div>
      <div class="mt-3 border-t border-border pt-2">
        ${line('+ Cash sales', money(c.cashSales), 'text-success')}
        ${c.toPetty ? line('- Moved to petty cash', money(c.toPetty), 'text-danger') : ''}
        ${c.fromPetty ? line('+ Returned from petty cash', money(c.fromPetty), 'text-success') : ''}
        ${c.directSpend ? line('- Paid from box', money(c.directSpend), 'text-danger') : ''}
        ${c.carriedAdjust ? line('± Earlier differences carried', signedMoney(c.carriedAdjust), c.carriedAdjust > 0 ? 'text-warning' : 'text-danger') : ''}
      </div>
      </div>
      <div>
      <div class="rounded-2xl border ${box} px-4 py-3">
        <p class="text-xs font-bold uppercase tracking-wide text-ink-muted">Difference${one ? '' : ' (all counted days)'}</p>
        <p class="font-display text-3xl font-extrabold tabular-nums ${tone}">${matched ? money(0) : signedMoney(diff)}</p>
        <p class="text-xs font-semibold ${tone}">${sub}</p>
        ${counted && !matched && one ? `<p class="mt-1 text-xs text-ink-secondary">Counted ${money(c.counted)} · System expects ${money(c.expected)}</p>` : ''}
      </div>
      ${help}
      </div>
      </div>
    </section>`;
  }

  /** Items of the added categories: one row per item (sold + amount). Max 5 rows, then View All. */
  function itemsCard() {
    const noMenu = !menuCategories().length;
    const list = visibleItems();
    const boxMode = S.viewMode === 'box';
    const rows = list.slice(0, boxMode ? ROWS_ON_PAGE + 1 : ROWS_ON_PAGE);
    const hiddenCount = scopeItems().filter((i) => S.hidden.has(i.key)).length;
    const head = `<header class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 class="${h2}">Items</h2>
        <button type="button" data-act="manage-categories" class="${btnSecondary} !py-2"><span class="h-4 w-4 text-accent">${iconMarkup('plus')}</span> Manage Categories</button>
      </header>`;
    if (!S.picks.length) {
      return `<section class="${card}">${head}
        <div class="rounded-2xl border border-dashed border-border bg-surface-raised p-8 text-center">
          <p class="font-display text-lg font-extrabold text-ink">${noMenu ? 'No menu items yet' : 'No category added'}</p>
          <p class="mx-auto mt-1 max-w-md text-sm text-ink-secondary">${noMenu ? 'Add items in Menu Setup first. Categories come from your menu.' : 'Add the categories you want to watch. Their items and sales will show here.'}</p>
          <div class="mt-4 flex justify-center"><button type="button" data-act="${noMenu ? 'goto-menu' : 'manage-categories'}" class="${btnPrimary}">${noMenu ? 'Open Menu Setup' : 'Add Categories'}</button></div>
        </div></section>`;
    }
    return `<section class="${card}">${head}
      <div class="mb-3 flex flex-wrap gap-2">
        <button type="button" data-cat-filter="" class="${chip(!S.cat, '!py-1.5')}">All</button>
        ${S.picks.map((n) => `<button type="button" data-cat-filter="${esc(n)}" class="${chip(S.cat === n, '!py-1.5')}">${esc(n)}</button>`).join('')}
      </div>
      ${rows.length ? `${boxMode ? `
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        ${rows.map((i) => `
          <div class="relative rounded-2xl border border-border bg-surface-raised p-4">
            <div class="pr-8"><p class="truncate text-sm font-bold text-ink">${esc(i.name)}</p><p class="truncate text-xs text-ink-secondary">${esc(i.category)}</p></div>
            <div class="mt-3 flex items-end justify-between">
              <div><p class="text-[11px] font-bold uppercase text-ink-muted">Sold</p><p class="text-lg font-extrabold tabular-nums text-ink">${i.qty.toLocaleString('en-PK')}</p></div>
              <p class="text-lg font-extrabold tabular-nums ${i.sales ? 'text-accent' : 'text-ink-muted'}">${money(i.sales)}</p>
            </div>
            <div class="absolute right-2 top-2"><button type="button" data-row-menu="${esc(i.key)}" aria-label="Options for ${esc(i.name)}" class="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-accent/15"><span class="h-5 w-5">${iconMarkup('moreVertical')}</span></button>
            ${S.menuRow === i.key ? `<div class="absolute right-0 top-8 z-30 w-40 overflow-hidden rounded-xl border border-accent bg-surface-raised shadow-modal"><button type="button" data-hide="${esc(i.key)}" class="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm font-bold text-ink hover:bg-accent/10">Hide item</button></div>` : ''}</div>
          </div>`).join('')}
      </div>` : `
      <div class="overflow-visible rounded-2xl border border-border">
        <div class="grid grid-cols-[1fr_5rem_8rem_2.5rem] gap-2 border-b border-border bg-surface-raised px-4 py-2 text-xs font-bold uppercase text-ink-muted"><span>Item</span><span class="text-right">Sold</span><span class="text-right">Amount</span><span></span></div>
        ${rows.map((i) => `
          <div class="relative grid grid-cols-[1fr_5rem_8rem_2.5rem] items-center gap-2 border-b border-border px-4 py-2.5 last:border-b-0">
            <div class="min-w-0"><p class="truncate text-sm font-bold text-ink">${esc(i.name)}</p><p class="truncate text-xs text-ink-secondary">${esc(i.category)}</p></div>
            <p class="text-right text-sm font-bold tabular-nums text-ink">${i.qty.toLocaleString('en-PK')}</p>
            <p class="text-right text-sm font-extrabold tabular-nums ${i.sales ? 'text-accent' : 'text-ink-muted'}">${money(i.sales)}</p>
            <button type="button" data-row-menu="${esc(i.key)}" aria-label="Options for ${esc(i.name)}" class="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-accent/15"><span class="h-5 w-5">${iconMarkup('moreVertical')}</span></button>
            ${S.menuRow === i.key ? `<div class="absolute right-3 top-10 z-30 w-40 overflow-hidden rounded-xl border border-accent bg-surface-raised shadow-modal"><button type="button" data-hide="${esc(i.key)}" class="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm font-bold text-ink hover:bg-accent/10">Hide item</button></div>` : ''}
          </div>`).join('')}
      </div>`}
      <div class="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p class="text-xs text-ink-secondary">Showing ${rows.length} of ${list.length}${hiddenCount ? ` · ${hiddenCount} hidden` : ''}</p>
        <button type="button" data-act="view-all" class="${btnSecondary} !py-2">View All</button>
      </div>`
      : `<p class="rounded-xl border border-dashed border-border p-6 text-center text-sm text-ink-muted">No items to show here.${hiddenCount ? ' Some items are hidden.' : ''}</p>
         ${hiddenCount ? `<div class="mt-3 text-center"><button type="button" data-act="view-all" class="${btnSecondary} !py-2">View All (${hiddenCount} hidden)</button></div>` : ''}`}
    </section>`;
  }

  function graphCard() {
    const ser = S.data.series;
    const pts = ser.points;
    const max = Math.max(1, ...pts.map((p) => p.value));
    const W = 720, H = 200, left = 46, bottom = 26, top = 12;
    const bw = Math.min(34, ((W - left - 10) / pts.length) * 0.62);
    const step = (W - left - 10) / pts.length;
    const peak = pts.reduce((a, b) => (b.value > a.value ? b : a), pts[0] || { value: 0 });
    const bars = pts.map((p, i) => {
      const h = Math.max(p.value > 0 ? 3 : 0, (p.value / max) * (H - bottom - top));
      const x = left + i * step + (step - bw) / 2;
      const hot = p === peak && p.value > 0;
      return `<rect x="${x.toFixed(1)}" y="${(H - bottom - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="4" style="fill:${hot ? 'var(--accent)' : 'var(--border-strong)'}"><title>${esc(p.label)}: ${money(p.value)}</title></rect>
        ${pts.length <= 14 || i % Math.ceil(pts.length / 12) === 0 ? `<text x="${(x + bw / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="11" style="fill:var(--text-muted)">${esc(p.label)}</text>` : ''}`;
    }).join('');
    const grid = [0, 0.5, 1].map((f) => { const y = H - bottom - f * (H - bottom - top); return `<line x1="${left}" x2="${W - 6}" y1="${y}" y2="${y}" stroke-dasharray="4 4" style="stroke:var(--border-default)"/><text x="${left - 6}" y="${y + 4}" text-anchor="end" font-size="10" style="fill:var(--text-muted)">${f ? Math.round(max * f).toLocaleString('en-PK') : '0'}</text>`; }).join('');
    return `<section class="${card}">
      <header class="mb-3 flex flex-wrap items-center justify-between gap-2"><div><h2 class="${h2}">Sales Graph — ${S.cat ? esc(S.cat) : 'All sales'}</h2>
        <p class="text-xs text-ink-secondary">${ser.unit === 'hour' ? 'Hour by hour, from the start of the business day' : 'Day by day'}${peak && peak.value > 0 ? ` · Best: ${esc(peak.label)} (${money(peak.value)})` : ''}</p></div>
        <span class="text-sm font-extrabold tabular-nums text-accent">Total: ${money(S.cat ? S.items.filter((i) => i.category === S.cat).reduce((t, i) => t + i.sales, 0) : S.data.sales.total)}</span></header>
      <div class="overflow-x-auto rounded-xl border border-border bg-surface-raised p-3"><svg viewBox="0 0 ${W} ${H}" class="h-52 w-full min-w-[520px]" role="img" aria-label="Sales graph">${grid}${bars}</svg></div>
    </section>`;
  }


  /* --------------------------------------------------------------- wire */
  function setPreset(p) {
    S.preset = p;
    S.custom = { from: S.range.from, to: S.range.to };
    S.range = rangeForPreset(p, S.todayKey, S.custom);
    load();
  }
  const rangeNow = () => ({ from: S.range.from, to: S.range.to });

  /** Custom dates: never in the future, never reversed, never more than a year. */
  function applyCustom(from, to) {
    let f = from || S.range.from;
    let t = to || S.range.to;
    if (f > S.todayKey) f = S.todayKey;
    if (t > S.todayKey) t = S.todayKey;
    if (t < f) [f, t] = [t, f];
    if ((new Date(`${t}T00:00:00`) - new Date(`${f}T00:00:00`)) / 86400000 > 366) {
      toaster.error('Please choose a period of one year or less.');
      return draw();
    }
    S.custom = { from: f, to: t };
    S.range = rangeForPreset('custom', S.todayKey, S.custom);
    return load();
  }

  function refreshAll() {
    load();
    window.dispatchEvent(new Event('pos:data-changed')); // bell + top row re-check
  }

  function wire() {
    root.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => setPreset(b.dataset.preset)));
    root.querySelector('[data-from]')?.addEventListener('change', (e) => applyCustom(e.target.value, S.range.to));
    root.querySelector('[data-to]')?.addEventListener('change', (e) => applyCustom(S.range.from, e.target.value));
    wireViewToggle(root, { mode: S.viewMode, onChange: (m) => { S.viewMode = m; draw(); } });
    root.querySelectorAll('[data-cat-filter]').forEach((b) => b.addEventListener('click', () => { S.cat = b.dataset.catFilter; load(); }));
    root.querySelectorAll('[data-row-menu]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      S.menuRow = S.menuRow === b.dataset.rowMenu ? null : b.dataset.rowMenu;
      draw();
    }));
    root.querySelectorAll('[data-hide]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      S.hidden.add(b.dataset.hide);
      S.menuRow = null;
      saveHidden();
      toaster.show('Item hidden. Unhide it from View All.', { duration: 2800 });
      draw();
    }));
    root.addEventListener('click', () => { if (S.menuRow) { S.menuRow = null; draw(); } }, { once: true });
    root.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => act(b.dataset.act)));
  }

  function currentDay() {
    const c = S.data.cashBox;
    return { date: S.range.from, opening: c.opening, expected: c.expected, counted: c.counted, difference: c.difference, reason: c.reason, note: c.note };
  }

  async function act(name) {
    const c = S.data.cashBox;
    switch (name) {
      case 'export': return doExport();
      case 'import': return chooseImport();
      case 'sales': return openSalesPage({ range: rangeNow(), onClose: () => {} });
      case 'manage-categories': return openManageCategories();
      case 'goto-menu': return onNavigate?.('menu-setup');
      case 'view-all':
        return openItemsPage({
          items: scopeItems(), hidden: S.hidden, categories: S.picks, range: rangeNow(),
          onHide: (key, hide) => { hide ? S.hidden.add(key) : S.hidden.delete(key); saveHidden(); },
          onClose: () => draw(),
        });
      case 'petty-topup':
      case 'petty-spend':
      case 'forgotten-expense': {
        const t = pettyTarget();
        if (!t.ok) return toaster.error(t.label);
        return openPettyDialog({
          mode: name === 'petty-topup' ? 'topup' : 'spend',
          balance: t.date ? S.data.petty.balance : S.data.petty.balanceNow,
          boxCash: c.expected,
          date: t.date,
          onSaved: refreshAll,
        });
      }
      case 'history-petty': return openHistory('petty');
      case 'history-days': return openHistory('days');
      case 'opening-confirm':
        try {
          await posApi.business.setOpening({ date: S.range.from, amount: c.suggestedOpening });
          toaster.success('Opening cash confirmed.');
        } catch (e) { toaster.error(e.message); }
        return refreshAll();
      case 'opening-edit':
        return openOpeningDialog({ date: S.range.from, current: c.openingSet ? c.opening : null, suggested: c.expectedOpening ?? c.suggestedOpening, estimated: c.suggestedEstimated || c.openingGapEstimated, onSaved: refreshAll });
      case 'close-day':
        if (!c.isSingleDay) return toaster.error('Pick one day to count the cash.');
        return openCloseDayDialog({ day: currentDay(), onSaved: refreshAll });
      case 'reopen-day':
        if (!c.isSingleDay) return toaster.error('Pick one day first.');
        try {
          await posApi.business.reopenDay({ date: S.range.from });
          toaster.success('Day re-opened. You can count again.');
        } catch (e) { toaster.error(e.message); }
        return refreshAll();
      case 'missing-order':
        return openMissingOrderDialog({ date: S.range.from, isCurrentDay: S.range.from === S.todayKey, dayStartHHMM: S.dayStart, suggestedAmount: c.difference, onSaved: refreshAll });
      default: return undefined;
    }
  }

  function openHistory(tab) {
    openHistoryPage({ tab, preset: S.preset, range: rangeNow(), todayKey: S.todayKey, dayStartHHMM: S.dayStart, onChanged: () => window.dispatchEvent(new Event('pos:data-changed')), onClose: refreshAll });
  }

  /* ----------------------------------------------- Manage Categories */
  /** Like Menu Setup's Manage Categories, but nothing can be renamed or deleted here - only added or removed from this page. */
  function openManageCategories() {
    const menu = menuCategories();
    const picked = new Set();
    const dlg = openDialog({ title: 'Manage Categories', subtitle: 'Choose which menu categories to watch on this page', maxWidth: 'max-w-xl' });
    const paint = (error = '') => {
      const added = S.picks;
      const available = menu.filter((n) => !added.includes(n));
      dlg.body.innerHTML = `
        <p class="mb-2 text-xs font-bold uppercase tracking-wide text-ink-muted">Added (${added.length})</p>
        ${added.length ? `<div class="mb-5 space-y-2">${added.map((n) => `
          <div class="flex items-center justify-between rounded-xl border border-border bg-surface-raised px-4 py-2.5">
            <span class="text-sm font-bold text-ink">${esc(n)}</span>
            <button type="button" data-remove="${esc(n)}" class="rounded-lg border border-border px-3 py-1 text-xs font-bold text-ink-secondary hover:border-danger hover:text-danger">Remove</button></div>`).join('')}</div>`
          : '<p class="mb-5 rounded-xl border border-dashed border-border p-4 text-center text-sm text-ink-muted">Nothing added yet.</p>'}
        <p class="mb-2 text-xs font-bold uppercase tracking-wide text-ink-muted">Add from menu</p>
        ${available.length ? `
          <label class="mb-2 flex cursor-pointer items-center gap-3 rounded-xl border border-border bg-surface-raised px-4 py-2.5">
            <input data-all type="checkbox" ${picked.size === available.length ? 'checked' : ''} class="h-4 w-4 accent-[var(--accent)]" />
            <span class="text-sm font-bold text-ink">Select All</span></label>
          <div class="max-h-60 space-y-2 overflow-y-auto pr-1">${available.map((n) => `
            <label class="flex cursor-pointer items-center gap-3 rounded-xl border ${picked.has(n) ? 'border-accent bg-accent/10' : 'border-border bg-surface-raised'} px-4 py-2.5">
              <input data-pick="${esc(n)}" type="checkbox" ${picked.has(n) ? 'checked' : ''} class="h-4 w-4 accent-[var(--accent)]" />
              <span class="text-sm font-semibold text-ink">${esc(n)}</span></label>`).join('')}</div>`
          : `<p class="rounded-xl border border-dashed border-border p-4 text-center text-sm text-ink-muted">${menu.length ? 'Every menu category is already added.' : 'No menu categories yet. Add items in Menu Setup first.'}</p>`}
        ${error ? `<p class="mt-3 rounded-xl bg-danger-soft px-3 py-2 text-sm font-semibold text-danger">${esc(error)}</p>` : ''}
        <div class="mt-5 flex justify-end gap-2">
          <button type="button" data-done class="${btnSecondary}">Close</button>
          ${available.length ? `<button type="button" data-add class="${btnPrimary}">Add${picked.size ? ` (${picked.size})` : ''}</button>` : ''}
        </div>`;
      dlg.body.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => {
        S.picks = S.picks.filter((n) => n !== b.dataset.remove);
        if (S.cat === b.dataset.remove) S.cat = '';
        savePicks();
        paint();
      }));
      dlg.body.querySelector('[data-all]')?.addEventListener('change', (e) => { picked.clear(); if (e.target.checked) available.forEach((n) => picked.add(n)); paint(); });
      dlg.body.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('change', () => { b.checked ? picked.add(b.dataset.pick) : picked.delete(b.dataset.pick); paint(); }));
      dlg.body.querySelector('[data-done]').addEventListener('click', () => dlg.close());
      dlg.body.querySelector('[data-add]')?.addEventListener('click', () => {
        if (!picked.size) return paint('Select at least one category to add.');
        S.picks = [...S.picks, ...picked];
        savePicks();
        picked.clear();
        paint();
      });
    };
    dlg.el.addEventListener('click', () => {}, true);
    paint();
    const origClose = dlg.close;
    dlg.close = () => { origClose(); load(); };
  }

  /** Notifications can open a page AND say what to do there. */
  function runIntent(intent) {
    if (!intent || !S.data) return;
    if (S.range.from !== S.range.to || S.range.from !== S.todayKey) { S.preset = 'today'; S.range = rangeForPreset('today', S.todayKey); }
    if (intent === 'days') return openHistory('days');
    if (intent === 'opening') return act('opening-edit');
    if (intent === 'close') return act('close-day');
    if (intent === 'petty-topup') return onNavigate?.('accounts');
    return undefined;
  }
  const onIntent = () => { if (root.isConnected) runIntent(takeIntent('business')); };
  window.addEventListener('pos:intent', onIntent);

  /* --------------------------------------------------------- Excel export */
  async function doExport() {
    try {
      const ex = await posApi.business.exportData({ from: S.range.from, to: S.range.to });
      const o = ex.overview;
      const cb = o.cashBox;
      const summary = [
        ['Period', periodLabel(S.range)],
        ['Business day starts at', fmtTime12(S.dayStart)],
        ['Total sales (Rs)', o.sales.total], ['Orders', o.sales.orders], ['Items sold', o.sales.itemsSold],
        ['Cash sales (Rs)', o.sales.cash], ['Bank / wallet sales (Rs)', o.sales.other],
        ['Opening cash (Rs)', cb.opening], ['Moved to petty cash (Rs)', cb.toPetty], ['Returned from petty cash (Rs)', cb.fromPetty], ['Paid directly from box (Rs)', cb.directSpend],
        ['Should be in box (Rs)', cb.expected], ['Counted cash (Rs)', cb.counted == null ? 'Not counted' : cb.counted],
        ['Difference (Rs)', cb.difference == null ? 'n/a' : cb.difference],
        ['Petty cash spent (Rs)', o.petty.spent], ['Petty cash left now (Rs)', o.petty.balanceNow],
      ];
      exportToXlsxWorkbook(`Cash-and-Sales_${S.range.from}_to_${S.range.to}`, [
        { name: 'Summary', headers: ['Item', 'Value'], rows: summary },
        { name: 'Categories', headers: ['Category', 'Items sold', 'Sales (Rs)'], rows: o.categories.map((c) => [c.category, c.qty, c.sales]) },
        { name: 'Items', headers: ['Category', 'Item', 'Sold', 'Sales (Rs)'], rows: ex.items.map((i) => [i.category, i.name, i.qty, i.sales]) },
        { name: 'Petty Cash', headers: ['Date', 'Time', 'Type', 'Category', 'Note', 'Paid to', 'Amount (Rs)', 'Status'], rows: ex.petty.map((p) => [p.business_date, (p.at || '').slice(11, 16), (KIND_LABEL[p.kind] || {}).en || p.kind, p.category || '', p.note || '', p.paid_to || '', p.amount, p.voided_at ? `Cancelled: ${p.void_reason || ''}` : 'OK']) },
        { name: 'Daily Cash', headers: ['Business day', 'Opening', 'Cash sales', 'To petty', 'Returned', 'Paid from box', 'Should be', 'Counted', 'Difference', 'Reason', 'Note'], rows: ex.days.map((d) => [d.date, d.opening, d.cashSales, d.toPetty, d.fromPetty, d.directSpend, d.expected, d.counted ?? '', d.difference ?? '', d.reason || '', d.note || '']) },
      ]);
      toaster.success('Excel file saved to your Downloads.');
    } catch (e) { toaster.error(e.message); }
  }

  /* --------------------------------------------------------- Excel import */
  function chooseImport() {
    const dlg = openDialog({ title: 'Import from Excel', subtitle: 'Excel ya CSV file chunein - pehle preview dikhega', maxWidth: 'max-w-lg' });
    dlg.body.innerHTML = `<div class="grid gap-3">
      <button type="button" data-imp="petty" class="${chip(false, 'p-4')}"><span class="block text-base">Petty cash entries</span><span class="block text-xs font-medium opacity-80">Date, type, category, amount, note · Purana chhota kharcha</span></button>
      <button type="button" data-imp="sales" class="${chip(false, 'p-4')}"><span class="block text-base">Missed sales</span><span class="block text-xs font-medium opacity-80">Date, time, amount, note · Jo orders punch nahi huay</span></button></div>`;
    dlg.body.querySelectorAll('[data-imp]').forEach((b) => b.addEventListener('click', () => { dlg.close(); runImport(b.dataset.imp); }));
  }

  function kindFrom(raw) {
    const t = String(raw || '').toLowerCase();
    if (/top|in\b|jama|float/.test(t)) return 'topup';
    if (/return|wapas|back/.test(t)) return 'return';
    if (/box|galla|till|direct/.test(t)) return 'till_spend';
    return 'spend';
  }

  function runImport(type) {
    if (type === 'petty') {
      openExcelImportModal({
        title: 'Import Petty Cash',
        templateFilename: 'petty-cash-template',
        fields: [
          { key: 'date', label: 'Date', required: true, aliases: ['tareekh', 'day'], sample: '2026-12-04' },
          { key: 'type', label: 'Type', aliases: ['kind', 'in/out'], sample: 'Spent (or Top-up / Return / Paid from box)' },
          { key: 'category', label: 'Category', aliases: ['for', 'kharcha'], sample: 'Tea & Snacks' },
          { key: 'amount', label: 'Amount', required: true, aliases: ['rs', 'pkr', 'raqam'], sample: 250 },
          { key: 'note', label: 'Note', aliases: ['details'], sample: 'Chai for staff' },
          { key: 'paidTo', label: 'Paid to', aliases: ['paid to', 'receiver'], sample: '' },
        ],
        validateRow: (r) => (!cleanDate(r.date) ? 'Date is missing or not understood.' : cleanNumber(r.amount) <= 0 ? 'Amount must be more than zero.' : null),
        onImportRow: (r) => posApi.business.addPetty({ kind: kindFrom(r.type), amount: cleanNumber(r.amount), category: String(r.category || '').trim() || undefined, note: r.note, paidTo: r.paidTo, date: cleanDate(r.date), fromImport: true }),
        onDone: refreshAll,
      });
    } else {
      openExcelImportModal({
        title: 'Import Missed Sales',
        templateFilename: 'missed-sales-template',
        fields: [
          { key: 'date', label: 'Date', required: true, aliases: ['tareekh', 'day'], sample: '2026-12-04' },
          { key: 'time', label: 'Time (HH:MM)', aliases: ['waqt'], sample: '20:30' },
          { key: 'amount', label: 'Amount', required: true, aliases: ['total', 'rs', 'pkr', 'raqam'], sample: 1200 },
          { key: 'note', label: 'Note', aliases: ['details', 'item'], sample: 'Table 4 cash' },
        ],
        validateRow: (r) => (!cleanDate(r.date) ? 'Date is missing or not understood.' : cleanNumber(r.amount) <= 0 ? 'Amount must be more than zero.' : null),
        onImportRow: (r) => posApi.business.createMissingOrder({ date: cleanDate(r.date), time: /^\d{1,2}:\d{2}/.test(String(r.time || '')) ? String(r.time).slice(0, 5).padStart(5, '0') : undefined, amount: cleanNumber(r.amount), note: r.note }),
        onDone: refreshAll,
      });
    }
  }


  boot();
  return root;
}
