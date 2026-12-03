'use strict';

const crypto = require('crypto');
const os = require('os');
const { getDb } = require('../database/db');
const { getSetting, setSettings } = require('../database/repositories/settings');
const { getAiDashboard, listGoals } = require('../database/repositories/smartkodeAi');

// Repositories - direct main-process access for voice action execution.
const itemsRepo = require('../database/repositories/items');
const inventoryRepo = require('../database/repositories/inventory');
const ordersRepo = require('../database/repositories/orders');
const expensesRepo = require('../database/repositories/expenses');
const suppliersRepo = require('../database/repositories/suppliers');
const accountsRepo = require('../database/repositories/accounts');

const CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_DAILY_LIMIT = 50;
const RESPONSE_CACHE = new Map();
// In-memory 429/quota cooldowns, keyed by provider. Value is the timestamp
// after which the provider is eligible again. Never persisted - resets on
// restart so a wrongly-exhausted provider doesn't stay dead until reboot.
const PROVIDER_COOLDOWN_UNTIL = {};

const SETTING_KEYS = {
  groq: 'ai_groq_key_enc',
  cfAccount: 'ai_cf_account_id',
  cfToken: 'ai_cf_token_enc',
  gemini: 'ai_gemini_key_enc',
  openrouter: 'ai_openrouter_key_enc',
};

// Internal model IDs - NEVER returned to the renderer/UI.
const MODEL = {
  sttGroq: 'whisper-large-v3-turbo',
  sttCf: '@cf/openai/whisper',
  fastGroq: 'llama-3.1-8b-instant',
  fastCf: '@cf/meta/llama-3.1-8b-instruct',
  fastGemini: 'gemini-3.5-flash-lite',
  fastOpenRouter: 'meta-llama/llama-3.3-70b-instruct:free',
  deepGemini: 'gemini-3.5-flash-lite',
  deepGroq: 'openai/gpt-oss-120b',
  deepCf: '@cf/meta/llama-3.1-8b-instruct',
  deepOpenRouter: 'meta-llama/llama-3.3-70b-instruct:free',
};

const CHAINS = {
  fast: [
    { provider: 'groq', model: MODEL.fastGroq },
    { provider: 'cloudflare', model: MODEL.fastCf },
    { provider: 'gemini', model: MODEL.fastGemini },
    { provider: 'openrouter', model: MODEL.fastOpenRouter },
  ],
  deep: [
    { provider: 'gemini', model: MODEL.deepGemini },
    { provider: 'groq', model: MODEL.deepGroq },
    { provider: 'cloudflare', model: MODEL.deepCf },
    { provider: 'openrouter', model: MODEL.deepOpenRouter },
  ],
};

function getFallbackSecretKey() {
  const seed = `${os.hostname()}|${os.userInfo().username}|SmartKodePOS-AI-Secret-v1`;
  return crypto.createHash('sha256').update(seed).digest();
}

function getSafeStorage() {
  try {
    const electron = require('electron');
    if (electron && electron.safeStorage && electron.safeStorage.isEncryptionAvailable()) {
      return electron.safeStorage;
    }
  } catch {
    // Running outside Electron main process (e.g. Node selftests)
  }
  return null;
}

function encryptSecret(plainText) {
  if (!plainText) return '';
  const safeStorage = getSafeStorage();
  if (safeStorage) {
    const buf = safeStorage.encryptString(String(plainText));
    return `ss:${buf.toString('base64')}`;
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getFallbackSecretKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `aes:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function decryptSecret(stored) {
  if (!stored) return '';
  const text = String(stored);
  try {
    if (text.startsWith('ss:')) {
      const safeStorage = getSafeStorage();
      if (!safeStorage) return '';
      const buf = Buffer.from(text.slice(3), 'base64');
      return safeStorage.decryptString(buf);
    }
    if (text.startsWith('aes:')) {
      const parts = text.slice(4).split(':');
      if (parts.length !== 3) return '';
      const iv = Buffer.from(parts[0], 'base64');
      const tag = Buffer.from(parts[1], 'base64');
      const data = Buffer.from(parts[2], 'base64');
      const decipher = crypto.createDecipheriv('aes-256-gcm', getFallbackSecretKey(), iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    }
  } catch {
    return '';
  }
  return '';
}

function maskApiKey(key) {
  if (!key) return '';
  const s = String(key).trim();
  if (s.length <= 8) return '••••••••';
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

function maskAccountId(id) {
  if (!id) return '';
  const s = String(id).trim();
  if (s.length <= 8) return '••••••••';
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

function getUsageStats() {
  const db = getDb();
  const today = db.prepare(
    `SELECT COUNT(*) AS calls, COALESCE(SUM(tokens_used), 0) AS tokens
     FROM ai_usage_logs
     WHERE date(created_at) = date('now', 'localtime') AND status = 'ok'`
  ).get();
  const month = db.prepare(
    `SELECT COUNT(*) AS calls, COALESCE(SUM(tokens_used), 0) AS tokens
     FROM ai_usage_logs
     WHERE strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now', 'localtime') AND status = 'ok'`
  ).get();
  return {
    usageToday: Number(today?.calls || 0),
    tokensToday: Number(today?.tokens || 0),
    usageMonth: Number(month?.calls || 0),
    tokensMonth: Number(month?.tokens || 0),
  };
}

function endOfTodayMs() {
  const t = new Date();
  t.setHours(24, 0, 0, 0);
  return t.getTime();
}

function inCooldown(provider) {
  return Date.now() < (PROVIDER_COOLDOWN_UNTIL[provider] || 0);
}

function markCooldown(provider) {
  PROVIDER_COOLDOWN_UNTIL[provider] = endOfTodayMs();
}

function isQuotaError(err) {
  const m = String(err?.message || '');
  return m.startsWith('429 ') || /quota|rate.?limit|insufficient|credits? exhausted|daily limit/i.test(m);
}

function keyForProvider(provider) {
  switch (provider) {
    case 'groq': return decryptSecret(getSetting(SETTING_KEYS.groq));
    case 'cloudflare': return decryptSecret(getSetting(SETTING_KEYS.cfToken));
    case 'gemini': return decryptSecret(getSetting(SETTING_KEYS.gemini));
    case 'openrouter': return decryptSecret(getSetting(SETTING_KEYS.openrouter));
    default: return '';
  }
}

function accountIdForCloudflare() {
  return getSetting(SETTING_KEYS.cfAccount) || '';
}

function hasKey(provider) {
  const key = keyForProvider(provider);
  if (provider === 'cloudflare') return Boolean(key && accountIdForCloudflare());
  return Boolean(key);
}

function getProviderSettings() {
  const dailyLimit = Math.max(1, Number(getSetting('ai_daily_limit') || DEFAULT_DAILY_LIMIT));
  const stats = getUsageStats();
  const groqKey = keyForProvider('groq');
  const geminiKey = keyForProvider('gemini');
  const openrouterKey = keyForProvider('openrouter');
  const cfToken = keyForProvider('cloudflare');
  const cfAccount = accountIdForCloudflare();
  return {
    provider: 'auto',
    dailyLimit,
    hasGroqKey: Boolean(groqKey),
    groqKeyMasked: maskApiKey(groqKey),
    hasCfKey: Boolean(cfToken && cfAccount),
    cfAccountId: cfAccount,
    cfAccountMasked: maskAccountId(cfAccount),
    cfKeyMasked: maskApiKey(cfToken),
    hasGeminiKey: Boolean(geminiKey),
    geminiKeyMasked: maskApiKey(geminiKey),
    hasOpenRouterKey: Boolean(openrouterKey),
    openRouterKeyMasked: maskApiKey(openrouterKey),
    ...stats,
  };
}

function saveProviderSettings(payload = {}) {
  const updates = { ai_provider: 'auto' };
  if (payload.dailyLimit != null && Number.isFinite(Number(payload.dailyLimit))) {
    updates.ai_daily_limit = String(Math.max(1, Math.min(5000, Math.round(Number(payload.dailyLimit)))));
  }
  if (payload.cfAccountId != null) updates.ai_cf_account_id = String(payload.cfAccountId).trim() || '';
  const writeKey = (key, value) => {
    if (value === 'clear') { updates[key] = ''; return; }
    if (value != null && String(value).trim()) updates[key] = encryptSecret(String(value).trim());
  };
  writeKey(SETTING_KEYS.groq, payload.groqApiKey);
  if (payload.clearGroqKey) updates.ai_groq_key_enc = '';
  writeKey(SETTING_KEYS.cfToken, payload.cfApiToken);
  if (payload.clearCfToken) updates.ai_cf_token_enc = '';
  writeKey(SETTING_KEYS.gemini, payload.geminiApiKey);
  if (payload.clearGeminiKey) updates.ai_gemini_key_enc = '';
  writeKey(SETTING_KEYS.openrouter, payload.openrouterApiKey);
  if (payload.clearOpenRouterKey) updates.ai_openrouter_key_enc = '';

  setSettings(updates);
  RESPONSE_CACHE.clear();
  return getProviderSettings();
}

function logAiUsage({ provider, model, tokensUsed = 0, status = 'ok', errorMsg = null }) {
  try {
    const db = getDb();
    db.prepare(
      `INSERT INTO ai_usage_logs (provider, model, tokens_used, status, error_msg)
       VALUES (?, ?, ?, ?, ?)`
    ).run(provider, model, Number(tokensUsed || 0), status, errorMsg ? String(errorMsg).slice(0, 300) : null);
  } catch {
    // Non-fatal logging error
  }
}

// ---------------- Provider adapters ----------------

function abortable(timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return { controller, timer, clear: () => clearTimeout(timer) };
}

async function callGroq({ apiKey, model, systemPrompt, messages }) {
  const { controller, timer, clear } = abortable(45000);
  try {
    const chatMessages = [
      { role: 'system', content: systemPrompt },
      ...messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') })),
    ];
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages: chatMessages, temperature: 0.35, max_tokens: 4096 }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || `Groq HTTP ${res.status}`;
      throw new Error(res.status === 429 ? `429 ${msg}` : msg);
    }
    const text = data?.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('Empty response from Groq');
    return { text, tokens: Number(data?.usage?.total_tokens || 0) };
  } finally {
    clear();
  }
}

async function callGemini({ apiKey, model, systemPrompt, messages }) {
  const { controller, timer, clear } = abortable(45000);
  try {
    const promptLines = messages.map((m) => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${String(m.content || '')}`);
    const fullInput = `${systemPrompt}\n\n${promptLines.join('\n')}`;
    const interRes = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({ model, input: fullInput, store: false, generation_config: { max_output_tokens: 4096 } }),
      signal: controller.signal,
    });
    if (interRes.ok) {
      const interData = await interRes.json().catch(() => ({}));
      const outputs = Array.isArray(interData?.outputs) ? interData.outputs : [];
      const text = (
        interData?.output_text ||
        outputs.map((o) => o?.text || o?.content?.map?.((c) => c.text || '').join('') || '').join('\n')
      ).trim();
      if (text) return { text, tokens: Number(interData?.usage?.total_tokens || 0) };
    }
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const contents = messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(m.content || '') }] }));
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: systemPrompt }] }, contents, generationConfig: { maxOutputTokens: 4096 } }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || `Gemini HTTP ${res.status}`;
      throw new Error(res.status === 429 ? `429 ${msg}` : msg);
    }
    const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('\n').trim();
    if (!text) throw new Error('Empty response from Gemini');
    return { text, tokens: Number(data?.usageMetadata?.totalTokenCount || 0) };
  } finally {
    clear();
  }
}

async function callCloudflare({ accountId, token, model, systemPrompt, messages }) {
  const { controller, timer, clear } = abortable(60000);
  try {
    const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(String(accountId).trim())}/ai/run/${encodeURIComponent(model)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'system', content: systemPrompt }, ...messages] }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.errors?.[0]?.message || data?.error?.message || `Cloudflare HTTP ${res.status}`;
      throw new Error(res.status === 429 ? `429 ${msg}` : msg);
    }
    if (data && data.success === false) {
      const msg = data?.errors?.[0]?.message || 'Cloudflare request failed';
      throw new Error(/quota|rate|limit/i.test(String(msg)) ? `429 ${msg}` : msg);
    }
    const text = String(data?.result?.response || '').trim();
    if (!text) throw new Error('Empty response from Cloudflare');
    return { text, tokens: 0 };
  } finally {
    clear();
  }
}

async function callOpenRouter({ apiKey, model, systemPrompt, messages }) {
  const { controller, timer, clear } = abortable(45000);
  try {
    const chatMessages = [
      { role: 'system', content: systemPrompt },
      ...messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') })),
    ];
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://smartkode.pos.local',
        'X-Title': 'SmartKode POS Voice',
      },
      body: JSON.stringify({ model, messages: chatMessages, temperature: 0.35, max_tokens: 4096 }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || `OpenRouter HTTP ${res.status}`;
      throw new Error(res.status === 429 ? `429 ${msg}` : msg);
    }
    const text = data?.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('Empty response from OpenRouter');
    return { text, tokens: Number(data?.usage?.total_tokens || 0) };
  } finally {
    clear();
  }
}

// ---------------- Provider connectivity test ----------------

async function testProviderConnectivity(provider) {
  const start = Date.now();
  try {
    switch (provider) {
      case 'groq': {
        const key = keyForProvider('groq');
        if (!key) throw new Error('No Groq API key saved.');
        const { controller, clear } = abortable(20000);
        try {
          const res = await fetch('https://api.groq.com/openai/v1/models', {
            headers: { Authorization: `Bearer ${key}` },
            signal: controller.signal,
          });
          if (!res.ok) throw new Error(`Groq HTTP ${res.status}`);
        } finally {
          clear();
        }
        return { ok: true, message: 'Groq connected', latencyMs: Date.now() - start };
      }
      case 'cloudflare': {
        const token = keyForProvider('cloudflare');
        const accountId = accountIdForCloudflare();
        if (!token || !accountId) throw new Error('No Cloudflare API token / Account ID saved.');
        const { controller, clear } = abortable(20000);
        try {
          const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(String(accountId).trim())}/ai/run/${encodeURIComponent(MODEL.fastCf)}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ messages: [{ role: 'user', content: 'ping' }] }),
            signal: controller.signal,
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || data.success === false) throw new Error(data?.errors?.[0]?.message || `Cloudflare HTTP ${res.status}`);
        } finally {
          clear();
        }
        return { ok: true, message: 'Cloudflare connected', latencyMs: Date.now() - start };
      }
      case 'gemini': {
        const key = keyForProvider('gemini');
        if (!key) throw new Error('No Gemini API key saved.');
        const { controller, clear } = abortable(20000);
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL.fastGemini)}:generateContent?key=${encodeURIComponent(key)}`;
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'ping' }] }], generationConfig: { maxOutputTokens: 5 } }),
            signal: controller.signal,
          });
          if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
        } finally {
          clear();
        }
        return { ok: true, message: 'Gemini connected', latencyMs: Date.now() - start };
      }
      case 'openrouter': {
        const key = keyForProvider('openrouter');
        if (!key) throw new Error('No OpenRouter API key saved.');
        const { controller, clear } = abortable(20000);
        try {
          const res = await fetch('https://openrouter.ai/api/v1/models', {
            headers: { Authorization: `Bearer ${key}` },
            signal: controller.signal,
          });
          if (!res.ok) throw new Error(`OpenRouter HTTP ${res.status}`);
        } finally {
          clear();
        }
        return { ok: true, message: 'OpenRouter connected', latencyMs: Date.now() - start };
      }
      default:
        throw new Error(`Unknown provider: ${provider}`);
    }
  } catch (err) {
    return { ok: false, message: err.message || 'Connection test failed', latencyMs: Date.now() - start };
  }
}

async function callProvider({ provider, model, accountId, systemPrompt, messages }) {
  switch (provider) {
    case 'groq': return callGroq({ apiKey: keyForProvider('groq'), model, systemPrompt, messages });
    case 'gemini': return callGemini({ apiKey: keyForProvider('gemini'), model, systemPrompt, messages });
    case 'openrouter': return callOpenRouter({ apiKey: keyForProvider('openrouter'), model, systemPrompt, messages });
    case 'cloudflare': return callCloudflare({ accountId: accountId || accountIdForCloudflare(), token: keyForProvider('cloudflare'), model, systemPrompt, messages });
    default: throw new Error(`Unknown provider: ${provider}`);
  }
}

function extractJson(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) return text;
  return text.slice(start, end + 1);
}

async function runChain({ task, systemPrompt, messages }) {
  const candidates = (CHAINS[task] || CHAINS.deep).slice();
  const settings = getProviderSettings();
  let lastErr = null;
  for (const c of candidates) {
    if (!hasKey(c.provider)) continue;
    if (inCooldown(c.provider)) continue;
    try {
      const { text, tokens } = await callProvider({ provider: c.provider, model: c.model, systemPrompt, messages });
      logAiUsage({ provider: c.provider, model: c.model, tokensUsed: tokens, status: 'ok' });
      return { text, tokens, provider: c.provider };
    } catch (err) {
      lastErr = err;
      logAiUsage({ provider: c.provider, model: c.model, tokensUsed: 0, status: 'error', errorMsg: err.message });
      if (isQuotaError(err)) markCooldown(c.provider);
      continue;
    }
  }
  throw lastErr || new Error('All AI providers unavailable');
}

// ---------------- Compact prompting ----------------

function buildCompactCatalog() {
  const month = new Date().toISOString().slice(0, 7);
  const menuItems = itemsRepo.listItems({ onlyAvailable: false }).slice(0, 40).map((i) => ({ id: i.id, name: i.name, category: i.category, price: i.price }));
  const inventoryItems = inventoryRepo.listInventoryItems({}).slice(0, 40).map((i) => ({ id: i.id, name: i.name, unit: i.unit, current_qty: i.current_qty, selling_price: i.selling_price }));
  const suppliers = suppliersRepo.listSuppliers().map((s) => ({ id: s.id, name: s.name, outstanding_balance: Number(s.outstanding_balance || 0) }));
  const accounts = accountsRepo.listAccounts({ is_active: 1 }).map((a) => ({ id: a.id, name: a.name, current_balance: Number(a.current_balance || 0) }));
  const expenseCategories = expensesRepo.listExpenseCategories();
  const staff = expensesRepo.listStaff(month).map((s) => ({ id: s.id, name: s.name, role: s.role, remaining_this_month: Number(s.remaining_this_month || 0) }));
  return { menuItems, inventoryItems, suppliers, accounts, expenseCategories, staff };
}

function buildSystemPrompt(lang, dashboard, goals) {
  const isEn = lang === 'en';
  const compactContext = {
    range: dashboard.range,
    kpis: dashboard.kpis,
    topProducts: dashboard.charts.topProducts.slice(0, 5),
    lowProducts: dashboard.charts.lowProducts.slice(0, 5),
    categorySales: dashboard.charts.categorySales.slice(0, 6),
    peakHours: dashboard.charts.peakHours.filter((h) => h.orders > 0).slice(0, 6),
    customerInsights: dashboard.customerInsights,
    opportunities: dashboard.opportunities.map((o) => `${o.title}: ${o.what}`),
    goals: goals.map((g) => ({ title: g.title, metric: g.metric, target: g.target_value, current: g.currentValue, progressPct: g.progressPct })),
  };

  return [
    'You are SmartKode AI ("Your Restaurant\'s Business Intelligence Assistant") for a Pakistani restaurant POS.',
    isEn
      ? 'Respond in clear, simple, friendly English for a non-technical restaurant owner. Use short sentences.'
      : 'Respond in simple, natural Pakistani Roman Urdu (default). Use friendly, respectful tone and short sentences. Avoid difficult technical jargon.',
    'Format Pakistani currency as Rs. 25,000 (or Lakh/Crore where helpful).',
    'STRICT RULE: Use ONLY the verified POS data provided below. Never invent numbers, never guess hidden facts, and clearly state when estimates are scenario-based rather than guaranteed.',
    `VERIFIED POS DATA JSON:\n${JSON.stringify(compactContext)}`,
  ].join('\n\n');
}

const VOICE_SYSTEM_PROMPT = (lang) => {
  const isEn = lang === 'en';
  return [
    isEn
      ? 'You are a voice-to-action parser for a restaurant POS. The user speaks Urdu, Roman Urdu, or English.'
      : 'Aap ek restaurant POS ke liye voice-to-action parser hain. User Urdu, Roman Urdu ya English mein bol sakta hai.',
    'Return ONLY valid JSON - no markdown, no explanation. Keys: intent, fields, missingFields, summary.',
    'intents: record_expense (category, amount, paymentMode), record_purchase (supplier, item, qty, totalCost, paymentMode), create_order (orderType, items[{name, quantity, unitPrice}]), create_inventory_item (name, unit, sellingPrice), pay_staff (staff, amount), qna, unknown.',
    'Required fields per intent: record_expense -> category, amount. record_purchase -> supplier, item, qty, totalCost. create_order -> orderType, items. create_inventory_item -> name, sellingPrice. pay_staff -> staff, amount.',
    'If a required field is missing from the transcript, put it in missingFields. Never invent values.',
    `Available POS data (names only, match transcript words to these): ${JSON.stringify(buildCompactCatalog())}`,
  ].join('\n');
};

// ---------------- Offline fallback (unchanged behavior) ----------------

function fmtRs(val) {
  const n = Math.round(Number(val || 0));
  return `Rs. ${n.toLocaleString('en-PK')}`;
}

function buildLocalFallbackAnswer({ question, lang, dashboard, goals }) {
  const q = String(question || '').toLowerCase();
  const o = dashboard.kpis;
  const topProd = dashboard.charts.topProducts[0];
  const lowProd = dashboard.charts.lowProducts[0];
  const peak = dashboard.charts.peakHours.reduce(
    (best, h) => (h.revenue > (best?.revenue || -1) ? h : best),
    null
  );
  const cust = dashboard.customerInsights;
  const opps = dashboard.opportunities || [];

  const isEn = lang === 'en';

  if (q.includes('profit') || q.includes('munafa') || q.includes('expense') || q.includes('kharcha') || q.includes('cost')) {
    return isEn
      ? `Net profit for this period is ${fmtRs(o.netProfit.value)} (${o.netProfit.changePct >= 0 ? '+' : ''}${o.netProfit.changePct}% vs previous period). Total sales were ${fmtRs(o.totalSales.value)} across ${o.totalOrders.value} orders.`
      : `Is period mein aap ka net profit ${fmtRs(o.netProfit.value)} raha (pichlay period se ${o.netProfit.changePct >= 0 ? '+' : ''}${o.netProfit.changePct}%). Total sales ${fmtRs(o.totalSales.value)} aur orders ${o.totalOrders.value} rahe.`;
  }

  if (q.includes('product') || q.includes('item') || q.includes('bik') || q.includes('menu') || q.includes('best') || q.includes('top')) {
    const topTxt = topProd ? `${topProd.name} (${fmtRs(topProd.revenue)}, ${topProd.qty} qty)` : (isEn ? 'N/A' : 'koi item nahi');
    const lowTxt = lowProd ? `${lowProd.name} (${fmtRs(lowProd.revenue)})` : (isEn ? 'N/A' : 'koi nahi');
    return isEn
      ? `Top selling item is ${topTxt}. Lowest performing item is ${lowTxt}. Consider featuring top sellers in combo deals.`
      : `Sab se zyada biknay wala item ${topTxt} hai. Kam biknay wala item ${lowTxt} hai. Best items ko combo deals mein promote karein.`;
  }

  if (q.includes('customer') || q.includes('grahak') || q.includes('repeat') || q.includes('declining')) {
    return isEn
      ? `Total customers: ${cust.totalCustomers}, Returning in period: ${cust.returningCustomers}, Declining regulars (>14 days inactive): ${cust.decliningRegularCount}. Sending a WhatsApp deal to declining regulars can bring them back.`
      : `Total customers ${cust.totalCustomers} hain, jin mein ${cust.returningCustomers} repeat customers hain. ${cust.decliningRegularCount} regular customers 14 din se zyada se nahi aaye — inhein Customers page se WhatsApp offer bhej sakte hain.`;
  }

  if (q.includes('peak') || q.includes('rush') || q.includes('time') || q.includes('hour') || q.includes('waqt')) {
    if (!peak || peak.revenue <= 0) {
      return isEn ? 'Not enough hourly order data in this range yet.' : 'Is date range mein peak hours ka data abhi kam hai.';
    }
    return isEn
      ? `Your busiest time is around ${peak.label} with ${fmtRs(peak.revenue)} in sales (${peak.orders} orders). Make sure kitchen prep and staff are ready before this hour.`
      : `Aap ka sab se zyada rush ${peak.label} ke qareeb hota hai (${fmtRs(peak.revenue)} sales, ${peak.orders} orders). Is waqt se pehle kitchen aur staff tayyar rakhein.`;
  }

  if (q.includes('roadmap') || q.includes('plan') || q.includes('6') || q.includes('12') || q.includes('mahine') || q.includes('month')) {
    const topName = topProd ? `${topProd.name} (${fmtRs(topProd.revenue)})` : 'Top Menu Item';
    const peakLabel = peak && peak.revenue > 0 ? `${peak.label} (${fmtRs(peak.revenue)})` : 'Dinner Rush';
    if (isEn) {
      return [
        '### Growth Roadmap (Based on Current POS Data)',
        '',
        '| Metric | Current Value | Change |',
        '|---|---|---|',
        `| Total Sales | ${fmtRs(o.totalSales.value)} | ${o.totalSales.changePct >= 0 ? '+' : ''}${o.totalSales.changePct}% |`,
        `| Net Profit | ${fmtRs(o.netProfit.value)} | ${o.netProfit.changePct >= 0 ? '+' : ''}${o.netProfit.changePct}% |`,
        `| Avg Order Value | ${fmtRs(o.avgOrderValue.value)} | ${o.avgOrderValue.changePct >= 0 ? '+' : ''}${o.avgOrderValue.changePct}% |`,
        `| Top Seller | ${topName} | Peak: ${peakLabel} |`,
        '',
        '### Action Plan',
        `- **Immediate (0–2 Weeks):** Prepare stock & staff before **${peakLabel}** and feature **${topName}** in combo deals.`,
        `- **Short-Term (1–3 Months):** Raise Average Order Value above **${fmtRs(Math.round(o.avgOrderValue.value * 1.2))}** with add-ons & drinks, and message **${cust.decliningRegularCount}** declining regulars on WhatsApp.`,
        '- **Mid-Term (4–6 Months):** Track food cost & monthly goals in SmartKode AI to protect net profit margin.',
      ].join('\n');
    }
    return [
      '### Growth Roadmap (Aap Ke POS Data Ki Buniyad Par)',
      '',
      '| Metric | Mojooda Value | Tabdeeli |',
      '|---|---|---|',
      `| Total Sales | ${fmtRs(o.totalSales.value)} | ${o.totalSales.changePct >= 0 ? '+' : ''}${o.totalSales.changePct}% |`,
      `| Net Profit | ${fmtRs(o.netProfit.value)} | ${o.netProfit.changePct >= 0 ? '+' : ''}${o.netProfit.changePct}% |`,
      `| Avg Order Value | ${fmtRs(o.avgOrderValue.value)} | ${o.avgOrderValue.changePct >= 0 ? '+' : ''}${o.avgOrderValue.changePct}% |`,
      `| Top Seller | ${topName} | Peak: ${peakLabel} |`,
      '',
      '### Amali Plan',
      `- **Immediate (0–2 Haftay):** **${peakLabel}** ke rush se pehle staff aur stock tayyar rakhein aur **${topName}** ko combo deals mein lagayein.`,
      `- **Short-Term (1–3 Mahine):** Add-ons aur drinks ke zariye Average Bill ko **${fmtRs(Math.round(o.avgOrderValue.value * 1.2))}** tak le jayein aur **${cust.decliningRegularCount}** kam aanay walay regular customers ko WhatsApp offer bhejein.`,
      '- **Mid-Term (4–6 Mahine):** Expenses aur food cost ko control kar ke net profit margin behtar banayein.',
    ].join('\n');
  }

  if (q.includes('goal') || q.includes('target') || q.includes('improve') || q.includes('behtar') || q.includes('grow') || q.includes('agay')) {
    const topOpp = opps[0];
    const oppLine = topOpp ? `${topOpp.title}: ${topOpp.what}` : '';
    const goalLine = goals.length > 0
      ? (isEn ? ` You currently have ${goals.length} active business goal(s).` : ` Aap ke ${goals.length} business goals active hain.`)
      : '';
    return (isEn
      ? `Summary: Sales ${fmtRs(o.totalSales.value)} (${o.totalSales.changePct >= 0 ? '+' : ''}${o.totalSales.changePct}%), Net Profit ${fmtRs(o.netProfit.value)}. ${oppLine}${goalLine}`
      : `Business Summary: Sales ${fmtRs(o.totalSales.value)} (${o.totalSales.changePct >= 0 ? '+' : ''}${o.totalSales.changePct}%), Net Profit ${fmtRs(o.netProfit.value)}. ${oppLine}${goalLine}`).trim();
  }

  return isEn
    ? `Business Overview: Total Sales ${fmtRs(o.totalSales.value)} (${o.totalSales.changePct >= 0 ? '+' : ''}${o.totalSales.changePct}%), Net Profit ${fmtRs(o.netProfit.value)}, Orders ${o.totalOrders.value}, Avg Order ${fmtRs(o.avgOrderValue.value)}.${topProd ? ` Top item: ${topProd.name}.` : ''}`
    : `Aap ke business ka haal: Total Sales ${fmtRs(o.totalSales.value)} (${o.totalSales.changePct >= 0 ? '+' : ''}${o.totalSales.changePct}%), Net Profit ${fmtRs(o.netProfit.value)}, Orders ${o.totalOrders.value}, Average Bill ${fmtRs(o.avgOrderValue.value)}.${topProd ? ` Top item: ${topProd.name}.` : ''}`;
}

// ---------------- Transcription (STT) ----------------

async function transcribeAudio({ audioBytes, mimeType = 'audio/webm' }) {
  const groqKey = keyForProvider('groq');
  const cfToken = keyForProvider('cloudflare');
  const cfAccount = accountIdForCloudflare();
  const buffer = Buffer.from(String(audioBytes), 'base64');

  if (groqKey && !inCooldown('groq')) {
    try {
      const form = new FormData();
      form.append('file', new Blob([buffer], { type: mimeType }), 'audio.webm');
      form.append('model', MODEL.sttGroq);
      form.append('response_format', 'json');
      const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${groqKey}` },
        body: form,
        signal: abortable(120000).controller.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data?.error?.message || `Groq STT HTTP ${res.status}`;
        throw new Error(res.status === 429 ? `429 ${msg}` : msg);
      }
      const transcript = String(data?.text || '').trim();
      if (!transcript) throw new Error('Empty transcription from Groq');
      return { transcript, provider: 'groq' };
    } catch (err) {
      if (isQuotaError(err)) markCooldown('groq');
    }
  }

  if (cfToken && cfAccount && !inCooldown('cloudflare')) {
    try {
      const res = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfAccount)}/ai/run/${encodeURIComponent(MODEL.sttCf)}`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${cfToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ audio: `data:${mimeType};base64,${String(audioBytes)}` }),
          signal: abortable(120000).controller.signal,
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data?.errors?.[0]?.message || `Cloudflare STT HTTP ${res.status}`;
        throw new Error(res.status === 429 ? `429 ${msg}` : msg);
      }
      if (data && data.success === false) throw new Error(data?.errors?.[0]?.message || 'Cloudflare STT failed');
      const transcript = String(data?.result?.text || '').trim();
      if (!transcript) throw new Error('Empty transcription from Cloudflare');
      return { transcript, provider: 'cloudflare' };
    } catch (err) {
      if (isQuotaError(err)) markCooldown('cloudflare');
    }
  }

  return { transcript: '', provider: null };
}

// ---------------- Voice command parsing ----------------

async function parseVoiceCommand({ audioBytes, mimeType, textOverride }) {
  let transcript = String(textOverride || '').trim();
  let sttProvider = null;
  if (!transcript && audioBytes) {
    const result = await transcribeAudio({ audioBytes, mimeType });
    transcript = result.transcript;
    sttProvider = result.provider;
  }

  const catalog = buildCompactCatalog();
  let parsed = null;
  try {
    const { text, provider } = await runChain({
      task: 'fast',
      systemPrompt: VOICE_SYSTEM_PROMPT('ur'),
      messages: [{ role: 'user', content: `Transcript: "${transcript}"` }],
    });
    try {
      parsed = JSON.parse(extractJson(text));
    } catch {
      parsed = { intent: 'qna', fields: {}, missingFields: [], summary: text };
    }
    parsed._provider = provider;
  } catch {
    parsed = { intent: 'qna', fields: {}, missingFields: [], summary: transcript ? `Sun liya: "${transcript}". Kuch AI providers available nahi hain, isliye main command nahi samajh sain. Type kar ke bhejein ya phir try again karein.` : '', _provider: null };
  }

  return {
    transcript,
    intent: parsed.intent || 'unknown',
    summary: parsed.summary || '',
    fields: parsed.fields || {},
    missingFields: Array.isArray(parsed.missingFields) ? parsed.missingFields : [],
    sttProvider,
    provider: parsed._provider,
  };
}

// ---------------- Voice action execution ----------------

const REQUIRED_FIELDS = {
  record_expense: ['category', 'amount'],
  record_purchase: ['supplier', 'item', 'qty', 'totalCost'],
  create_order: ['orderType', 'items'],
  create_inventory_item: ['name', 'sellingPrice'],
  pay_staff: ['staff', 'amount'],
};

function resolveStaffId(name) {
  const month = new Date().toISOString().slice(0, 7);
  const staff = expensesRepo.listStaff(month).find((s) => String(s.name || '').toLowerCase() === String(name || '').toLowerCase());
  if (!staff) throw new Error(`Staff member "${name}" not found.`);
  return staff;
}

function resolveSupplierId(name) {
  const supplier = suppliersRepo.listSuppliers().find((s) => String(s.name || '').toLowerCase() === String(name || '').toLowerCase());
  if (!supplier) throw new Error(`Supplier "${name}" not found.`);
  return supplier;
}

function resolveInventoryItemId(name) {
  const item = inventoryRepo.listInventoryItems({}).find((i) => String(i.name || '').toLowerCase() === String(name || '').toLowerCase());
  if (!item) throw new Error(`Product "${name}" not found in stock.`);
  return item;
}

function resolveMenuItemId(name) {
  const item = itemsRepo.listItems({ onlyAvailable: false }).find((i) => String(i.name || '').toLowerCase() === String(name || '').toLowerCase());
  if (!item) throw new Error(`Menu item "${name}" not found.`);
  return item;
}

function resolveAccountId(name) {
  if (!name) return null;
  const account = accountsRepo.listAccounts({ is_active: 1 }).find((a) => String(a.name || '').toLowerCase() === String(name || '').toLowerCase());
  if (!account) throw new Error(`Account "${name}" not found.`);
  return account.id;
}

async function executeVoiceAction({ intent, fields }) {
  const f = fields || {};
  const missing = (REQUIRED_FIELDS[intent] || []).filter((key) => f[key] == null || String(f[key]).trim() === '');
  if (missing.length > 0) {
    throw new Error(`Missing required field(s): ${missing.join(', ')}`);
  }

  const month = new Date().toISOString().slice(0, 7);
  const defaultAcct = accountsRepo.listAccounts({ is_active: 1 }).find((a) => !a.is_petty && a.is_default) || accountsRepo.listAccounts({ is_active: 1 })[0];

  switch (intent) {
    case 'record_expense': {
      const amt = +(Number(f.amount) || 0).toFixed(2);
      if (amt <= 0) throw new Error('Amount must be greater than zero.');
      const paymentMode = f.paymentMode === 'credit' ? 'credit' : f.paymentMode === 'partial' ? 'partial' : 'paid';
      const paidAmount = paymentMode === 'partial' ? +(Number(f.paidAmount || f.amount) || 0).toFixed(2) : null;
      return expensesRepo.recordExpense({
        category: String(f.category).trim(),
        amount: amt,
        description: f.description ? String(f.description).trim() : null,
        expenseDate: f.expenseDate || new Date().toISOString().slice(0, 10),
        accountId: f.accountId ? Number(f.accountId) : (defaultAcct ? defaultAcct.id : null),
        paymentMode,
        paidAmount,
        idempotencyKey: `voice_expense_${Date.now()}`,
      });
    }
    case 'record_purchase': {
      const supplier = resolveSupplierId(f.supplier);
      const item = resolveInventoryItemId(f.item);
      const qty = +(Number(f.qty) || 0).toFixed(4);
      const cost = +(Number(f.totalCost) || 0).toFixed(2);
      if (qty <= 0) throw new Error('Quantity must be greater than zero.');
      if (cost < 0) throw new Error('Total cost cannot be negative.');
      const paymentMode = f.paymentMode === 'credit' ? 'credit' : f.paymentMode === 'partial' ? 'partial' : 'paid';
      const paidAmount = paymentMode === 'partial' ? +(Number(f.paidAmount || 0) || 0).toFixed(2) : null;
      return inventoryRepo.recordPurchaseBatch({
        supplierId: supplier.id,
        items: [{ inventoryItemId: item.id, quantity: qty, totalCost: cost, sellingPrice: f.sellingPrice != null ? +(Number(f.sellingPrice)).toFixed(2) : null }],
        paymentStatus: paymentMode === 'credit' ? 'unpaid' : paymentMode === 'partial' ? 'partial' : 'paid',
        paidAmount: paymentMode === 'paid' ? cost : paidAmount,
        accountId: f.accountId ? Number(f.accountId) : (defaultAcct ? defaultAcct.id : null),
        idempotencyKey: `voice_purchase_${Date.now()}`,
      });
    }
    case 'create_order': {
      let items = f.items;
      if (typeof items === 'string') {
        try { items = JSON.parse(items); } catch { items = [{ name: items, quantity: 1, unitPrice: 0 }]; }
      }
      if (!Array.isArray(items) || items.length === 0) throw new Error('Order needs at least one item.');
      const lines = items.map((l) => {
        const menuItem = resolveMenuItemId(l.name);
        const qty = +(Number(l.quantity) || 0).toFixed(4);
        const unitPrice = +(Number(l.unitPrice || 0) || 0).toFixed(2);
        if (qty <= 0) throw new Error(`Quantity for ${l.name} must be greater than zero.`);
        return { itemId: menuItem.id, name: menuItem.name, quantity: qty, unitPrice };
      });
      return ordersRepo.createOrder({
        orderType: f.orderType || 'Takeaway',
        taxRate: Number(f.taxRate || 0),
        deliveryCharge: Number(f.deliveryCharge || 0),
        lines,
        paymentAccountId: f.accountId ? Number(f.accountId) : (defaultAcct ? defaultAcct.id : null),
      });
    }
    case 'create_inventory_item': {
      const sell = Math.max(0, +(Number(f.sellingPrice) || 0).toFixed(2));
      if (sell <= 0) throw new Error('Selling price must be greater than zero.');
      return inventoryRepo.createInventoryItem({
        name: String(f.name).trim(),
        category: f.category || 'General',
        unit: f.unit || 'pcs',
        sellingPrice: sell,
        lowStockThreshold: Number(f.lowStockThreshold || 0),
      });
    }
    case 'pay_staff': {
      const staff = resolveStaffId(f.staff);
      const amt = +(Number(f.amount) || 0).toFixed(2);
      if (amt <= 0) throw new Error('Amount must be greater than zero.');
      return expensesRepo.payStaffSalary({
        staffId: staff.id,
        payType: 'amount',
        amount: amt,
        payMonth: month,
        accountId: f.accountId ? Number(f.accountId) : (defaultAcct ? defaultAcct.id : null),
        notes: f.notes ? String(f.notes).trim() : null,
        idempotencyKey: `voice_staff_${Date.now()}`,
      });
    }
    default:
      throw new Error(`Could not understand command intent: ${intent}`);
  }
}

// ---------------- SmartKode AI chat (deep analysis) ----------------

async function askAssistant({
  question,
  history = [],
  lang = 'ur',
  startDate,
  endDate,
  prevStartDate,
  prevEndDate,
}) {
  const cleanQuestion = String(question || '').trim();
  if (!cleanQuestion) {
    throw new Error('Question is required');
  }

  const dashboard = getAiDashboard({ startDate, endDate, prevStartDate, prevEndDate });
  const goals = listGoals();
  const settings = getProviderSettings();

  const cacheKey = `auto|${lang}|${dashboard.range.startDate}|${dashboard.range.endDate}|${cleanQuestion.toLowerCase()}`;
  const cachedEntry = RESPONSE_CACHE.get(cacheKey);
  if (cachedEntry && Date.now() - cachedEntry.ts < CACHE_TTL_MS && history.length === 0) {
    return {
      ...cachedEntry.value,
      cached: true,
      usageToday: settings.usageToday,
      dailyLimit: settings.dailyLimit,
    };
  }

  const activeProvider = 'auto';
  const systemPrompt = buildSystemPrompt(lang, dashboard, goals);
  const recentHistory = Array.isArray(history) ? history.slice(-6) : [];
  const messages = [...recentHistory, { role: 'user', content: cleanQuestion }];

  if (settings.usageToday >= settings.dailyLimit) {
    return {
      ok: true,
      answer: buildLocalFallbackAnswer({ question: cleanQuestion, lang, dashboard, goals }),
      mode: 'offline_fallback',
      reason: 'limit_reached',
      notice: lang === 'en'
        ? 'Daily AI credit limit reached (resets at 12:00 AM) — showing offline POS analysis.'
        : 'Aaj ke AI credits khatam ho gaye hain (raat 12:00 baje reset honge) — offline POS data se jawab diya gaya hai.',
      provider: activeProvider,
      model: null,
      switchedFrom: null,
      notice: null,
      cached: false,
      usageToday: settings.usageToday,
      dailyLimit: settings.dailyLimit,
    };
  }

  let result;
  try {
    result = await runChain({ task: 'deep', systemPrompt, messages });
  } catch (err) {
    return {
      ok: true,
      answer: buildLocalFallbackAnswer({ question: cleanQuestion, lang, dashboard, goals }),
      mode: 'offline_fallback',
      reason: 'api_error',
      error: err.message || 'All AI providers failed',
      notice: lang === 'en'
        ? 'Live AI models are temporarily unavailable — showing offline POS analysis.'
        : 'Live AI models is waqt available nahi thay — offline POS data ki buniyad par jawab diya gaya hai.',
      provider: activeProvider,
      model: null,
      switchedFrom: null,
      notice: null,
      cached: false,
      usageToday: settings.usageToday,
      dailyLimit: settings.dailyLimit,
    };
  }

  const { text, tokens, provider } = result;
  logAiUsage({ provider, model: MODEL.deepGemini, tokensUsed: tokens, status: 'ok' });
  const updatedStats = getUsageStats();
  const finalResult = {
    ok: true,
    answer: text,
    mode: 'ai',
    provider,
    model: null,
    switchedFrom: null,
    notice: null,
    cached: false,
    usageToday: updatedStats.usageToday,
    dailyLimit: settings.dailyLimit,
  };
  if (history.length === 0) {
    RESPONSE_CACHE.set(cacheKey, { ts: Date.now(), value: finalResult });
  }
  return finalResult;
}

module.exports = {
  getProviderSettings,
  saveProviderSettings,
  testProviderConnectivity,
  askAssistant,
  transcribeAudio,
  parseVoiceCommand,
  executeVoiceAction,
};
