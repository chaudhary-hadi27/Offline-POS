'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const { initDatabase, getDb, closeDatabase } = require('./db');
const customersRepo = require('./repositories/customers');
const accountsRepo = require('./repositories/accounts');
const smartkodeAiRepo = require('./repositories/smartkodeAi');
const aiService = require('../ai/aiService');

function ok(label) {
  console.log(`  ok - ${label}`);
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartkode-ai-test-'));
  try {
    initDatabase(tmpDir);
    const db = getDb();

    // 1. Seed shift, item, customers, and orders
    const shiftId = db.prepare(`INSERT INTO shifts (opened_by, status) VALUES ('Tester', 'OPEN')`).run().lastInsertRowid;
    const itemId = db.prepare(`INSERT INTO items (sku, name, category, price, is_available) VALUES ('SKU-TIKKA', 'Chicken Tikka', 'BBQ', 500, 1)`).run().lastInsertRowid;

    const custOldRegular = db.prepare(`INSERT INTO customers (name, phone, phone_normalized) VALUES ('Ali Khan', '03001112222', '03001112222')`).run().lastInsertRowid;
    const custRecentRegular = db.prepare(`INSERT INTO customers (name, phone, phone_normalized) VALUES ('Sara Ahmed', '03003334444', '03003334444')`).run().lastInsertRowid;

    // 3 orders >20 days ago for Ali Khan -> declining_regular
    for (let i = 0; i < 3; i++) {
      const ordId = db.prepare(
        `INSERT INTO orders (shift_id, customer_id, customer_name, customer_phone, order_type, subtotal, total, status, created_at)
         VALUES (?, ?, 'Ali Khan', '03001112222', 'Dine-In', 500, 500, 'COMPLETED', datetime('now', '-' || ? || ' days'))`
      ).run(shiftId, custOldRegular, 20 + i).lastInsertRowid;
      db.prepare(`INSERT INTO order_items (order_id, item_id, item_name_snapshot, quantity, unit_price, total_price) VALUES (?, ?, 'Chicken Tikka', 1, 500, 500)`).run(ordId, itemId);
    }

    // 3 orders within last 3 days for Sara Ahmed -> NOT declining_regular
    for (let i = 0; i < 3; i++) {
      const ordId = db.prepare(
        `INSERT INTO orders (shift_id, customer_id, customer_name, customer_phone, order_type, subtotal, total, status, created_at)
         VALUES (?, ?, 'Sara Ahmed', '03003334444', 'Takeaway', 1000, 1000, 'COMPLETED', datetime('now', '-' || ? || ' days'))`
      ).run(shiftId, custRecentRegular, i).lastInsertRowid;
      db.prepare(`INSERT INTO order_items (order_id, item_id, item_name_snapshot, quantity, unit_price, total_price) VALUES (?, ?, 'Chicken Tikka', 2, 500, 1000)`).run(ordId, itemId);
    }

    // Verify declining_regular & non_regular filters
    const custNonReg = db.prepare(`INSERT INTO customers (name, phone, phone_normalized) VALUES ('Bilal Tariq', '03005556666', '03005556666')`).run().lastInsertRowid;
    const ordNonReg = db.prepare(
      `INSERT INTO orders (shift_id, customer_id, customer_name, customer_phone, order_type, subtotal, total, status, created_at)
       VALUES (?, ?, 'Bilal Tariq', '03005556666', 'Dine-In', 500, 500, 'COMPLETED', datetime('now', '-2 days'))`
    ).run(shiftId, custNonReg).lastInsertRowid;
    db.prepare(`INSERT INTO order_items (order_id, item_id, item_name_snapshot, quantity, unit_price, total_price) VALUES (?, ?, 'Chicken Tikka', 1, 500, 500)`).run(ordNonReg, itemId);

    const declining = customersRepo.listCustomers({ filter: 'declining_regular' });
    assert.strictEqual(declining.rows.length, 1, 'Expected exactly 1 declining regular customer');
    assert.strictEqual(declining.rows[0].name, 'Ali Khan');

    const nonRegs = customersRepo.listCustomers({ filter: 'non_regular' });
    assert.strictEqual(nonRegs.rows.length, 1, 'Expected exactly 1 non-regular customer');
    assert.strictEqual(nonRegs.rows[0].name, 'Bilal Tariq');

    // 2. Verify SmartKode AI Dashboard
    const now = new Date();
    const startDate = new Date(now.getTime() - 30 * 86400000).toISOString().slice(0, 19).replace('T', ' ');
    const endDate = new Date(now.getTime() + 86400000).toISOString().slice(0, 19).replace('T', ' ');
    const prevStartDate = new Date(now.getTime() - 60 * 86400000).toISOString().slice(0, 19).replace('T', ' ');
    const prevEndDate = startDate;

    const dash = smartkodeAiRepo.getAiDashboard({ startDate, endDate, prevStartDate, prevEndDate });
    assert.strictEqual(dash.kpis.totalOrders.value, 7);
    assert.strictEqual(dash.kpis.totalSales.value, 5000);
    assert.strictEqual(dash.customerInsights.decliningRegularCount, 1);
    assert.ok(dash.charts.topProducts.length >= 1);
    assert.ok(dash.charts.categorySales.length >= 1);
    assert.ok(Array.isArray(dash.opportunities));

    // 3. Verify Prediction Engine
    const pred = smartkodeAiRepo.runPrediction({
      extraCustomersPerDay: 20,
      customAvgSpend: 600,
      horizonDays: 30,
      lang: 'ur',
    });
    assert.strictEqual(pred.horizonDays, 30);
    assert.ok(pred.scenario.additionalDailySales > 0);
    assert.strictEqual(pred.forecastSeries.length, 30);
    assert.ok(pred.scenarios30.length >= 5);

    // 4. Verify Business Goals CRUD
    const goalsAfterSave = smartkodeAiRepo.saveGoal({
      title: 'Monthly Sales 1 Lakh',
      metric: 'sales',
      targetValue: 100000,
      deadline: '2026-12-31',
    });
    assert.strictEqual(goalsAfterSave.length, 1);
    const goal = goalsAfterSave[0];
    assert.ok(goal.id > 0);
    const goals = smartkodeAiRepo.listGoals();
    assert.strictEqual(goals.length, 1);
    assert.strictEqual(goals[0].title, 'Monthly Sales 1 Lakh');
    smartkodeAiRepo.deleteGoal(goal.id);
    assert.strictEqual(smartkodeAiRepo.listGoals().length, 0);

    // 5. Verify AI Service key encryption, masking, and offline fallback
    const savedCfg = aiService.saveProviderSettings({
      provider: 'gemini',
      geminiApiKey: 'AIzaSyTestSecretKey123456',
      dailyLimit: 25,
    });
    assert.strictEqual(savedCfg.hasGeminiKey, true);
    assert.ok(!savedCfg.geminiKeyMasked.includes('TestSecretKey'), 'Raw key must never be exposed');
    assert.strictEqual(savedCfg.dailyLimit, 25);

    // Clear key and verify offline Roman Urdu fallback
    aiService.saveProviderSettings({ clearGeminiKey: true });
    const offlineReply = await aiService.askAssistant({
      question: 'Meri sales kaisi hain?',
      lang: 'ur',
      startDate,
      endDate,
      prevStartDate,
      prevEndDate,
    });
    assert.strictEqual(offlineReply.ok, true);
    assert.strictEqual(offlineReply.mode, 'offline_fallback');
    assert.ok(offlineReply.answer.includes('Rs.'), 'Fallback answer should include Rs. formatting');

    // 6. Verify 4-provider settings persistence + masking (no raw keys exposed)
    const fourProviderCfg = aiService.saveProviderSettings({
      dailyLimit: 40,
      groqApiKey: 'gsk_liveGroqSecretKey123456789',
      cfApiToken: 'cf_liveTokenSecret987654321',
      cfAccountId: 'cf-acct-12345',
      geminiApiKey: 'AIzaSyLiveGeminiSecretKey123456',
      openrouterApiKey: 'sk-or-liveOpenRouterSecretKey123456789',
    });
    assert.strictEqual(fourProviderCfg.dailyLimit, 40);
    assert.strictEqual(fourProviderCfg.hasGroqKey, true);
    assert.ok(!fourProviderCfg.groqKeyMasked.includes('liveGroqSecretKey'), 'Groq raw key must never be exposed');
    assert.strictEqual(fourProviderCfg.hasCfKey, true);
    assert.ok(!fourProviderCfg.cfKeyMasked.includes('liveTokenSecret'), 'CF raw token must never be exposed');
    assert.ok(fourProviderCfg.cfAccountMasked.startsWith('cf-'), 'CF account id is masked');
    assert.ok(fourProviderCfg.cfAccountMasked.endsWith('2345'), 'CF account id keeps last 4 chars');
    assert.ok(!fourProviderCfg.cfAccountMasked.includes('cf-acct-12345'), 'CF raw account id never exposed');
    assert.strictEqual(fourProviderCfg.hasGeminiKey, true);
    assert.ok(!fourProviderCfg.geminiKeyMasked.includes('LiveGeminiSecretKey'), 'Gemini raw key must never be exposed');
    assert.strictEqual(fourProviderCfg.hasOpenRouterKey, true);
    assert.ok(!fourProviderCfg.openRouterKeyMasked.includes('liveOpenRouterSecretKey'), 'OpenRouter raw key must never be exposed');

    // Clear individual keys and verify they drop
    const afterClear = aiService.saveProviderSettings({ clearGroqKey: true, clearCfToken: true });
    assert.strictEqual(afterClear.hasGroqKey, false);
    assert.strictEqual(afterClear.hasCfKey, false);
    assert.strictEqual(afterClear.hasGeminiKey, true); // untouched
    assert.strictEqual(afterClear.hasOpenRouterKey, true); // untouched

    // 7. Verify executeVoiceAction validation + a real record_expense execution
    const cashAcct = accountsRepo.listAccounts({ is_active: 1 }).find((a) => a.name === 'Cash in Hand');
    assert.ok(cashAcct, 'Cash in Hand account exists for voice expense test');

    // Missing required fields must throw (executeVoiceAction is async -> assert.rejects)
    await assert.rejects(() => aiService.executeVoiceAction({ intent: 'record_expense', fields: {} }), /Missing required field/);
    await assert.rejects(() => aiService.executeVoiceAction({ intent: 'record_purchase', fields: { supplier: 'X' } }), /Missing required field/);
    await assert.rejects(() => aiService.executeVoiceAction({ intent: 'create_order', fields: { orderType: 'Takeaway' } }), /Missing required field/);
    await assert.rejects(() => aiService.executeVoiceAction({ intent: 'pay_staff', fields: { staff: 'No One', amount: '1000' } }), /not found/);

    // Successful record_expense via voice
    const beforeBal = accountsRepo.getAccountById(cashAcct.id).current_balance;
    const expRes = await aiService.executeVoiceAction({
      intent: 'record_expense',
      fields: { category: 'Fuel & Petrol', amount: '750', paymentMode: 'paid', accountId: cashAcct.id },
    });
    assert.strictEqual(expRes.category, 'Fuel & Petrol');
    assert.strictEqual(expRes.amount, 750);
    assert.strictEqual(expRes.payment_status, 'PAID');
    assert.strictEqual(accountsRepo.getAccountById(cashAcct.id).current_balance, beforeBal - 750);
    ok('executeVoiceAction validates required fields and records an expense');

    console.log('ALL SMARTKODE AI SELFTESTS PASSED');
  } finally {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
