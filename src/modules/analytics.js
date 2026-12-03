'use strict';

import { posApi } from '../shell/posApi.js';
import { iconMarkup } from '../shell/icons.js';
import { attachRippleAll } from '../shell/ripple.js';
import { toaster } from '../shell/toast.js';
import {
  toMinutes,
  getBusinessDayStart,
  toLocalDateKey,
  businessDateKey,
  businessRangeFromDates,
} from '../shell/businessDay.js';
import { exportToCsv, exportToXlsx, exportToPdf, renderBarChartSvg } from '../shell/exportReport.js';
import { renderCategorySidebar } from '../shell/categorySidebar.js';
import { paginateArray, renderPaginationBarHtml, wirePaginationBar } from './shared/pagination.js';
import { cardDecorSvg, getDecorVariant, renderBentoStatCard } from './shared/bentoCard.js';
import { formatPkr } from './shared/pkrFormat.js';

function money(n) {
  return formatPkr(n);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function toDateInputValue(d, dayStartTime) {
  return businessDateKey(d, dayStartTime);
}

function presetRange(preset, dayStartTime) {
  const now = new Date();
  const startMin = toMinutes(dayStartTime || '00:00');
  const dayStart = getBusinessDayStart(now, dayStartTime);
  const at = (y, m, d) => new Date(y, m, d, Math.floor(startMin / 60), startMin % 60, 0, 0);
  const y = dayStart.getFullYear();
  const m = dayStart.getMonth();
  const d = dayStart.getDate();
  const end = new Date(at(y, m, d + 1).getTime() - 1000);
  let start;
  if (preset === 'today') start = dayStart;
  else if (preset === 'week') start = at(y, m, d - dayStart.getDay());
  else start = at(y, m, 1);
  return { start, end };
}

let metricIdx = 0;
function metricCard(label, value, icon, accent = false) {
  const idx = metricIdx++;
  if (accent) {
    return `
      <div class="relative overflow-hidden rounded-2xl border border-accent-hover/40 bg-accent p-4 text-accent-ink shadow-card">
        ${cardDecorSvg('hero-rings')}
        <div class="relative z-10 mb-1.5 flex items-center gap-2 text-accent-ink/80">
          <span class="h-4 w-4">${iconMarkup(icon)}</span>
          <span class="text-xs font-bold uppercase tracking-wide">${esc(label)}</span>
        </div>
        <p class="relative z-10 font-nums font-display text-xl font-extrabold text-accent-ink">${esc(value)}</p>
      </div>`;
  }
  return `
    <div class="relative overflow-hidden rounded-2xl border border-border bg-surface p-4 shadow-card transition-colors hover:border-accent/50">
      ${cardDecorSvg(getDecorVariant(idx))}
      <div class="relative z-10 mb-1.5 flex items-center gap-2 text-ink-muted">
        <span class="h-4 w-4 text-accent">${iconMarkup(icon)}</span>
        <span class="text-xs font-medium uppercase tracking-wide">${esc(label)}</span>
      </div>
      <p class="relative z-10 font-nums font-display text-xl font-bold text-ink">${esc(value)}</p>
    </div>`;
}

function zeroFillDays(dailyBreakdown, start, end, dayStartTime) {
  const byDay = new Map((dailyBreakdown || []).map((d) => [d.day, Number(d.total ?? d.revenue ?? 0)]));
  const days = [];
  const startKey = businessDateKey(start, dayStartTime);
  const endKey = businessDateKey(end, dayStartTime);
  const [sy, sm, sd] = startKey.split('-').map(Number);
  const [ey, em, ed] = endKey.split('-').map(Number);
  const cursor = new Date(sy, sm - 1, sd);
  const endDay = new Date(ey, em - 1, ed);
  while (cursor <= endDay) {
    const key = toLocalDateKey(cursor);
    days.push({ label: key.slice(5), fullDay: key, value: byDay.get(key) || 0 });
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

const REPORT_TABS = [
  ['sales', 'Sales'],
  ['pnl', 'Profit'],
  ['compare', 'Check & Alerts'],
  ['staff', 'Staff'],
  ['expenses', 'Bills'],
  ['inventory', 'Item Profit'],
  ['budgets', 'Invest & Budgets'],
  ['accounts', 'Cash & Bank'],
  ['payables', 'Who We Owe'],
  ['audit', 'Activity'],
];

export function renderAnalytics() {
  const root = document.createElement('div');
  root.className = 'flex h-full w-full flex-col overflow-hidden bg-surface';
  root.innerHTML = `<div class="flex h-full w-full items-center justify-center text-sm text-ink-muted">Loading...</div>`;

  let dayStartTime = '00:00';
  let activePreset = 'today';
  let activeTab = 'sales';
  let currentRange = presetRange('today', dayStartTime);
  let highlightedKey = null;
  let searchQuery = '';
  let repPage = 1;
  let repPageSize = 50;
  let selectedItemProfitId = 'all';

  let salesData = null;
  let pnlData = null;
  let prevPnlData = null;
  let expensesData = [];
  let invData = [];
  let reinvestData = null;
  let accountsData = [];
  let acctTxnsData = [];
  let payablesData = [];
  let auditData = [];
  let staffData = [];
  let alertsData = null;
  let fundTxnsData = [];

  async function loadAll() {
    const toSqliteUtc = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
    const rangePayload = {
      startDate: toSqliteUtc(currentRange.start),
      endDate: toSqliteUtc(currentRange.end),
      dayStartMinutes: toMinutes(dayStartTime),
    };
    const spanMs = Math.max(86400000, currentRange.end.getTime() - currentRange.start.getTime() + 1000);
    const prevStart = new Date(currentRange.start.getTime() - spanMs);
    const prevEnd = new Date(currentRange.end.getTime() - spanMs);
    const startYmd = toDateInputValue(currentRange.start, dayStartTime);
    const endYmd = toDateInputValue(currentRange.end, dayStartTime);

    [salesData, pnlData, prevPnlData, expensesData, invData, reinvestData, accountsData, acctTxnsData, payablesData, auditData, staffData, alertsData, fundTxnsData] = await Promise.all([
      posApi.analytics.getSummary(rangePayload),
      posApi.reports.getProfitAndLoss({ startDate: rangePayload.startDate, endDate: rangePayload.endDate }),
      posApi.reports.getProfitAndLoss({ startDate: toSqliteUtc(prevStart), endDate: toSqliteUtc(prevEnd) }),
      posApi.expenses.list({ startDate: startYmd, endDate: endYmd, includeReversed: true }),
      posApi.inventory.list({ search: '' }),
      posApi.inventory.reinvestmentSummary({}),
      posApi.accounts.list(),
      posApi.accounts.listTransactions({ startDate: rangePayload.startDate, endDate: rangePayload.endDate, limit: 300 }),
      posApi.payables.list({ status: 'ALL' }),
      posApi.audit.list({ startDate: rangePayload.startDate, endDate: rangePayload.endDate, limit: 300 }),
      posApi.expenses.listStaff(),
      posApi.reports.getAlertsAndLeakage({ startDate: rangePayload.startDate, endDate: rangePayload.endDate }),
      posApi.inventory.listFundTxns({ limit: 300 }),
    ]);
    render();
  }

  function getExportTable() {
    const q = searchQuery.trim().toLowerCase();
    const filterRow = (row) => !q || row.some((c) => String(c ?? '').toLowerCase().includes(q));

    if (activeTab === 'sales') {
      const headers = ['Item Name', 'Qty Sold', 'Net Revenue (PKR)'];
      const rows = (salesData?.topItems || []).map((i) => [i.name, i.quantity, Number(i.revenue || 0)]).filter(filterRow);
      return {
        title: 'Sales Report',
        headers,
        rows,
        summary: [
          ['Total Collected', money(salesData?.totalSales)],
          ['Net Sales', money(salesData?.netSales)],
          ['Discounts', money(salesData?.totalDiscount)],
          ['Orders', String(salesData?.orderCount || 0)],
        ],
      };
    }
    if (activeTab === 'pnl') {
      const p = pnlData || {};
      const headers = ['Metric', 'Amount (PKR)'];
      const rows = [
        ['Gross Sales', p.grossSales || 0],
        ['Discounts', -(p.totalDiscounts || 0)],
        ['Net Sales Revenue', p.netRevenue || 0],
        ['Cost of Goods Sold (COGS)', -(p.cogs || 0)],
        ['Gross Profit', p.grossProfit || 0],
        ['Operational Expenses', -(p.totalExpenses || 0)],
        ['Net Profit', p.netProfit || 0],
        ['Tax Collected', p.totalTax || 0],
        ['Delivery Fees', p.totalDelivery || 0],
      ];
      return {
        title: 'Profit & Loss Report',
        headers,
        rows,
        summary: [
          ['Net Revenue', money(p.netRevenue)],
          ['Gross Profit', money(p.grossProfit)],
          ['Expenses', money(p.totalExpenses)],
          ['Net Profit', money(p.netProfit)],
        ],
      };
    }
    if (activeTab === 'expenses') {
      const headers = ['Date', 'Category', 'Description', 'Account', 'Reference', 'Status', 'Amount (PKR)'];
      const rows = expensesData
        .map((e) => [e.expense_date, e.category, e.description || '', e.account_name, e.reference || '', e.status, Number(e.amount)])
        .filter(filterRow);
      const total = expensesData.filter((e) => e.status === 'ACTIVE').reduce((s, e) => s + Number(e.amount), 0);
      return { title: 'Expense Report', headers, rows, summary: [['Total Active Expenses', money(total)]] };
    }
    if (activeTab === 'inventory') {
      const headers = ['Product', 'Category', 'Current Stock', 'Unit', 'Purchased Qty', 'Sold Qty', 'Avg Cost', 'Valuation (PKR)', 'Sales Rev', 'COGS', 'Gross Profit', 'Reinvested'];
      const rows = (reinvestData?.items || [])
        .map((it) => [
          it.name,
          it.category,
          it.current_qty,
          it.unit,
          it.total_purchased_qty,
          it.total_sold_qty,
          it.avg_cost,
          it.remaining_value,
          it.total_sold_revenue,
          it.total_cogs,
          it.gross_profit,
          it.reinvested_amount,
        ])
        .filter(filterRow);
      return {
        title: 'Inventory & Reinvestment Report',
        headers,
        rows,
        summary: [
          ['Stock Valuation', money(reinvestData?.totals?.remainingInventoryValue)],
          ['Gross Profit', money(reinvestData?.totals?.grossProfit)],
          ['Reinvested', money(reinvestData?.totals?.reinvestedAmount)],
        ],
      };
    }
    if (activeTab === 'budgets') {
      const actionMap = {
        allocate: 'Money Set Aside',
        spend: 'Bought Stock',
        transfer_in: 'Moved In',
        transfer_out: 'Moved Out',
        release: 'Taken Out',
      };
      const headers = ['Date', 'Budget', 'Action', 'Amount (PKR)', 'Money Left', 'Notes'];
      const rows = (fundTxnsData || [])
        .map((t) => [String(t.created_at).slice(0, 16), t.fund_name || '', actionMap[t.txn_type] || t.txn_type, Number(t.amount || 0), Number(t.balance_after || 0), t.notes || ''])
        .filter(filterRow);
      return {
        title: 'Invest & Budgets History',
        headers,
        rows,
        summary: [
          ['Total Cash & Bank', money(reinvestData?.totalCashAndBank)],
          ['Money in Budgets', money(reinvestData?.reservedFundsTotal)],
          ['Free Cash', money(reinvestData?.availableFunds)],
        ],
      };
    }
    if (activeTab === 'accounts') {
      const headers = ['Date', 'Account', 'Type', 'Direction', 'Amount (PKR)', 'Balance After', 'Description'];
      const rows = acctTxnsData
        .map((t) => [String(t.created_at).slice(0, 16), t.account_name, t.txn_type, t.direction, Number(t.amount), Number(t.balance_after), t.description || ''])
        .filter(filterRow);
      return { title: 'Cash & Bank Report', headers, rows, summary: accountsData.map((a) => [a.name, money(a.current_balance)]) };
    }
    if (activeTab === 'compare') {
      const cur = pnlData || {};
      const prv = prevPnlData || {};
      const headers = ['Item', 'Now', 'Before', 'Change'];
      const diffRow = (label, a, b) => {
        const av = Number(a || 0);
        const bv = Number(b || 0);
        const d = +(av - bv).toFixed(2);
        return [label, av, bv, `${d >= 0 ? '+' : ''}${d}`];
      };
      const rows = [
        diffRow('Orders', cur.orderCount, prv.orderCount),
        diffRow('Total Sales (PKR)', cur.netRevenue, prv.netRevenue),
        diffRow('Discounts (PKR)', cur.totalDiscounts, prv.totalDiscounts),
        diffRow('Stock Cost (PKR)', cur.cogs, prv.cogs),
        diffRow('Shop Bills (PKR)', cur.totalExpenses, prv.totalExpenses),
        diffRow('Net Profit (PKR)', cur.netProfit, prv.netProfit),
      ].filter(filterRow);
      return { title: 'Sales Check & Alerts', headers, rows, summary: [['Profit Now', money(cur.netProfit)], ['Profit Before', money(prv.netProfit)]] };
    }
    if (activeTab === 'staff') {
      const headers = ['Name', 'Role', 'Pay Type', 'Rate / Salary', 'Paid', 'Left to Pay', 'Status'];
      const rows = (staffData || [])
        .map((st) => {
          const isDaily = st.pay_cycle === 'daily';
          const rem = Number(st.remaining_this_month || 0);
          const paid = Number(isDaily ? st.paid_today : st.paid_this_month || 0);
          const status = rem <= 0 ? (isDaily ? 'Paid Today' : 'Paid') : st.is_due ? (st.days_overdue > 0 ? `Late ${st.days_overdue}d` : 'Due Today') : `Day ${st.salary_due_day || 1}`;
          return [st.name, st.role || 'Staff', isDaily ? 'Daily' : 'Monthly', Number(st.monthly_salary || 0), paid, rem, status];
        })
        .filter(filterRow);
      return { title: 'Staff Pay Sheet', headers, rows, summary: [['Total Staff', String(staffData.length)]] };
    }
    if (activeTab === 'payables') {
      const headers = ['Supplier', 'Item / Notes', 'Due Date', 'Total (PKR)', 'Paid (PKR)', 'Remaining (PKR)', 'Status'];
      const rows = payablesData
        .map((p) => [p.supplier_name, p.item_name || p.notes || '', p.due_date || '', Number(p.total_amount), Number(p.paid_amount), Number(p.remaining_amount), p.status])
        .filter(filterRow);
      return { title: 'Supplier Payables Report', headers, rows, summary: [['Total Outstanding', money(pnlData?.totalOutstandingPayables)]] };
    }
    const headers = ['Time', 'Action', 'Entity', 'Summary'];
    const rows = auditData.map((a) => [String(a.created_at).slice(0, 19), a.action, `${a.entity_type}#${a.entity_id || ''}`, a.summary]).filter(filterRow);
    return { title: 'Audit History Report', headers, rows, summary: [['Entries', String(rows.length)]] };
  }

  function render() {
    const exp = getExportTable();
    const startStr = toDateInputValue(currentRange.start, dayStartTime);
    const endStr = toDateInputValue(currentRange.end, dayStartTime);

    root.innerHTML = `
      <header class="flex flex-wrap items-center justify-between gap-4 border-b border-border px-8 py-5 md:px-12">
        <div>
          <h1 class="font-display text-2xl font-bold text-ink">Analytics, Audit &amp; Financial Reports</h1>
          <p class="text-sm text-ink-secondary">Live database figures with Excel (XLSX), CSV &amp; PDF export</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" id="exp-whatsapp" class="ripple-host inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-sm font-bold text-emerald-400 hover:bg-emerald-500/25">
            Copy WhatsApp Summary
          </button>
          <button type="button" id="exp-xlsx" class="ripple-host inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-sm font-semibold text-white hover:bg-accent-hover">
            <span class="h-4 w-4">${iconMarkup('download')}</span> Export XLSX
          </button>
          <button type="button" id="exp-csv" class="ripple-host inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface-raised px-3.5 py-2 text-sm font-medium text-ink hover:border-accent/40">CSV</button>
          <button type="button" id="exp-pdf" class="ripple-host inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface-raised px-3.5 py-2 text-sm font-medium text-ink hover:border-accent/40">PDF / Print</button>
        </div>
      </header>

      <div class="flex min-h-0 flex-1 overflow-hidden">
        <aside id="rep-sidebar"></aside>
        <div class="flex-1 overflow-y-auto px-8 py-6 md:px-12">
          <div class="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-surface-raised p-3">
            <div class="flex flex-wrap items-center gap-2">
              ${['today', 'week', 'month']
                .map(
                  (p) => `<button type="button" data-preset="${p}" class="preset-btn rounded-xl px-3 py-1.5 text-sm font-medium ${activePreset === p ? 'bg-accent text-white' : 'bg-surface text-ink-secondary hover:text-ink'}">${p === 'today' ? 'Today' : p === 'week' ? 'This Week' : 'This Month'}</button>`
                )
                .join('')}
              <input id="range-start" type="date" value="${startStr}" class="rounded-xl border border-border bg-surface px-3 py-1.5 text-sm text-ink" />
              <span class="text-xs text-ink-muted">to</span>
              <input id="range-end" type="date" value="${endStr}" class="rounded-xl border border-border bg-surface px-3 py-1.5 text-sm text-ink" />
            </div>
            <div class="flex items-center gap-2">
              <input id="rep-search" type="search" value="${esc(searchQuery)}" placeholder="Filter rows..." class="w-48 rounded-xl border border-border bg-surface px-3 py-1.5 text-sm text-ink" />
              ${highlightedKey ? `<button type="button" id="rep-clear-hl" class="rounded-lg bg-accent/15 px-2.5 py-1 text-xs font-semibold text-accent">Clear Highlight</button>` : ''}
            </div>
          </div>

          <div id="rep-body"></div>
        </div>
      </div>
    `;

    renderCategorySidebar(root.querySelector('#rep-sidebar'), {
      title: 'Reports',
      headerIcon: 'chart',
      items: REPORT_TABS.map(([k, label]) => ({ key: k, label })),
      activeKey: activeTab,
      onSelect: (key) => {
        activeTab = key;
        highlightedKey = null;
        render();
      },
    });

    root.querySelector('#rep-body').innerHTML = renderActiveTab(exp);
    attachRippleAll(root, '.ripple-host');
    wireEvents(exp);
  }

  function renderActiveTab(exp) {
    const chartsHtml = renderChartsSection();
    const pg = paginateArray(exp.rows, repPage, repPageSize);
    repPage = pg.page;
    const tableHtml = `
      <div class="overflow-x-auto rounded-2xl border border-border bg-surface p-4">
        <div class="mb-3 flex items-center justify-between">
          <h3 class="font-display text-base font-bold text-ink">${esc(exp.title)} (${exp.rows.length} rows)</h3>
          <span class="text-xs text-ink-muted">Click any row to highlight it</span>
        </div>
        <table class="w-full text-left text-sm">
          <thead class="border-b border-border text-xs uppercase text-ink-muted">
            <tr>${exp.headers.map((h) => `<th class="px-3 py-2.5">${esc(h)}</th>`).join('')}</tr>
          </thead>
          <tbody class="divide-y divide-border">
            ${
              pg.items.length === 0
                ? `<tr><td colspan="${exp.headers.length}" class="px-3 py-8 text-center text-ink-muted">No matching records in this range.</td></tr>`
                : pg.items
                    .map((r, idx) => {
                      const rk = `${activeTab}:${pg.startIndex + idx}`;
                      const isHl = highlightedKey === rk;
                      return `<tr data-hl-key="${rk}" class="cursor-pointer ${isHl ? 'bg-accent/15 font-semibold ring-1 ring-inset ring-accent/50' : 'hover:bg-surface-raised/60'}">
                        ${r.map((c) => `<td class="px-3 py-2 font-nums">${esc(c)}</td>`).join('')}
                      </tr>`;
                    })
                    .join('')
            }
          </tbody>
        </table>
      </div>
      ${renderPaginationBarHtml({ ...pg, idPrefix: 'rep-pg' })}`;

    return `${chartsHtml}${tableHtml}`;
  }

  function renderChartsSection() {
    if (activeTab === 'sales') {
      const s = salesData || {};
      const daily = zeroFillDays(s.dailyBreakdown, currentRange.start, currentRange.end, dayStartTime);
      return `
        <div class="mb-5 grid grid-cols-2 gap-4 lg:grid-cols-4">
          ${metricCard('Total Collected', money(s.totalSales), 'receipt', true)}
          ${metricCard('Net Sales (Excl. Tax)', money(s.netSales), 'chart')}
          ${metricCard('Discounts Given', money(s.totalDiscount || 0), 'filter')}
          ${metricCard('Completed Orders', String(s.orderCount || 0), 'history')}
        </div>
        <div class="mb-5 rounded-2xl border border-border bg-surface p-5">
          <h3 class="mb-2 font-display text-sm font-bold text-ink">Daily Sales Trend</h3>
          ${renderBarChartSvg(daily, { formatValue: money, color: '#E95420' })}
        </div>`;
    }
    if (activeTab === 'pnl') {
      const p = pnlData || {};
      const expCats = (p.expensesByCategory || []).map((c) => ({ label: c.category, value: c.total }));
      return `
        <div class="mb-5 grid grid-cols-2 gap-4 lg:grid-cols-5">
          ${metricCard('Total Sales', money(p.netRevenue), 'receipt')}
          ${metricCard('Cost of Sold Items', money(p.cogs), 'package')}
          ${metricCard('Item Profit', money(p.grossProfit), 'chart')}
          ${metricCard('Shop Bills', money(p.totalExpenses), 'creditCard')}
          ${metricCard('Net Profit', money(p.netProfit), 'wallet', true)}
        </div>
        <div class="mb-5 rounded-2xl border border-border bg-surface p-5">
          <h3 class="mb-2 font-display text-sm font-bold text-ink">Bills by Category</h3>
          ${renderBarChartSvg(expCats, { formatValue: money, color: '#DC2626', emptyText: 'No bills in this period.' })}
        </div>`;
    }
    if (activeTab === 'compare') {
      const cur = pnlData || {};
      const prv = prevPnlData || {};
      const al = alertsData || {};
      const periodLabel = activePreset === 'today' ? 'Today vs Yesterday' : activePreset === 'week' ? 'This Week vs Last Week' : activePreset === 'month' ? 'This Month vs Last Month' : 'Now vs Before';
      const deltaSub = (a, b, invertGood = false) => {
        const diff = +(Number(a || 0) - Number(b || 0)).toFixed(2);
        const dir = diff > 0 ? 'Up' : diff < 0 ? 'Down' : 'Same';
        const good = invertGood ? diff <= 0 : diff >= 0;
        const word = diff === 0 ? 'Same as before' : `${dir} ${money(Math.abs(diff))}`;
        return `Before: ${money(b)} · ${good ? '✓' : '!'} ${word}`;
      };
      const voidCnt = (al.voidedOrders || []).length;
      const voidTotal = (al.voidedOrders || []).reduce((s, o) => s + Number(o.total || 0), 0);
      const discCnt = (al.highDiscounts || []).length;
      const discTotal = (al.highDiscounts || []).reduce((s, o) => s + Number(o.discount_amount || 0), 0);
      const cashVarCnt = (al.cashVariances || []).length;
      const stockAdjCnt = (al.stockAdjustments || []).length;
      const totalProblems = voidCnt + discCnt + cashVarCnt + stockAdjCnt;

      const staffNames = (al.staffDue || []).slice(0, 3).map((s) => s.name).join(', ');
      const supNames = (al.unpaidSuppliers || []).slice(0, 3).map((s) => s.name).join(', ');
      const lowNames = (al.lowStockItems || []).slice(0, 3).map((i) => i.name).join(', ');

      return `
        <div class="mb-5">
          <div class="mb-3 flex items-center justify-between">
            <h3 class="font-display text-base font-bold text-ink">Sales Check (${esc(periodLabel)})</h3>
          </div>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            ${renderBentoStatCard({ label: 'Total Sales', value: money(cur.netRevenue), sub: deltaSub(cur.netRevenue, prv.netRevenue), hero: true })}
            ${renderBentoStatCard({ label: 'Net Profit', value: money(cur.netProfit), sub: deltaSub(cur.netProfit, prv.netProfit), variant: 'orb', valueClass: Number(cur.netProfit || 0) >= 0 ? 'text-emerald-400' : 'text-red-400' })}
            ${renderBentoStatCard({ label: 'Shop Bills', value: money(cur.totalExpenses), sub: deltaSub(cur.totalExpenses, prv.totalExpenses, true), variant: 'dashes' })}
            ${renderBentoStatCard({ label: 'Total Orders', value: String(cur.orderCount || 0), sub: `Before: ${prv.orderCount || 0} orders` })}
          </div>
        </div>

        <div class="mb-5 rounded-2xl border ${totalProblems > 0 ? 'border-red-500/35' : 'border-emerald-500/35'} bg-surface p-4">
          <div class="mb-3 flex items-center justify-between">
            <h3 class="font-display text-sm font-bold ${totalProblems > 0 ? 'text-red-400' : 'text-emerald-400'}">
              ${totalProblems > 0 ? `Check Problems (${totalProblems} Found)` : 'All Clear — No Problems Found'}
            </h3>
            <span class="text-xs text-ink-muted">Cancelled bills, big discounts, cash &amp; stock check</span>
          </div>
          <div class="grid grid-cols-2 gap-3 lg:grid-cols-4 text-xs">
            <div class="rounded-xl border border-border bg-surface-raised p-3">
              <div class="text-ink-muted">Cancelled Bills</div>
              <div class="mt-1 font-nums text-base font-bold ${voidCnt > 0 ? 'text-red-400' : 'text-emerald-400'}">${voidCnt} ${voidCnt > 0 ? `(${money(voidTotal)})` : '· OK'}</div>
            </div>
            <div class="rounded-xl border border-border bg-surface-raised p-3">
              <div class="text-ink-muted">Big Discounts</div>
              <div class="mt-1 font-nums text-base font-bold ${discCnt > 0 ? 'text-amber-400' : 'text-emerald-400'}">${discCnt} ${discCnt > 0 ? `(${money(discTotal)})` : '· OK'}</div>
            </div>
            <div class="rounded-xl border border-border bg-surface-raised p-3">
              <div class="text-ink-muted">Cash Missing / Extra</div>
              <div class="mt-1 font-nums text-base font-bold ${cashVarCnt > 0 ? 'text-red-400' : 'text-emerald-400'}">${cashVarCnt} ${cashVarCnt > 0 ? 'Found' : '· OK'}</div>
            </div>
            <div class="rounded-xl border border-border bg-surface-raised p-3">
              <div class="text-ink-muted">Stock Changed by Hand</div>
              <div class="mt-1 font-nums text-base font-bold ${stockAdjCnt > 0 ? 'text-amber-400' : 'text-emerald-400'}">${stockAdjCnt} ${stockAdjCnt > 0 ? 'Times' : '· OK'}</div>
            </div>
          </div>
        </div>

        <div class="mb-5 rounded-2xl border border-border bg-surface p-4">
          <h3 class="mb-3 font-display text-sm font-bold text-ink">Money to Pay &amp; Low Stock</h3>
          <div class="grid grid-cols-2 gap-3 lg:grid-cols-4 text-xs">
            <div class="rounded-xl border border-border bg-surface-raised p-3">
              <div class="text-ink-muted">Staff Pay Due</div>
              <div class="mt-1 font-nums text-base font-bold ${(al.staffDue || []).length > 0 ? 'text-red-400' : 'text-emerald-400'}">${(al.staffDue || []).length} staff</div>
              ${staffNames ? `<div class="mt-1 truncate text-[11px] text-ink-secondary">${esc(staffNames)}</div>` : ''}
            </div>
            <div class="rounded-xl border border-border bg-surface-raised p-3">
              <div class="text-ink-muted">Supplier Money Due</div>
              <div class="mt-1 font-nums text-base font-bold ${(al.unpaidSuppliers || []).length > 0 ? 'text-amber-400' : 'text-emerald-400'}">${money(cur.totalOutstandingPayables)}</div>
              ${supNames ? `<div class="mt-1 truncate text-[11px] text-ink-secondary">${esc(supNames)}</div>` : ''}
            </div>
            <div class="rounded-xl border border-border bg-surface-raised p-3">
              <div class="text-ink-muted">Unpaid Shop Bills</div>
              <div class="mt-1 font-nums text-base font-bold ${(al.unpaidExpenses || []).length > 0 ? 'text-amber-400' : 'text-emerald-400'}">${money(cur.unpaidBillsTotal)}</div>
              <div class="mt-1 text-[11px] text-ink-secondary">${(al.unpaidExpenses || []).length} unpaid bills</div>
            </div>
            <div class="rounded-xl border border-border bg-surface-raised p-3">
              <div class="text-ink-muted">Low Stock Items</div>
              <div class="mt-1 font-nums text-base font-bold ${(al.lowStockItems || []).length > 0 ? 'text-red-400' : 'text-emerald-400'}">${(al.lowStockItems || []).length} items</div>
              ${lowNames ? `<div class="mt-1 truncate text-[11px] text-ink-secondary">${esc(lowNames)}</div>` : ''}
            </div>
          </div>
        </div>`;
    }
    if (activeTab === 'staff') {
      const totalPayroll = (staffData || []).reduce((s, st) => s + Number(st.monthly_salary || 0), 0);
      const totalPaid = (staffData || []).reduce((s, st) => s + Number(st.pay_cycle === 'daily' ? st.paid_today : st.paid_this_month || 0), 0);
      const totalRem = (staffData || []).reduce((s, st) => s + Number(st.remaining_this_month || 0), 0);
      const dueCnt = (staffData || []).filter((st) => st.is_due).length;
      return `
        <div class="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-4">
          ${metricCard('Total Staff', String((staffData || []).length), 'users')}
          ${metricCard('Total Pay', money(totalPayroll), 'wallet')}
          ${metricCard('Paid', money(totalPaid), 'check')}
          ${metricCard('Left to Pay', `${money(totalRem)}${dueCnt > 0 ? ` (${dueCnt} Due)` : ''}`, 'creditCard', dueCnt > 0)}
        </div>`;
    }
    if (activeTab === 'budgets') {
      const t = reinvestData?.totals || {};
      const funds = reinvestData?.funds || [];
      const totalCash = Number(reinvestData?.totalCashAndBank || 0);
      const inBudgets = Number(reinvestData?.reservedFundsTotal || 0);
      const freeCash = Number(reinvestData?.availableFunds || 0);
      const stockProfit = Number(t.grossProfit || 0);
      const chartBars = funds.slice(0, 10).map((f) => ({ label: f.name, value: Math.max(0, Number(f.balance || 0)) }));
      return `
        <div class="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-4">
          ${renderBentoStatCard({ label: 'Total Cash & Bank', value: money(totalCash), hero: true })}
          ${renderBentoStatCard({ label: 'Money in Budgets', value: money(inBudgets), sub: `${funds.length} budgets`, variant: 'orb', valueClass: 'text-amber-400' })}
          ${renderBentoStatCard({ label: 'Free Cash', value: money(freeCash), sub: 'Not locked in budgets', variant: 'dashes', valueClass: 'text-emerald-400' })}
          ${renderBentoStatCard({ label: 'Stock Profit', value: money(stockProfit), valueClass: stockProfit >= 0 ? 'text-emerald-400' : 'text-red-400' })}
        </div>
        <div class="mb-5 rounded-2xl border border-border bg-surface p-5">
          <h3 class="mb-2 font-display text-sm font-bold text-ink">Money Left in Each Budget</h3>
          ${renderBarChartSvg(chartBars, { formatValue: money, color: '#E95420', emptyText: 'No budgets created yet.' })}
        </div>
        ${
          funds.length > 0
            ? `<div class="mb-5 overflow-x-auto rounded-2xl border border-border bg-surface p-4">
                <h3 class="mb-3 font-display text-sm font-bold text-ink">All Budgets Summary</h3>
                <table class="w-full text-left text-xs">
                  <thead class="border-b border-border uppercase text-ink-muted">
                    <tr><th class="px-3 py-2">Budget Name</th><th class="px-3 py-2">Item</th><th class="px-3 py-2 text-right">Added</th><th class="px-3 py-2 text-right">Spent</th><th class="px-3 py-2 text-right">Taken Out</th><th class="px-3 py-2 text-right">Left</th></tr>
                  </thead>
                  <tbody class="divide-y divide-border">
                    ${funds
                      .map((f) => `<tr><td class="px-3 py-2 font-semibold text-ink">${esc(f.name)}</td><td class="px-3 py-2 text-ink-secondary">${esc(f.item_name || f.category || 'General')}</td><td class="px-3 py-2 text-right font-nums">${money(f.allocated_total)}</td><td class="px-3 py-2 text-right font-nums">${money(f.spent_total)}</td><td class="px-3 py-2 text-right font-nums text-ink-muted">${money(f.released_total)}</td><td class="px-3 py-2 text-right font-nums font-bold text-accent">${money(f.balance)}</td></tr>`)
                      .join('')}
                  </tbody>
                </table>
              </div>`
            : ''
        }`;
    }
    if (activeTab === 'inventory') {
      const t = reinvestData?.totals || {};
      const rItems = reinvestData?.items || [];
      const chosen = selectedItemProfitId === 'all'
        ? null
        : rItems.find((it) => String(it.id) === String(selectedItemProfitId)) || null;
      const itemOpts = rItems.map((it) => `<option value="${it.id}" ${String(it.id) === String(selectedItemProfitId) ? 'selected' : ''}>${esc(it.name)}</option>`).join('');
      const stockWorth = chosen ? Number(chosen.remaining_value || 0) : Number(t.remainingInventoryValue || 0);
      const salesRev = chosen ? Number(chosen.total_sold_revenue || 0) : Number(t.salesRevenue || 0);
      const itemCost = chosen ? Number(chosen.total_cogs || 0) : Number(t.cogs || 0);
      const itemProfit = chosen ? Number(chosen.gross_profit || 0) : Number(t.grossProfit || 0);
      const chartBars = chosen
        ? [
            { label: 'Sales', value: salesRev },
            { label: 'Cost', value: itemCost },
            { label: 'Profit', value: Math.max(0, itemProfit) },
            { label: 'Stock Worth', value: stockWorth },
          ]
        : rItems.slice(0, 10).map((i) => ({ label: i.name, value: Math.max(0, Number(i.gross_profit || 0)) }));

      return `
        <div class="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-surface p-3.5">
          <div>
            <span class="text-xs font-bold uppercase tracking-wider text-ink-muted">Track 1 Item Separately (e.g. Coke)</span>
          </div>
          <select id="rep-item-filter" class="rounded-xl border border-border bg-surface-raised px-3 py-1.5 text-sm font-semibold text-ink">
            <option value="all" ${selectedItemProfitId === 'all' ? 'selected' : ''}>All Items</option>
            ${itemOpts}
          </select>
        </div>
        <div class="mb-5 grid grid-cols-2 gap-4 lg:grid-cols-4">
          ${metricCard(chosen ? `${chosen.name} Profit` : 'Total Item Profit', money(itemProfit), 'chart', true)}
          ${metricCard(chosen ? `${chosen.name} Sales` : 'Item Sales', money(salesRev), 'receipt')}
          ${metricCard(chosen ? `${chosen.name} Cost` : 'Cost of Items Sold', money(itemCost), 'package')}
          ${metricCard('Stock Worth', money(stockWorth), 'wallet')}
        </div>
        <div class="mb-5 rounded-2xl border border-border bg-surface p-5">
          <h3 class="mb-2 font-display text-sm font-bold text-ink">${chosen ? `${esc(chosen.name)} — Sales vs Cost vs Profit` : 'Top Items by Profit'}</h3>
          ${renderBarChartSvg(chartBars, { formatValue: money, color: '#FACC15', emptyText: 'No item sales data yet.' })}
        </div>`;
    }
    if (activeTab === 'budgets') {
      const actionMap = {
        allocate: 'Money Set Aside',
        spend: 'Bought Stock',
        transfer_in: 'Moved In',
        transfer_out: 'Moved Out',
        release: 'Taken Out',
      };
      const headers = ['Date', 'Budget', 'Action', 'Amount (PKR)', 'Money Left', 'Notes'];
      const rows = (fundTxnsData || [])
        .map((t) => [String(t.created_at).slice(0, 16), t.fund_name || '', actionMap[t.txn_type] || t.txn_type, Number(t.amount || 0), Number(t.balance_after || 0), t.notes || ''])
        .filter(filterRow);
      return {
        title: 'Invest & Budgets History',
        headers,
        rows,
        summary: [
          ['Total Cash & Bank', money(reinvestData?.totalCashAndBank)],
          ['Money in Budgets', money(reinvestData?.reservedFundsTotal)],
          ['Free Cash', money(reinvestData?.availableFunds)],
        ],
      };
    }
    if (activeTab === 'accounts') {
      const acctBars = accountsData.map((a) => ({ label: a.name, value: Math.max(0, Number(a.current_balance) || 0) }));
      return `
        <div class="mb-5 rounded-2xl border border-border bg-surface p-5">
          <h3 class="mb-2 font-display text-sm font-bold text-ink">Current Account Balances</h3>
          ${renderBarChartSvg(acctBars, { formatValue: money, color: '#16A34A', emptyText: 'No accounts found.' })}
        </div>`;
    }
    return '';
  }

  function wireEvents(exp) {
    root.querySelectorAll('.preset-btn').forEach((btn) =>
      btn.addEventListener('click', () => {
        activePreset = btn.dataset.preset;
        currentRange = presetRange(activePreset, dayStartTime);
        loadAll();
      })
    );
    const applyCustomDates = () => {
      const s = root.querySelector('#range-start').value;
      const e = root.querySelector('#range-end').value;
      if (s && e) {
        activePreset = 'custom';
        currentRange = businessRangeFromDates(s, e, dayStartTime);
        loadAll();
      }
    };
    root.querySelector('#range-start')?.addEventListener('change', applyCustomDates);
    root.querySelector('#range-end')?.addEventListener('change', applyCustomDates);
    root.querySelector('#rep-item-filter')?.addEventListener('change', (e) => {
      selectedItemProfitId = e.target.value;
      render();
    });
    root.querySelector('#rep-search')?.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      render();
    });
    root.querySelector('#rep-clear-hl')?.addEventListener('click', () => {
      highlightedKey = null;
      render();
    });
    root.querySelectorAll('[data-hl-key]').forEach((row) =>
      row.addEventListener('click', () => {
        const k = row.dataset.hlKey;
        highlightedKey = highlightedKey === k ? null : k;
        render();
      })
    );

    const fileBase = `${exp.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${toLocalDateKey(new Date())}`;
    root.querySelector('#exp-whatsapp')?.addEventListener('click', async () => {
      const s = toDateInputValue(currentRange.start, dayStartTime);
      const e = toDateInputValue(currentRange.end, dayStartTime);
      const p = pnlData || {};
      const al = alertsData || {};
      const lines = [
        `*POS Daily Closing Summary*`,
        `Period: ${s === e ? s : `${s} to ${e}`}`,
        `Orders: ${p.orderCount || 0}`,
        `Net Sales: ${money(p.netRevenue)}`,
        `Cost of Sold Items: ${money(p.cogs)}`,
        `Shop Expenses: ${money(p.totalExpenses)}`,
        `*Net Profit: ${money(p.netProfit)}*`,
        `Cash & Bank: ${money(p.totalCashAndBank)} (Cash in Hand: ${money(p.cashInHand)})`,
        `Alerts: ${(al.voidedOrders || []).length} voided bills · ${(al.highDiscounts || []).length} high discounts · ${(al.staffDue || []).length} staff salaries due · ${(al.lowStockItems || []).length} low stock`,
      ];
      try {
        await navigator.clipboard.writeText(lines.join('\n'));
        toaster.success('WhatsApp daily summary copied!');
      } catch {
        toaster.error('Could not copy to clipboard.');
      }
    });
    root.querySelector('#exp-xlsx')?.addEventListener('click', () => {
      exportToXlsx(fileBase, exp.title, exp.headers, exp.rows);
      toaster.success(`Exported ${fileBase}.xlsx`);
    });
    root.querySelector('#exp-csv')?.addEventListener('click', () => {
      exportToCsv(fileBase, exp.headers, exp.rows);
      toaster.success(`Exported ${fileBase}.csv`);
    });
    root.querySelector('#exp-pdf')?.addEventListener('click', () => {
      const s = toDateInputValue(currentRange.start, dayStartTime);
      const e = toDateInputValue(currentRange.end, dayStartTime);
      exportToPdf(exp.title, `Period: ${s} to ${e}`, exp.headers, exp.rows, exp.summary);
    });
    const pg = paginateArray(exp.rows, repPage, repPageSize);
    wirePaginationBar(root, {
      idPrefix: 'rep-pg',
      page: pg.page,
      totalPages: pg.totalPages,
      onPageChange: (next) => {
        repPage = next;
        render();
      },
      onPageSizeChange: (nextSize) => {
        repPageSize = nextSize;
        repPage = 1;
        render();
      },
    });
  }

  (async () => {
    try {
      const settings = await posApi.settings.getAll();
      dayStartTime = settings.day_start_time || '00:00';
      currentRange = presetRange('today', dayStartTime);
      await loadAll();
    } catch (err) {
      toaster.error('Failed to load reports: ' + err.message);
    }
  })();

  return root;
}
