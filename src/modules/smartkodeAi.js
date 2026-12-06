'use strict';

import { posApi } from '../shell/posApi.js';
import { iconMarkup } from '../shell/icons.js';
import { attachRippleAll } from '../shell/ripple.js';
import { toaster } from '../shell/toast.js';
import { confirmAction } from '../shell/confirmDialog.js';
import { renderCategorySidebar } from '../shell/categorySidebar.js';
import { renderBentoStatCard, getMinimalDecorVariant } from './shared/bentoCard.js';
import { renderLineAreaChart, renderBarChart, renderHorizontalBars } from './shared/miniChart.js';
import { formatPkr, pkrWordsHint } from './shared/pkrFormat.js';
import { getBusinessDayStart, formatLocal } from '../shell/businessDay.js';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function formatInlineMd(escapedText) {
  return escapedText
    .replace(/&lt;br\s*\/?&gt;/gi, '<br />')
    .replace(/`([^`]+)`/g, '<code class="rounded bg-surface-elevated px-1.5 py-0.5 text-[12px] text-accent">$1</code>')
    .replace(/\*\*(.+?)\*\*/g, '<strong class="font-semibold text-ink">$1</strong>')
    .replace(/(^|[^\*])\*([^\*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
}

function formatAiMarkdown(raw) {
  const lines = String(raw ?? '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(esc(lines[i]));
        i++;
      }
      i++;
      out.push(`<pre class="my-2 overflow-x-auto rounded-xl border border-border bg-surface-main p-3 text-xs text-ink-secondary"><code>${codeLines.join('\n')}</code></pre>`);
      continue;
    }

    // Markdown table: | col1 | col2 | followed by |---|---|
    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      const parseCells = (row) =>
        row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => formatInlineMd(esc(c.trim())));
      const headers = parseCells(line);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        bodyRows.push(parseCells(lines[i]));
        i++;
      }
      out.push(`
        <div class="my-3 overflow-x-auto rounded-xl border border-border">
          <table class="w-full border-collapse text-left text-xs">
            <thead class="bg-surface-elevated text-ink">
              <tr>${headers.map((h) => `<th class="border-b border-border px-3 py-2 font-bold">${h}</th>`).join('')}</tr>
            </thead>
            <tbody class="divide-y divide-border/60">
              ${bodyRows.map((r) => `<tr class="hover:bg-surface-elevated/40">${r.map((c) => `<td class="px-3 py-2 align-top text-ink-secondary">${c}</td>`).join('')}</tr>`).join('')}
            </tbody>
          </table>
        </div>`);
      continue;
    }

    // Horizontal rule
    if (/^[-*_]{3,}$/.test(trimmed)) {
      out.push('<hr class="my-3 border-border/70" />');
      i++;
      continue;
    }

    // Headings
    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const cls = level <= 2 ? 'mt-3 mb-1.5 font-display text-base font-bold text-ink' : 'mt-2.5 mb-1 font-display text-sm font-bold text-accent';
      out.push(`<h${level} class="${cls}">${formatInlineMd(esc(hMatch[2]))}</h${level}>`);
      i++;
      continue;
    }

    // Unordered list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(`<li>${formatInlineMd(esc(lines[i].trim().replace(/^[-*•]\s+/, '')))}</li>`);
        i++;
      }
      out.push(`<ul class="my-1.5 list-disc space-y-1 pl-5 text-ink-secondary">${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${formatInlineMd(esc(lines[i].trim().replace(/^\d+\.\s+/, '')))}</li>`);
        i++;
      }
      out.push(`<ol class="my-1.5 list-decimal space-y-1 pl-5 text-ink-secondary">${items.join('')}</ol>`);
      continue;
    }

    // Blank line
    if (!trimmed) {
      i++;
      continue;
    }

    // Regular paragraph
    out.push(`<p class="my-1 leading-relaxed">${formatInlineMd(esc(line))}</p>`);
    i++;
  }

  return out.join('');
}

function money(n) {
  return formatPkr(n);
}

function num(n) {
  return Number(n || 0).toLocaleString('en-PK');
}

function compactAxisMoney(n) {
  const v = Math.round(Number(n) || 0);
  if (Math.abs(v) >= 100000) return `${+(v / 100000).toFixed(1)}L`;
  if (Math.abs(v) >= 1000) return `${+(v / 1000).toFixed(0)}k`;
  return String(v);
}

/** Reads a reply aloud. Never throws: speech is a bonus, it must never break the answer itself. */
function speakAssistantText(text, { enabled = false, lang = 'en' } = {}) {
  try {
    if (!enabled || !('speechSynthesis' in window) || !String(text || '').trim()) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(String(text));
    u.lang = lang === 'ur' ? 'ur-PK' : 'en-US';
    u.rate = 1;
    window.speechSynthesis.speak(u);
  } catch {
    /* no voice available on this PC - stay silent */
  }
}

function stopAssistantSpeech() {
  try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
}

const DATE_RANGES = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: '7d', label: 'Last 7 Days' },
  { key: '30d', label: 'Last 30 Days' },
  { key: 'this_month', label: 'This Month' },
  { key: 'last_month', label: 'Last Month' },
  { key: 'custom', label: 'Custom' },
];

const AI_CHIPS = {
  ur: [
    'Mere business mein ab kya ho raha hai?',
    'Is period ka net profit aur kharcha kaisa raha?',
    'Sab se zyada aur kam biknay walay items kaun se hain?',
    'Peak rush hours kaun se hain?',
    'Kam aanay walay regular customers ka haal batayein',
    'Sales aur growth barhanay ke liye kya karein?',
  ],
  en: [
    'What is happening in my business right now?',
    'How are my net profit and expenses looking?',
    'Which are my top and low performing items?',
    'What are my peak business rush hours?',
    'How are repeat and declining regular customers doing?',
    'How can I improve sales and growth?',
  ],
};

function computeDateRange(preset, dayStartTime, customStart, customEnd) {
  const now = new Date();
  const todayStart = getBusinessDayStart(now, dayStartTime || '00:00');
  const addDays = (d, n) => {
    const x = new Date(d);
    x.setDate(x.getDate() + n);
    return x;
  };

  let start;
  let end = now;
  let prevStart;
  let prevEnd;

  if (preset === 'today') {
    start = todayStart;
    prevStart = addDays(todayStart, -1);
    prevEnd = todayStart;
  } else if (preset === 'yesterday') {
    start = addDays(todayStart, -1);
    end = todayStart;
    prevStart = addDays(todayStart, -2);
    prevEnd = start;
  } else if (preset === '7d') {
    start = addDays(todayStart, -6);
    prevStart = addDays(start, -7);
    prevEnd = start;
  } else if (preset === 'this_month') {
    start = new Date(now.getFullYear(), now.getMonth(), 1, todayStart.getHours(), todayStart.getMinutes(), 0);
    prevStart = new Date(now.getFullYear(), now.getMonth() - 1, 1, todayStart.getHours(), todayStart.getMinutes(), 0);
    prevEnd = start;
  } else if (preset === 'last_month') {
    start = new Date(now.getFullYear(), now.getMonth() - 1, 1, todayStart.getHours(), todayStart.getMinutes(), 0);
    end = new Date(now.getFullYear(), now.getMonth(), 1, todayStart.getHours(), todayStart.getMinutes(), 0);
    prevStart = new Date(now.getFullYear(), now.getMonth() - 2, 1, todayStart.getHours(), todayStart.getMinutes(), 0);
    prevEnd = start;
  } else if (preset === 'custom' && customStart && customEnd) {
    start = new Date(`${customStart}T00:00:00`);
    end = new Date(`${customEnd}T23:59:59`);
    const spanMs = Math.max(86400000, end.getTime() - start.getTime());
    prevEnd = start;
    prevStart = new Date(start.getTime() - spanMs);
  } else {
    start = addDays(todayStart, -29);
    prevStart = addDays(start, -30);
    prevEnd = start;
  }

  return {
    startDate: formatLocal(start),
    endDate: formatLocal(end),
    prevStartDate: formatLocal(prevStart),
    prevEndDate: formatLocal(prevEnd),
  };
}

function detectGoalSuggestion(userText) {
  const raw = String(userText || '').trim();
  const lower = raw.toLowerCase();
  const hasGoalIntent = /(goal|target|karna|chahiye|reach|pohnch|set|banana|banao|increase|barhana)/.test(lower);
  if (!hasGoalIntent) return null;

  // Match number + optional scale word (e.g. "5 lakh", "50 hazar", "1.5 crore", "200k", "50,000")
  const numMatch = lower.match(/(\d+(?:[.,]\d+)?)\s*(crore|lakh|lac|hazar|k)?\b/);
  if (!numMatch) return null;
  let val = parseFloat(numMatch[1].replace(/,/g, ''));
  if (!Number.isFinite(val) || val <= 0) return null;
  const unit = numMatch[2] || '';
  if (unit === 'crore') val *= 10000000;
  else if (unit === 'lakh' || unit === 'lac') val *= 100000;
  else if (unit === 'hazar' || unit === 'k') val *= 1000;
  val = Math.round(val);
  if (val < 5) return null;

  let metric = 'sales';
  let label = 'Sales';
  if (/(profit|munafa|bachat)/.test(lower)) {
    metric = 'profit';
    label = 'Net Profit';
  } else if (/(order|orders)/.test(lower)) {
    metric = 'orders';
    label = 'Orders';
  } else if (/(customer|customers|grahak)/.test(lower)) {
    metric = 'customers';
    label = 'Customers';
  } else if (/(aov|average|bill|ticket|spend)/.test(lower)) {
    metric = 'aov';
    label = 'Avg Order';
  }

  const isMoney = metric === 'sales' || metric === 'profit' || metric === 'aov';
  const valStr = isMoney ? `Rs. ${val.toLocaleString('en-PK')}` : val.toLocaleString('en-PK');
  return {
    title: `${label} Goal: ${valStr}`,
    metric,
    targetValue: val,
  };
}

export function renderSmartKodeAi() {
  const root = document.createElement('div');
  root.className = 'flex h-full w-full flex-col overflow-hidden bg-surface-main';

  // Outer dashboard UI stays clean English; AI Assistant chat defaults to Roman Urdu ('ur')
  let assistantLang = 'ur';
  let initialTab = 'assistant';
  try {
    const requested = sessionStorage.getItem('smartkode_ai_open_tab');
    if (requested && ['assistant', 'goals', 'predictions'].includes(requested)) {
      initialTab = requested;
      sessionStorage.removeItem('smartkode_ai_open_tab');
    }
  } catch {}
  let activeTab = initialTab;
  let datePreset = '30d';
  let customStart = '';
  let customEnd = '';
  let dayStartTime = '00:00';

  const CHAT_STORAGE_KEY = 'smartkode_ai_threads_v1';

  function loadThreads() {
    try {
      const raw = localStorage.getItem(CHAT_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveThreads(threads) {
    try {
      const capped = threads.slice(0, 50).map((t) => ({
        ...t,
        messages: Array.isArray(t.messages) ? t.messages.slice(-60) : [],
      }));
      localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(capped));
    } catch {
      // Ignore storage quota errors
    }
  }

  function creditResetCountdown() {
    const now = new Date();
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0);
    const diffMs = Math.max(0, nextMidnight.getTime() - now.getTime());
    const hrs = Math.floor(diffMs / 3600000);
    const mins = Math.floor((diffMs % 3600000) / 60000);
    return `${hrs}h ${mins}m`;
  }

  let dashboardData = null;
  let predictionData = null;
  let goalsList = [];
  let savedThreads = loadThreads();
  let activeThreadId = savedThreads[0]?.id || null;
  let chatHistory = savedThreads[0]?.messages ? [...savedThreads[0].messages] : [];
  let showHistoryDrawer = false;
  let aiStatusMeta = null;
  let isAsking = false;
  let ttsEnabled = false;

  function persistCurrentThread() {
    if (chatHistory.length === 0) return;
    const firstUser = chatHistory.find((m) => m.role === 'user')?.content || 'New Chat';
    const title = firstUser.length > 42 ? `${firstUser.slice(0, 42)}…` : firstUser;
    const nowIso = new Date().toISOString();
    if (!activeThreadId) {
      activeThreadId = `chat_${Date.now()}`;
      savedThreads.unshift({ id: activeThreadId, title, updatedAt: nowIso, messages: [...chatHistory] });
    } else {
      const idx = savedThreads.findIndex((t) => t.id === activeThreadId);
      const updated = { id: activeThreadId, title, updatedAt: nowIso, messages: [...chatHistory] };
      if (idx >= 0) savedThreads[idx] = updated;
      else savedThreads.unshift(updated);
    }
    saveThreads(savedThreads);
  }

  let predParams = {
    extraCustomersPerDay: 20,
    testAvgSpending: 0,
    horizonDays: 30,
    customDays: 45,
  };

  async function loadAll() {
    const settings = await posApi.settings.getAll().catch(() => ({}));
    dayStartTime = settings.day_start_time || '00:00';
    const range = computeDateRange(datePreset, dayStartTime, customStart, customEnd);
    const [dash, goals, aiCfg] = await Promise.all([
      posApi.smartkodeAi.getDashboard({ ...range, lang: 'en' }),
      posApi.smartkodeAi.listGoals(),
      posApi.smartkodeAi.getSettings().catch(() => null),
    ]);
    dashboardData = dash;
    goalsList = goals || [];
    aiStatusMeta = aiCfg;

    predictionData = await posApi.smartkodeAi.runPrediction({
      extraCustomersPerDay: predParams.extraCustomersPerDay,
      customAvgSpend: predParams.testAvgSpending || null,
      horizonDays: predParams.horizonDays === 'custom' ? predParams.customDays : predParams.horizonDays,
      lang: 'en',
    });

    if (!predParams.testAvgSpending && predictionData?.assumptions?.historicalAov) {
      predParams.testAvgSpending = Math.round(predictionData.assumptions.historicalAov);
    }

    renderShell();
  }

  function renderPredictionsTab() {
    if (!predictionData) return '';
    const a = predictionData.assumptions;
    const b = predictionData.baseline;
    const sc = predictionData.scenario;
    const horizonButtonsHtml = [
      { k: 1, l: '24h' },
      { k: 7, l: '7 Days' },
      { k: 30, l: '30 Days' },
      { k: 90, l: '90 Days' },
      { k: 'custom', l: 'Custom' },
    ]
      .map((h) => {
        const cls = predParams.horizonDays === h.k ? 'border-accent bg-accent text-black' : 'border-border bg-elevated text-ink-secondary';
        return `<button type="button" data-horizon="${h.k}" class="pred-horizon-btn rounded-lg border px-2.5 py-1 text-xs font-semibold ${cls}">${h.l}</button>`;
      })
      .join('');
    const customDaysHtml = predParams.horizonDays === 'custom'
      ? `<input id="pred-custom-days" type="number" min="1" max="365" value="${predParams.customDays}" class="w-full rounded-xl border border-border bg-elevated px-3 py-1.5 text-sm text-ink" placeholder="Days (1-365)" />`
      : '';

    return `
      <div class="space-y-5">
        <div class="rounded-2xl border border-accent/25 bg-accent/5 px-4 py-3 text-xs text-ink-secondary">
          <strong class="text-ink">Scenario Estimate:</strong> ${esc(predictionData.explanation)}
        </div>

        <div class="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <section class="rounded-2xl border border-border bg-surface p-4 space-y-2.5">
            <h3 class="font-display text-sm font-bold text-ink">1. Customer Growth</h3>
            <p class="text-xs text-ink-muted">Baseline: ${a.avgOrdersPerDay} orders/day · ${money(a.historicalAov)}/bill</p>
            <label class="block text-xs font-medium text-ink-secondary">Extra customers per day (+)</label>
            <input id="pred-extra-cust" type="number" min="0" max="1000" value="${predParams.extraCustomersPerDay}"
              class="w-full rounded-xl border border-border bg-elevated px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none" />
            <div class="flex justify-between pt-1 text-xs">
              <span class="text-ink-muted">Est. Daily Lift:</span>
              <strong class="text-accent">${esc(money(sc.additionalDailySales))}</strong>
            </div>
          </section>

          <section class="rounded-2xl border border-border bg-surface p-4 space-y-2.5">
            <h3 class="font-display text-sm font-bold text-ink">2. Average Spending</h3>
            <p class="text-xs text-ink-muted">Historical avg: ${money(a.historicalAov)}</p>
            <label class="block text-xs font-medium text-ink-secondary">Target avg spending (Rs.)</label>
            <input id="pred-avg-spend" type="number" min="50" max="50000" value="${predParams.testAvgSpending || Math.round(a.historicalAov)}"
              class="w-full rounded-xl border border-border bg-elevated px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none" />
            <div class="flex justify-between pt-1 text-xs">
              <span class="text-ink-muted">Est. Gross Margin:</span>
              <strong class="text-emerald-400">${a.grossMarginPct}%</strong>
            </div>
          </section>

          <section class="rounded-2xl border border-border bg-surface p-4 space-y-3">
            <h3 class="font-display text-sm font-bold text-ink">3. Forecast Horizon</h3>
            <div class="flex flex-wrap gap-1.5">
              ${horizonButtonsHtml}
            </div>
            ${customDaysHtml}
            <button type="button" id="pred-run-btn" class="ripple-host w-full rounded-xl bg-accent px-4 py-2 text-xs font-bold text-black hover:opacity-90">
              Recalculate Forecast
            </button>
          </section>
        </div>

        <div class="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
          ${renderBentoStatCard({ label: 'Baseline Sales', value: money(b.expectedSales), sub: pkrWordsHint(b.expectedSales) || `${predictionData.horizonDays} days`, variant: getMinimalDecorVariant(0) })}
          ${renderBentoStatCard({ label: 'Scenario Sales', value: money(sc.expectedSales), sub: pkrWordsHint(sc.expectedSales) || `${predictionData.horizonDays} days`, variant: getMinimalDecorVariant(1), hero: true })}
          ${renderBentoStatCard({ label: 'Scenario Est. Profit', value: money(sc.expectedProfit), sub: pkrWordsHint(sc.expectedProfit) || `Margin ~${a.grossMarginPct}%`, variant: getMinimalDecorVariant(2) })}
          ${renderBentoStatCard({ label: 'Expected Orders', value: num(b.expectedOrders), sub: `${a.avgOrdersPerDay}/day avg`, variant: getMinimalDecorVariant(3) })}
        </div>

        <section class="rounded-2xl border border-border bg-surface p-5">
          <h3 class="mb-3 font-display text-sm font-bold text-ink">Baseline vs Scenario Forecast</h3>
          ${renderLineAreaChart(predictionData.forecastSeries || [], {
            keys: ['baseline', 'scenario'],
            labels: ['Baseline Sales', 'Scenario Sales'],
            colors: ['#94A3B8', '#FACC15'],
            formatValue: compactAxisMoney,
          })}
        </section>

        <section class="rounded-2xl border border-border bg-surface p-5">
          <h3 class="mb-3 font-display text-sm font-bold text-ink">30-Day Growth Scenarios</h3>
          <div class="overflow-x-auto">
            <table class="w-full text-left text-xs">
              <thead>
                <tr class="border-b border-border text-ink-muted">
                  <th class="py-2 pr-4">Scenario</th>
                  <th class="py-2 pr-4">Projected 30d Sales</th>
                  <th class="py-2">Projected 30d Profit</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-border/60">
                ${(predictionData.scenarios30 || []).map((s) => `
                  <tr>
                    <td class="py-2.5 pr-4 font-semibold text-ink">${esc(s.name)}</td>
                    <td class="py-2.5 pr-4 font-nums text-ink">${esc(money(s.sales))} <span class="text-[10px] text-ink-muted">${esc(pkrWordsHint(s.sales))}</span></td>
                    <td class="py-2.5 font-nums text-emerald-400">${esc(money(s.profit))} <span class="text-[10px] text-ink-muted">${esc(pkrWordsHint(s.profit))}</span></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </section>
      </div>`;
  }

  function renderGoalsTab() {
    return `
      <div class="space-y-5">
        <section class="rounded-2xl border border-border bg-surface p-5 space-y-4">
          <h3 class="font-display text-sm font-bold text-ink">Set a New Business Goal</h3>
          <div class="grid grid-cols-1 gap-3 md:grid-cols-4">
            <input id="goal-title" type="text" placeholder="Goal title (e.g. Monthly Sales 5 Lakh)"
              class="rounded-xl border border-border bg-elevated px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none md:col-span-2" />
            <select id="goal-metric" class="rounded-xl border border-border bg-elevated px-3 py-2 text-sm text-ink">
              <option value="sales">Total Sales (30d)</option>
              <option value="profit">Net Profit (30d)</option>
              <option value="orders">Total Orders (30d)</option>
              <option value="customers">Active Customers (30d)</option>
              <option value="aov">Avg Order Value</option>
            </select>
            <input id="goal-target" type="number" min="1" placeholder="Target value"
              class="rounded-xl border border-border bg-elevated px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none" />
          </div>
          <div class="flex items-center justify-between gap-3">
            <input id="goal-deadline" type="date" class="rounded-xl border border-border bg-elevated px-3 py-2 text-xs text-ink" />
            <button type="button" id="goal-add-btn" class="ripple-host rounded-xl bg-accent px-5 py-2 text-xs font-bold text-black hover:opacity-90">
              Save Goal
            </button>
          </div>
        </section>

        <section class="space-y-3">
          <h3 class="font-display text-sm font-bold text-ink">Active Business Goals</h3>
          ${goalsList.length === 0
            ? '<div class="rounded-2xl border border-border bg-surface p-6 text-center text-xs text-ink-muted">No business goals added yet.</div>'
            : `<div class="grid grid-cols-1 gap-4 md:grid-cols-2">
                ${goalsList.map((g) => {
                  const isMoneyMetric = g.metric === 'sales' || g.metric === 'profit' || g.metric === 'aov';
                  const curTxt = isMoneyMetric ? money(g.currentValue) : num(g.currentValue);
                  const tgtTxt = isMoneyMetric ? money(g.target_value) : num(g.target_value);
                  return `
                    <div class="rounded-2xl border border-border bg-surface p-4 space-y-2.5">
                      <div class="flex items-start justify-between gap-2">
                        <div>
                          <h4 class="font-display text-sm font-bold text-ink">${esc(g.title)}</h4>
                          <p class="text-[11px] uppercase tracking-wider text-ink-muted">${esc(g.metric)}${g.deadline ? ` · Due ${esc(g.deadline)}` : ''}</p>
                        </div>
                        <button type="button" data-del-goal="${g.id}" class="rounded-lg border border-red-500/30 px-2 py-1 text-[11px] font-semibold text-red-400 hover:bg-red-500/10">Delete</button>
                      </div>
                      <div class="flex items-center justify-between text-xs">
                        <span class="text-ink-secondary">${esc(curTxt)} / <strong class="text-ink">${esc(tgtTxt)}</strong></span>
                        <span class="font-bold text-accent">${g.progressPct}%</span>
                      </div>
                      <div class="h-2 w-full overflow-hidden rounded-full bg-surface-elevated">
                        <div class="h-full rounded-full bg-accent transition-all" style="width:${Math.min(100, g.progressPct)}%"></div>
                      </div>
                    </div>`;
                }).join('')}
              </div>`}
        </section>
      </div>`;
  }

  function renderAssistantTab() {
    const isUr = assistantLang === 'ur';
    const hasLiveKey = Boolean(aiStatusMeta?.hasGeminiKey);
    const used = aiStatusMeta?.usageToday ?? 0;
    const limit = aiStatusMeta?.dailyLimit ?? 50;
    const remaining = Math.max(0, limit - used);
    const resetIn = creditResetCountdown();
    const creditPill = hasLiveKey
      ? `${remaining}/${limit} left · Resets in ${resetIn}`
      : `Offline BI · Resets in ${resetIn}`;

    const historySidebarHtml = showHistoryDrawer ? `
      <aside class="flex h-full w-72 shrink-0 flex-col overflow-hidden border-l border-border bg-surface">
        <div class="flex items-center justify-between border-b border-border px-4 py-3">
          <span class="font-display text-xs font-bold uppercase tracking-wider text-ink">Chat History (${savedThreads.length})</span>
          <button type="button" id="ai-close-history-btn" title="Close history" class="rounded-lg p-1 text-xs text-ink-muted hover:bg-surface-elevated hover:text-ink">✕</button>
        </div>
        <div class="flex-1 space-y-1 overflow-y-auto p-2.5">
          ${savedThreads.length === 0
            ? '<p class="py-10 text-center text-xs text-ink-muted">No saved chats yet.</p>'
            : savedThreads.map((t) => {
                const isCur = t.id === activeThreadId;
                const msgCount = Array.isArray(t.messages) ? t.messages.length : 0;
                return `
                  <div class="group flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-xs transition-colors ${isCur ? 'bg-accent/15 text-accent' : 'text-ink-secondary hover:bg-surface-elevated hover:text-ink'}">
                    <button type="button" data-open-thread="${esc(t.id)}" class="min-w-0 flex-1 text-left">
                      <p class="truncate font-semibold">${esc(t.title)}</p>
                      <p class="mt-0.5 text-[10px] opacity-65">${msgCount} messages</p>
                    </button>
                    <button type="button" data-del-thread="${esc(t.id)}" title="Delete chat"
                      class="shrink-0 rounded-md p-1 opacity-55 transition-opacity hover:bg-red-500/15 hover:text-red-400 group-hover:opacity-100">
                      <span class="block h-3.5 w-3.5">${iconMarkup('trash')}</span>
                    </button>
                  </div>`;
              }).join('')}
        </div>
      </aside>` : '';

    const emptyCardsHtml = AI_CHIPS[assistantLang].slice(0, 4).map((q) => `
      <button type="button" data-chip="${esc(q)}"
        class="ai-chip group flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface p-3 text-left transition-all hover:border-accent/50 hover:bg-surface-elevated hover:text-ink">
        <span class="text-xs font-medium leading-relaxed text-ink-secondary group-hover:text-ink">${esc(q)}</span>
        <span class="h-4 w-4 shrink-0 text-ink-muted group-hover:text-accent">${iconMarkup('chevronRight')}</span>
      </button>`).join('');

    const messagesHtml = chatHistory.map((m, idx) => {
      if (m.role === 'user') {
        return `
          <div class="flex justify-end mb-4">
            <div class="max-w-[80%] rounded-2xl rounded-bl-lg bg-accent px-4 py-3 text-sm font-medium leading-relaxed text-accent-ink shadow-card">
              <div class="whitespace-pre-wrap">${esc(m.content)}</div>
              <div class="mt-2 flex justify-end gap-2 text-[10px] text-accent-ink/80">
                <button type="button" data-copy-idx="${idx}" class="px-1.5 hover:underline hover:text-accent-ink">Copy</button>
              </div>
            </div>
          </div>`;
      }
      const isLastAssistant = idx === chatHistory.length - 1;
      return `
        <div class="group flex items-start gap-3 mb-4">
          <div class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-accent/30 bg-accent/15 text-accent">
            <span class="h-4 w-4">${iconMarkup('sparkles')}</span>
          </div>
          <div class="min-w-0 flex-1 space-y-1.5">
            ${m.notice ? `<div class="inline-flex items-center gap-1.5 rounded-lg border border-accent/30 bg-accent/10 px-2.5 py-1 text-[11px] font-medium text-accent">${esc(m.notice)}</div>` : ''}
            <div class="rounded-2xl rounded-tr-lg border border-border bg-surface px-4 py-3 text-sm leading-relaxed text-ink">
              ${formatAiMarkdown(m.content)}
            </div>
            ${
              m.goalSuggestion
                ? `<div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent/35 bg-accent/10 px-3.5 py-2.5 text-xs">
                     <div>
                       <span class="font-bold text-ink">Goal Suggestion: ${esc(m.goalSuggestion.title)}</span>
                       <span class="ml-1.5 text-[11px] uppercase text-ink-muted">(${esc(m.goalSuggestion.metric)})</span>
                     </div>
                     ${
                       m.goalSaved
                         ? `<button type="button" data-goto-goals class="rounded-lg bg-emerald-500/20 px-3 py-1 font-bold text-emerald-400 hover:bg-emerald-500/30">✓ Saved · View Goals →</button>`
                         : `<button type="button" data-save-goal-idx="${idx}" class="rounded-lg bg-accent px-3 py-1 font-bold text-accent-ink hover:bg-accent-hover">+ Save to Goals</button>`
                     }
                   </div>`
                : ''
            }
            <div class="flex items-center gap-3 px-1 text-[11px] text-ink-muted mt-1 opacity-60 transition-opacity group-hover:opacity-100">
              <button type="button" data-copy-idx="${idx}" class="ai-copy-btn hover:text-ink transition-colors">Copy</button>
              <button type="button" data-speak-idx="${idx}" title="Read aloud" class="hover:text-accent transition-colors">
                <span class="block h-3.5 w-3.5">${iconMarkup('speaker')}</span>
              </button>
              ${isLastAssistant && !isAsking ? '<button type="button" id="ai-retry-btn" class="hover:text-accent transition-colors">Regenerate</button>' : ''}
            </div>
          </div>
        </div>`;
    }).join('');

    const thinkingHtml = isAsking ? `
      <div class="flex items-start gap-3 mb-4">
        <div class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-accent/30 bg-accent/15 text-accent">
          <span class="h-4 w-4 animate-pulse">${iconMarkup('sparkles')}</span>
        </div>
        <div class="rounded-2xl rounded-tr-lg border border-border bg-surface px-4 py-3 text-xs text-ink-secondary flex items-center gap-2">
          <span class="inline-flex gap-1">
            <span class="h-1.5 w-1.5 rounded-full bg-accent animate-bounce" style="animation-delay:0ms"></span>
            <span class="h-1.5 w-1.5 rounded-full bg-accent animate-bounce" style="animation-delay:150ms"></span>
            <span class="h-1.5 w-1.5 rounded-full bg-accent animate-bounce" style="animation-delay:300ms"></span>
          </span>
          <span>${isUr ? 'Jawab tayyar ho raha hai...' : 'Thinking...'}</span>
        </div>
      </div>` : '';

    return `
      <div class="flex h-full overflow-hidden bg-surface-main">
        <div class="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden">
          <!-- Minimal Top Header -->
          <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-surface/50 px-5 py-2.5 backdrop-blur-sm z-10">
            <div class="flex items-center gap-2">
              <span title="Daily free credits reset at 12:00 AM local time"
                class="rounded-full border border-border/80 bg-elevated px-2.5 py-0.5 text-[11px] font-medium text-ink-secondary">
                ${esc(creditPill)}
              </span>
            </div>
            <div class="flex items-center gap-2">
              <button type="button" id="ai-history-toggle-btn"
                class="rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors ${showHistoryDrawer ? 'border-accent bg-accent/15 text-accent' : 'border-border bg-surface text-ink-secondary hover:border-accent/40 hover:text-ink'}">
                History${savedThreads.length ? ` (${savedThreads.length})` : ''}
              </button>
              <button type="button" id="ai-new-chat-btn"
                class="rounded-lg border border-border bg-surface px-2.5 py-1 text-[11px] font-semibold text-ink-secondary hover:border-accent/40 hover:text-ink">
                + New Chat
              </button>
              <button type="button" id="ai-tts-toggle"
                class="ripple-host rounded-lg border p-1.5 text-xs hover:border-accent/40 ${ttsEnabled ? 'border-accent bg-accent text-black' : 'border-border bg-surface text-ink-secondary hover:text-ink'}"
                title="${ttsEnabled ? 'Read assistant replies aloud (on)' : 'Read assistant replies aloud (off by default)'}">
                <span class="block h-3.5 w-3.5">${iconMarkup('speaker')}</span>
              </button>
            </div>
          </div>

          <!-- Scrollable Thread (centered column, max-w-3xl mx-auto) -->
          <div id="ai-chat-scroll" class="flex-1 overflow-y-auto scroll-smooth px-4 py-6 md:px-8">
            <div class="mx-auto max-w-3xl space-y-6">
              ${chatHistory.length === 0 ? `
                <div class="py-12 text-center space-y-8">
                  <div class="mx-auto flex h-14 w-14 items-center justify-center rounded-3xl border border-accent/30 bg-accent/15 text-accent">
                    <span class="h-7 w-7">${iconMarkup('sparkles')}</span>
                  </div>
                  <div class="space-y-1.5">
                    <h2 class="font-display text-xl font-bold text-ink">${isUr ? 'Assalam-o-Alaikum! Main kya madad karun?' : 'How can I help your restaurant today?'}</h2>
                    <p class="text-xs text-ink-secondary">${isUr ? 'Apne restaurant ki sales, profit, items ya rush hours ke baray mein poochein.' : 'Ask anything about your sales, profit, menu items, or peak hours.'}</p>
                  </div>
                  <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2 text-left max-w-2xl mx-auto">
                    ${emptyCardsHtml}
                  </div>
                </div>
              ` : `${messagesHtml}${thinkingHtml}`}
            </div>
          </div>

          <!-- Floating Scroll-to-Bottom Button -->
          <button type="button" id="ai-scroll-bottom-btn" title="Scroll to bottom"
            class="hidden absolute bottom-24 left-1/2 z-20 -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-surface-elevated px-3.5 py-1.5 text-xs font-semibold text-ink shadow-modal transition-all hover:border-accent/60 hover:text-accent">
            <span>↓</span><span>${isUr ? 'Neeche jayein' : 'Scroll to bottom'}</span>
          </button>

          <!-- Floating Bottom Composer (pill, pinned bottom) -->
          <div class="bg-surface-main px-4 pb-4 pt-2 md:px-8 z-20">
            <form id="ai-chat-form" class="mx-auto max-w-3xl">
              <div class="flex items-end gap-2 rounded-2xl border border-border/80 bg-surface p-2 shadow-modal transition-colors focus-within:border-accent/60">
                <textarea id="ai-chat-input" rows="1"
                  placeholder="${isUr ? 'SmartKode AI se poochein (Roman Urdu ya English)...' : 'Message SmartKode AI...'}"
                  class="max-h-40 flex-1 resize-none bg-transparent px-3 py-2.5 text-sm text-ink placeholder:text-ink-muted focus:outline-none"></textarea>
                <button type="button" id="ai-chat-mic"
                  class="ripple-host flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-elevated text-ink-secondary border border-border hover:bg-surface-raised hover:text-accent"
                  title="Speak your message">
                  <span class="h-4 w-4">${iconMarkup('mic')}</span>
                </button>
                <button type="submit" id="ai-chat-send" ${isAsking ? 'disabled' : ''}
                  class="ripple-host flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                  title="${isUr ? 'Bhejein' : 'Send'}">
                  <span class="h-4 w-4">${iconMarkup('send')}</span>
                </button>
              </div>
              <p class="mt-1.5 text-center text-[10px] text-ink-muted">
                ${isUr ? 'SmartKode AI aap ke live POS data ki buniyad par jawab deta hai.' : 'SmartKode AI answers using your live POS data.'}
              </p>
            </form>
          </div>
        </div>

        ${historySidebarHtml}
      </div>`;
  }

  function renderShell() {
    const isChat = activeTab === 'assistant';
    root.innerHTML = `
      <header class="flex flex-wrap items-center justify-between gap-3 border-b border-border px-6 py-4 md:px-10">
        <div class="flex items-center gap-3">
          <span class="flex h-10 w-10 items-center justify-center rounded-xl bg-accent/15 text-accent">
            <span class="h-5 w-5">${iconMarkup('sparkles')}</span>
          </span>
          <div>
            <h1 class="font-display text-xl font-bold text-ink">SmartKode AI</h1>
            <p class="text-xs text-ink-secondary">Your Restaurant's Business Intelligence Assistant</p>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <select id="ai-date-preset" class="rounded-xl border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-ink focus:border-accent focus:outline-none">
            ${DATE_RANGES.map((r) => `<option value="${r.key}" ${datePreset === r.key ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}
          </select>

          ${datePreset === 'custom' ? `
            <input id="ai-custom-start" type="date" value="${esc(customStart)}" class="rounded-xl border border-border bg-surface px-2.5 py-1 text-xs text-ink" />
            <input id="ai-custom-end" type="date" value="${esc(customEnd)}" class="rounded-xl border border-border bg-surface px-2.5 py-1 text-xs text-ink" />
          ` : ''}
        </div>
      </header>

      <div class="flex min-h-0 flex-1 overflow-hidden">
        <aside id="ai-sidebar"></aside>
        <main class="flex-1 ${isChat ? 'overflow-hidden p-0' : 'overflow-y-auto p-6 md:p-8'}">
          <div id="ai-tab-body" class="${isChat ? 'h-full' : 'mx-auto max-w-6xl'}">
            ${activeTab === 'assistant' ? renderAssistantTab() : ''}
            ${activeTab === 'goals' ? renderGoalsTab() : ''}
            ${activeTab === 'predictions' ? renderPredictionsTab() : ''}
          </div>
        </main>
      </div>`;

    renderCategorySidebar(root.querySelector('#ai-sidebar'), {
      title: 'SmartKode AI',
      headerIcon: 'sparkles',
      activeKey: activeTab,
      items: [
        { key: 'assistant', label: 'AI Assistant', icon: 'send' },
        { key: 'goals', label: 'Goals', icon: 'check' },
        { key: 'predictions', label: 'Predictions', icon: 'sparkles' },
      ],
      onSelect: (key) => {
        activeTab = key;
        renderShell();
      },
    });

    wireEvents();
  }

  function wireEvents() {
    attachRippleAll(root, '.ripple-host');

    root.querySelectorAll('.ai-lang-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        assistantLang = btn.dataset.aiLang;
        renderShell();
      });
    });

    const ttsBtn = root.querySelector('#ai-tts-toggle');
    if (ttsBtn) {
      ttsBtn.addEventListener('click', () => {
        ttsEnabled = !ttsEnabled;
        ttsBtn.classList.toggle('bg-accent', ttsEnabled);
        ttsBtn.classList.toggle('text-black', ttsEnabled);
        ttsBtn.classList.toggle('border-accent', ttsEnabled);
        ttsBtn.classList.toggle('bg-surface', !ttsEnabled);
        ttsBtn.classList.toggle('text-ink-secondary', !ttsEnabled);
        ttsBtn.classList.toggle('border-border', !ttsEnabled);
        if (!ttsEnabled) stopAssistantSpeech();
        ttsBtn.title = ttsEnabled ? 'Read assistant replies aloud (on)' : 'Read assistant replies aloud (off by default)';
      });
    }

    root.querySelector('#ai-date-preset')?.addEventListener('change', (e) => {
      datePreset = e.target.value;
      if (datePreset === 'custom') {
        const today = new Date().toISOString().slice(0, 10);
        if (!customStart) customStart = today;
        if (!customEnd) customEnd = today;
      }
      loadAll().catch((err) => toaster.error(err.message));
    });

    root.querySelector('#ai-custom-start')?.addEventListener('change', (e) => {
      customStart = e.target.value;
      if (customStart && customEnd) loadAll().catch((err) => toaster.error(err.message));
    });
    root.querySelector('#ai-custom-end')?.addEventListener('change', (e) => {
      customEnd = e.target.value;
      if (customStart && customEnd) loadAll().catch((err) => toaster.error(err.message));
    });

    root.querySelectorAll('.pred-horizon-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const val = btn.dataset.horizon;
        predParams.horizonDays = val === 'custom' ? 'custom' : Number(val);
        await recalculatePrediction();
      });
    });
    root.querySelector('#pred-run-btn')?.addEventListener('click', recalculatePrediction);

    root.querySelector('#goal-add-btn')?.addEventListener('click', async () => {
      const title = root.querySelector('#goal-title')?.value?.trim();
      const metric = root.querySelector('#goal-metric')?.value || 'sales';
      const targetValue = Number(root.querySelector('#goal-target')?.value || 0);
      const deadline = root.querySelector('#goal-deadline')?.value || null;
      if (!title || targetValue <= 0) {
        toaster.error('Please enter a valid goal title and target.');
        return;
      }
      await posApi.smartkodeAi.saveGoal({ title, metric, targetValue, deadline });
      toaster.success('Goal saved!');
      goalsList = await posApi.smartkodeAi.listGoals();
      renderShell();
    });

    root.querySelectorAll('[data-del-goal]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ok = await confirmAction({
          title: 'Delete goal?',
          message: 'Are you sure you want to remove this business goal?',
          confirmLabel: 'Delete',
        });
        if (!ok) return;
        await posApi.smartkodeAi.deleteGoal(Number(btn.dataset.delGoal));
        goalsList = await posApi.smartkodeAi.listGoals();
        renderShell();
      });
    });

    const scrollToBottom = (smooth = true) => {
      const scrollEl = root.querySelector('#ai-chat-scroll');
      if (!scrollEl) return;
      scrollEl.scrollTo({ top: scrollEl.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    };

    const submitQuestion = async (qText, { skipPushUser = false } = {}) => {
      const q = String(qText || '').trim();
      if (!q || isAsking) return;
      if (!skipPushUser) {
        chatHistory.push({ role: 'user', content: q });
      }
      isAsking = true;
      renderShell();
      scrollToBottom(true);

      try {
        const range = computeDateRange(datePreset, dayStartTime, customStart, customEnd);
        const res = await posApi.smartkodeAi.ask({
          question: q,
          history: chatHistory.slice(-6).map((m) => ({ role: m.role, content: m.content })),
          lang: assistantLang,
          ...range,
        });
        const goalSuggestion = detectGoalSuggestion(q);
        chatHistory.push({ role: 'assistant', content: res.answer, notice: res.notice || null, goalSuggestion, goalSaved: false });
        speakAssistantText(res.answer, { enabled: ttsEnabled, lang: assistantLang });
        persistCurrentThread();
        if (aiStatusMeta && res.usageToday != null) {
          aiStatusMeta.usageToday = res.usageToday;
        }
      } catch (err) {
        chatHistory.push({ role: 'assistant', content: `Error: ${err.message}` });
        persistCurrentThread();
      } finally {
        isAsking = false;
      }
      renderShell();
      scrollToBottom(true);
    };

    root.querySelector('#ai-history-toggle-btn')?.addEventListener('click', () => {
      showHistoryDrawer = !showHistoryDrawer;
      renderShell();
    });
    root.querySelector('#ai-close-history-btn')?.addEventListener('click', () => {
      showHistoryDrawer = false;
      renderShell();
    });
    root.querySelectorAll('[data-open-thread]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const found = savedThreads.find((t) => t.id === btn.dataset.openThread);
        if (!found) return;
        activeThreadId = found.id;
        chatHistory = [...(found.messages || [])];
        showHistoryDrawer = false;
        renderShell();
        scrollToBottom(false);
      });
    });
    root.querySelectorAll('[data-del-thread]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const delId = btn.dataset.delThread;
        const target = savedThreads.find((t) => t.id === delId);
        const confirmed = await confirmAction({
          title: 'Delete chat?',
          message: `Are you sure you want to delete "${target?.title || 'this conversation'}" from chat history?`,
          confirmLabel: 'Delete',
        });
        if (!confirmed) return;
        savedThreads = savedThreads.filter((t) => t.id !== delId);
        saveThreads(savedThreads);
        if (activeThreadId === delId) {
          activeThreadId = null;
          chatHistory = [];
        }
        toaster.info('Chat deleted.');
        renderShell();
      });
    });

    const chatScrollEl = root.querySelector('#ai-chat-scroll');
    const scrollBottomBtn = root.querySelector('#ai-scroll-bottom-btn');
    if (chatScrollEl && scrollBottomBtn) {
      const syncScrollBtn = () => {
        const distFromBottom = chatScrollEl.scrollHeight - chatScrollEl.scrollTop - chatScrollEl.clientHeight;
        const show = distFromBottom > 80;
        scrollBottomBtn.classList.toggle('hidden', !show);
        scrollBottomBtn.classList.toggle('inline-flex', show);
      };
      chatScrollEl.addEventListener('scroll', syncScrollBtn);
      scrollBottomBtn.addEventListener('click', () => scrollToBottom(true));
      syncScrollBtn();
    }

    const chatInput = root.querySelector('#ai-chat-input');
    if (chatInput) {
      chatInput.addEventListener('input', () => {
        chatInput.style.height = 'auto';
        chatInput.style.height = `${Math.min(chatInput.scrollHeight, 140)}px`;
      });
      chatInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          submitQuestion(chatInput.value);
        }
      });
    }

    root.querySelector('#ai-chat-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      submitQuestion(chatInput?.value || '');
    });

    root.querySelector('#ai-new-chat-btn')?.addEventListener('click', () => {
      activeThreadId = null;
      chatHistory = [];
      showHistoryDrawer = false;
      isAsking = false;
      renderShell();
    });

    root.querySelector('#ai-retry-btn')?.addEventListener('click', () => {
      const lastUser = [...chatHistory].reverse().find((m) => m.role === 'user');
      if (!lastUser) return;
      if (chatHistory[chatHistory.length - 1]?.role === 'assistant') {
        chatHistory.pop();
      }
      submitQuestion(lastUser.content, { skipPushUser: true });
    });

    root.querySelectorAll('.ai-copy-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const msg = chatHistory[Number(btn.dataset.copyIdx)];
        if (!msg) return;
        try {
          await navigator.clipboard.writeText(msg.content);
          btn.textContent = 'Copied!';
          setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
        } catch {
          toaster.error('Copy failed');
        }
      });
    });

    root.querySelectorAll('[data-save-goal-idx]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const msg = chatHistory[Number(btn.dataset.saveGoalIdx)];
        if (!msg?.goalSuggestion || msg.goalSaved) return;
        try {
          await posApi.smartkodeAi.saveGoal(msg.goalSuggestion);
          msg.goalSaved = true;
          persistCurrentThread();
          goalsList = await posApi.smartkodeAi.listGoals();
          toaster.success('Goal saved!');
          renderShell();
        } catch (err) {
          toaster.error(err.message);
        }
      });
    });

    root.querySelectorAll('[data-goto-goals]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = 'goals';
        renderShell();
      });
    });

    root.querySelectorAll('.ai-chip').forEach((chip) => {
      chip.addEventListener('click', () => submitQuestion(chip.dataset.chip));
    });
  }

  async function recalculatePrediction() {
    const extraEl = root.querySelector('#pred-extra-cust');
    const spendEl = root.querySelector('#pred-avg-spend');
    const customEl = root.querySelector('#pred-custom-days');
    if (extraEl) predParams.extraCustomersPerDay = Math.max(0, Number(extraEl.value || 0));
    if (spendEl) predParams.testAvgSpending = Math.max(0, Number(spendEl.value || 0));
    if (customEl) predParams.customDays = Math.max(1, Math.min(365, Number(customEl.value || 45)));

    predictionData = await posApi.smartkodeAi.runPrediction({
      extraCustomersPerDay: predParams.extraCustomersPerDay,
      customAvgSpend: predParams.testAvgSpending || null,
      horizonDays: predParams.horizonDays === 'custom' ? predParams.customDays : predParams.horizonDays,
      lang: 'en',
    });
    renderShell();
  }

  loadAll().catch((err) => {
    toaster.error('SmartKode AI failed to load: ' + err.message);
  });

  return root;
}
