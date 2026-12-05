'use strict';
/**
 * Self-test for the Cash & Sales repository (npm run db:test:business).
 * Uses a throw-away database; never touches real data.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { initDatabase, getDb, closeDatabase } = require('./db');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-biz-'));
initDatabase(dir);
const db = getDb();
const items = require('./repositories/items');
const orders = require('./repositories/orders');
const biz = require('./repositories/businessCash');

const pad = (n) => String(n).padStart(2, '0');
const key = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// Business day starts at 03:00 for this test.
db.prepare(`UPDATE app_settings SET value = '03:00' WHERE key = 'day_start_time'`).run();
const today = biz._internals.businessKeyOf(new Date(), 180);

const cola = items.createItem({ sku: 'DR01', name: 'Cola 500ml', category: 'Drinks', price: 120 });
const burger = items.createItem({ sku: 'BG01', name: 'Zinger Burger', category: 'Burgers', price: 500 });
items.createItem({ sku: 'PZ01', name: 'Fajita Pizza', category: 'Pizza', price: 1200 }); // no sales

const accounts = db.prepare('SELECT * FROM accounts').all();
const cashAcct = accounts.find((a) => a.type === 'cash' && !a.is_petty);
assert(cashAcct, 'default cash account exists');
const wallet = db.prepare(`INSERT INTO accounts (name, type) VALUES ('JazzCash','wallet')`).run().lastInsertRowid;

function sell(lines, paymentAccountId) {
  return orders.createOrder({ orderType: 'Takeaway', taxRate: 0, paymentAccountId, lines });
}
sell([{ itemId: cola.id, name: 'Cola 500ml', quantity: 2, unitPrice: 120 }, { itemId: burger.id, name: 'Zinger Burger', quantity: 1, unitPrice: 500 }], cashAcct.id); // 740 cash
sell([{ itemId: burger.id, name: 'Zinger Burger', quantity: 2, unitPrice: 500 }], wallet); // 1000 wallet

// ---- overview: totals, categories, cash vs wallet
let ov = biz.getOverview({ from: today, to: today });
assert.strictEqual(ov.sales.total, 1740);
assert.strictEqual(ov.sales.cash, 740);
assert.strictEqual(ov.sales.other, 1000);
assert.strictEqual(ov.sales.itemsSold, 5);
const names = ov.categories.map((c) => c.category);
assert.deepStrictEqual(names.sort(), ['Burgers', 'Drinks', 'Pizza']);
assert.strictEqual(ov.categories.find((c) => c.category === 'Pizza').sales, 0, 'zero-sale menu category still listed');
assert.strictEqual(ov.categories.find((c) => c.category === 'Burgers').sales, 1500);
assert.strictEqual(ov.series.points.length, 24, 'single day => 24 hourly buckets');

// ---- opening cash + expected cash (wallet sales never enter the cash box)
let day = biz.setOpening({ date: today, amount: 5000 });
assert.strictEqual(day.expected, 5740);

// ---- petty cash rules
assert.throws(() => biz.addPetty({ kind: 'spend', amount: 100, category: 'Tea' }), /only has/);
biz.addPetty({ kind: 'topup', amount: 2000, category: 'From Cash Box' });
assert.strictEqual(biz.getOverview({ from: today, to: today }).cashBox.expected, 3740, 'top-up leaves the cash box');
const tea = biz.addPetty({ kind: 'spend', amount: 250, category: 'Tea & Snacks', note: 'Chai' });
biz.addPetty({ kind: 'till_spend', amount: 600, category: 'Gas Cylinder', note: 'paid from box' });
ov = biz.getOverview({ from: today, to: today });
assert.strictEqual(ov.petty.balanceNow, 1750);
assert.strictEqual(ov.cashBox.expected, 3140);
assert.throws(() => biz.voidPetty({ id: tea.id, reason: '' }), /why/);
biz.voidPetty({ id: tea.id, reason: 'Entered twice' });
assert.strictEqual(biz.getOverview({ from: today, to: today }).petty.balanceNow, 2000);
assert.throws(() => biz.voidPetty({ id: tea.id, reason: 'again' }), /already/);

// ---- closing with a difference needs a reason; missing order fixes it
assert.throws(() => biz.closeDay({ date: today, counted: 3440 }), /reason/);
day = biz.closeDay({ date: today, counted: 3440, reason: 'Order not punched', note: 'one cola' });
assert.strictEqual(day.expected, 3140);
assert.strictEqual(day.difference, 300);
const fix = biz.createMissingOrder({ date: today, amount: 300, note: 'Forgot to punch' });
assert.strictEqual(fix.day.difference, 0, 'adding the missing order clears the difference');
const o = db.prepare('SELECT entry_source FROM orders WHERE id = ?').get(fix.order.id);
assert.strictEqual(o.entry_source, 'MISSED_ENTRY');

// ---- back-dated order lands in the right business day (01:30 belongs to the previous date)
const yesterday = key(new Date(Date.now() - 86400000));
const yKey = biz._internals.businessKeyOf(new Date(Date.now() - 86400000), 180);
const back = biz.createMissingOrder({ date: yKey, time: '23:15', amount: 450, note: 'Late night' });
assert.strictEqual(back.day.date, yKey);
assert.strictEqual(back.day.cashSales, 450);
const tomorrowBiz = key(new Date(Date.now() + 86400000));
assert.throws(() => biz.createMissingOrder({ date: tomorrowBiz, time: '23:59', amount: 10 }), /future/, 'a sale in the future is refused (always, whatever the clock says)');

// ---- carry-forward: tomorrow's suggested opening is today's counted cash
const tomorrowKey = new Date(); tomorrowKey.setDate(tomorrowKey.getDate() + 1);
const t = biz._internals.computeDay(key(tomorrowKey), 180);
assert.strictEqual(t.openingSet, false);
assert.strictEqual(t.suggestedOpening, 3440);

// ---- multi-day range, history, export
const ov2 = biz.getOverview({ from: yKey, to: today });
assert.strictEqual(ov2.series.unit === 'day' || yKey === today, true);
assert(ov2.sales.total >= 1740 + 300);
assert(biz.listCashDays({ from: yKey, to: today }).length >= 1);
const hist = biz.listPetty({ from: today, to: today });
assert.strictEqual(hist.total, 3, 'includes the cancelled entry');
assert.strictEqual(hist.rows.filter((r) => r.voided_at).length, 1);
const ex = biz.exportData({ from: today, to: today });
assert(ex.items.length >= 2 && ex.petty.length === 3);

// ---- import de-duplication
biz.addPetty({ kind: 'spend', amount: 100, category: 'Safai', note: 'import row', fromImport: true });
assert.throws(() => biz.addPetty({ kind: 'spend', amount: 100, category: 'Safai', note: 'import row', fromImport: true }), /Already imported/);

// ---- legacy petty balance carried over once
closeDatabase();
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-biz2-'));
const db2 = initDatabase(dir2);
db2.prepare(`INSERT INTO accounts (name, type, current_balance, is_petty) VALUES ('Petty','cash',1500,1)`).run();
closeDatabase();
const db3 = initDatabase(dir2);
assert.strictEqual(db3.prepare(`SELECT COALESCE(SUM(amount),0) a FROM petty_entries WHERE kind='opening'`).get().a, 1500, 'old petty balance carried over');
closeDatabase();
initDatabase(dir2); // a third start must NOT carry it over again
assert.strictEqual(getDb().prepare(`SELECT COUNT(*) n FROM petty_entries WHERE kind='opening'`).get().n, 1);
closeDatabase();
console.log('✔ Cash & Sales self-test passed');
