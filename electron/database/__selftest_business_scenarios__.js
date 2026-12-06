'use strict';
/**
 * Scenario tests for Cash & Sales (npm run db:test:scenarios).
 * Each block is a real-life situation: business-hour edges, a forgotten close,
 * several forgotten days, shop closed, changing the day start, and every petty
 * cash rule. Uses a throw-away database.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { initDatabase, getDb, closeDatabase } = require('./db');

initDatabase(fs.mkdtempSync(path.join(os.tmpdir(), 'pos-scn-')));
const db = getDb();
const biz = require('./repositories/businessCash');
const { businessKeyOf } = biz._internals;
const setStart = (hhmm) => db.prepare(`UPDATE app_settings SET value = ? WHERE key = 'day_start_time'`).run(hhmm);
const startMinOf = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

const pad = (n) => String(n).padStart(2, '0');
const key = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const shift = (k, n) => { const [y, m, d] = k.split('-').map(Number); return key(new Date(y, m - 1, d + n)); };
let passed = 0;
const scenario = (name, fn) => { fn(); passed++; console.log(`  ok - ${name}`); };
const reset = () => { db.exec(`DELETE FROM order_items; DELETE FROM orders; DELETE FROM petty_entries; DELETE FROM cash_days;`); };
const sale = (date, time, amount) => biz.createMissingOrder({ date, time, amount, note: 'test sale' });
const today = () => businessKeyOf(new Date(), startMinOf(db.prepare(`SELECT value FROM app_settings WHERE key='day_start_time'`).get().value));

// ---------------------------------------------------------------- business hours
for (const start of ['00:00', '03:00', '15:00']) {
  scenario(`business hours: day starts at ${start} - boundary orders land in the right day`, () => {
    reset(); setStart(start);
    const sm = startMinOf(start);
    const K = shift(today(), -4);
    const at = (y, m, d, hh, mm) => businessKeyOf(new Date(y, m - 1, d, hh, mm), sm);
    const [y, m, d] = K.split('-').map(Number);
    const startH = Math.floor(sm / 60), startM = sm % 60;
    assert.strictEqual(at(y, m, d, startH, startM), K, 'exactly at day start = new day');
    const justBefore = new Date(y, m - 1, d, startH, startM - 1);
    assert.strictEqual(businessKeyOf(justBefore, sm), shift(K, -1), 'one minute before day start = previous day');
    // Orders: first minute of the day, late evening, and just after midnight (if day does not start at 00:00).
    sale(K, start, 100);
    sale(K, '23:59', 200);
    if (start !== '00:00') sale(K, '00:30', 400); // belongs to K although the calendar date is K+1
    sale(shift(K, 1), start, 800);                 // next business day
    const o1 = biz.getOverview({ from: K, to: K }).sales.total;
    const o2 = biz.getOverview({ from: shift(K, 1), to: shift(K, 1) }).sales.total;
    assert.strictEqual(o1, start === '00:00' ? 300 : 700, `day ${K} total`);
    assert.strictEqual(o2, 800);
    assert.strictEqual(biz.getOverview({ from: K, to: shift(K, 1) }).sales.total, o1 + o2, 'range = sum of days');
  });
}

// ------------------------------------------------------------ forgot to close
scenario('forgot to close yesterday: it is flagged, today suggests an ESTIMATE, counting fixes everything', () => {
  reset(); setStart('03:00');
  const T = today(), Y = shift(T, -1);
  biz.setOpening({ date: Y, amount: 5000, confirmGap: true });
  sale(Y, '12:00', 1500);
  biz.addPetty({ kind: 'topup', amount: 1000, date: Y, time: '12:30' });
  biz.addPetty({ kind: 'till_spend', amount: 300, category: 'Gas Cylinder', date: Y, time: '13:00' });
  // Y expected = 5000 + 1500 - 1000 - 300 = 5200, never counted.
  let ov = biz.getOverview({ from: T, to: T });
  assert.deepStrictEqual(ov.cashBox.pendingDays, [Y], 'yesterday is pending even though the screen shows today');
  assert.strictEqual(ov.cashBox.suggestedOpening, null);
  let day = biz._internals.computeDay(T, startMinOf('03:00'));
  assert.strictEqual(day.suggestedOpening, null, 'nothing was ever counted -> no suggestion');
  let alerts = biz.getAlerts();
  assert(alerts.some((a) => a.id.startsWith('uncounted:') && a.level === 'important'), 'important alert: past day not counted');
  assert(alerts.some((a) => a.id.startsWith('opening:')), 'alert: confirm today opening');
  // The owner counts yesterday late.
  biz.closeDay({ date: Y, counted: 5200 });
  assert.deepStrictEqual(biz.getOverview({ from: T, to: T }).cashBox.pendingDays, []);
  day = biz._internals.computeDay(T, startMinOf('03:00'));
  assert.strictEqual(day.suggestedOpening, 5200);
  assert.strictEqual(day.suggestedEstimated, false);
  assert(!biz.getAlerts().some((a) => a.id.startsWith('uncounted:')), 'alert disappears once done');
});

scenario('several forgotten days: opening is rolled forward and marked as an estimate', () => {
  reset(); setStart('03:00');
  const T = today();
  const D4 = shift(T, -4), D3 = shift(T, -3), D2 = shift(T, -2);
  biz.setOpening({ date: D4, amount: 3000, confirmGap: true });
  biz.closeDay({ date: D4, counted: 3000 });
  sale(D3, '13:00', 2000);                       // not counted
  sale(D2, '13:00', 1000);                       // not counted
  biz.addPetty({ kind: 'till_spend', amount: 200, category: 'Cleaning', date: D2, time: '14:00' });
  const day = biz._internals.computeDay(T, startMinOf('03:00'));
  assert.strictEqual(day.suggestedOpening, 3000 + 2000 + 1000 - 200);
  assert.strictEqual(day.suggestedEstimated, true);
  assert.strictEqual(day.suggestedFrom, D4);
  assert.deepStrictEqual(biz.getOverview({ from: T, to: T }).cashBox.pendingDays, [D3, D2]);
  // An opening the owner typed on a later day is trusted over the estimate.
  biz.setOpening({ date: D2, amount: 6000, confirmGap: true });
  assert.strictEqual(biz._internals.computeDay(T, startMinOf('03:00')).suggestedOpening, 6000 + 1000 - 200);
});

scenario('shop closed on a day (no orders, no petty): never nagged, carry-forward just continues', () => {
  reset(); setStart('03:00');
  const T = today(), D3 = shift(T, -3);
  biz.setOpening({ date: D3, amount: 2500, confirmGap: true });
  biz.closeDay({ date: D3, counted: 2500 });
  // D2 and D1 have nothing at all.
  assert.deepStrictEqual(biz.getOverview({ from: T, to: T }).cashBox.pendingDays, []);
  const day = biz._internals.computeDay(T, startMinOf('03:00'));
  assert.strictEqual(day.suggestedOpening, 2500);
  assert.strictEqual(day.suggestedEstimated, false);
});

scenario('counted, then something changes (new order / cancelled expense): owner is told', () => {
  reset(); setStart('03:00');
  const T = today(), sm = startMinOf('03:00');
  biz.setOpening({ date: T, amount: 1000, confirmGap: true });
  sale(T, '03:05', 500);
  biz.addPetty({ kind: 'topup', amount: 400, category: 'From Cash Box' });
  let d = biz.closeDay({ date: T, counted: 1100 });
  assert.strictEqual(d.difference, 0);
  assert.strictEqual(d.changedAfterCount, false);
  // a customer pays after counting
  sale(T, '03:10', 200);
  d = biz._internals.computeDay(T, sm);
  assert.strictEqual(d.difference, -200);
  assert.strictEqual(d.changedAfterCount, true);
  assert(biz.getAlerts().some((a) => a.id.startsWith('changed:')));
  biz.closeDay({ date: T, counted: 1300 });
  assert(!biz.getAlerts().some((a) => a.id.startsWith('changed:')), 'recount clears it');
  // adding the forgotten order that explains an OVER difference does not leave a scary warning behind
  biz.closeDay({ date: T, counted: 1500, reason: 'Order not punched' });
  assert.strictEqual(biz._internals.computeDay(T, sm).difference, 200);
  biz.createMissingOrder({ date: T, amount: 200, note: 'forgot' });
  const fixed = biz._internals.computeDay(T, sm);
  assert.strictEqual(fixed.difference, 0);
  assert(!biz.getAlerts().some((a) => a.id.startsWith('changed:')), 'no alert when the difference is 0');
});

scenario('difference rules: under Rs 0.50 is matched, over needs a reason; reopen clears the count', () => {
  reset(); setStart('00:00');
  const T = today();
  biz.setOpening({ date: T, amount: 1000, confirmGap: true });
  assert.doesNotThrow(() => biz.closeDay({ date: T, counted: 1000.4 }));
  assert.throws(() => biz.closeDay({ date: T, counted: 1000.6 }), /reason/);
  assert.throws(() => biz.closeDay({ date: T, counted: -5 }), /negative/);
  biz.closeDay({ date: T, counted: 900, reason: 'Staff took cash' });
  const re = biz.reopenDay({ date: T });
  assert.strictEqual(re.counted, null);
  assert.strictEqual(re.changedAfterCount, false);
  // opening cannot be edited silently after a count - re-open first, then it moves the difference
  biz.closeDay({ date: T, counted: 1000 });
  assert.throws(() => biz.setOpening({ date: T, amount: 1200, confirmGap: true }), /already counted/);
  biz.reopenDay({ date: T });
  biz.setOpening({ date: T, amount: 1200, confirmGap: true });
  biz.closeDay({ date: T, counted: 1000, reason: 'Counting mistake' });
  assert.strictEqual(biz._internals.computeDay(T, 0).difference, -200);
  biz.reopenDay({ date: T });
  assert.throws(() => biz.reopenDay({ date: T }), /nothing to re-open/);
});

scenario('validation: opening gap needs confirmation, no future days, no count without opening', () => {
  reset(); setStart('00:00');
  const T = today();
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  const TM = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
  assert.throws(() => biz.closeDay({ date: T, counted: 500 }), /opening cash/, 'cannot count before an opening exists');
  assert.throws(() => biz.setOpening({ date: TM, amount: 500 }), /not started/);
  assert.throws(() => biz.closeDay({ date: TM, counted: 500 }), /not started/);
  assert.throws(() => biz.getOverview({ from: TM, to: TM }), /future/);
  assert.throws(() => biz.addPetty({ kind: 'topup', amount: 10, date: TM }), /not started/);
  assert.throws(() => biz.setOpening({ date: T, amount: -1 }), /negative/);
  biz.setOpening({ date: T, amount: 1000 });
  const y = new Date(); y.setDate(y.getDate() - 1);
  const Y = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
  biz.setOpening({ date: Y, amount: 700 });
  biz.closeDay({ date: Y, counted: 700 });
  assert.throws(() => biz.setOpening({ date: T, amount: 900 }), /confirm/, 'differs from yesterday closing');
  const ok = biz.setOpening({ date: T, amount: 900, confirmGap: true });
  assert.strictEqual(ok.openingGap, 200);
  const ov = biz.getOverview({ from: T, to: T }).cashBox;
  assert.strictEqual(ov.previous.date, Y);
  assert.strictEqual(ov.openingGap, 200);
  // petty: back-dated spend is checked against that day's balance
  biz.addPetty({ kind: 'topup', amount: 300 });
  assert.throws(() => biz.addPetty({ kind: 'spend', amount: 400, category: 'Cleaning' }), /only has/);
});

// ---------------------------------------------------------------- petty cash
scenario('petty cash: every guard rail', () => {
  reset(); setStart('00:00');
  const T = today();
  assert.throws(() => biz.addPetty({ kind: 'topup', amount: 100 }), /opening cash first/, 'no opening ever -> must confirm first');
  biz.setOpening({ date: T, amount: 1000, confirmGap: true });
  assert.throws(() => biz.addPetty({ kind: 'topup', amount: 1500 }), /cash box should only have/);
  assert.throws(() => biz.addPetty({ kind: 'till_spend', amount: 1500, category: 'Bills' }), /cash box should only have/);
  assert.throws(() => biz.addPetty({ kind: 'spend', amount: 100, category: 'Tea & Snacks' }), /only has/);
  assert.throws(() => biz.addPetty({ kind: 'return', amount: 100 }), /only has/);
  assert.throws(() => biz.addPetty({ kind: 'topup', amount: 0 }), /greater than zero/);
  assert.throws(() => biz.addPetty({ kind: 'bogus', amount: 5 }), /Unknown/);
  const up = biz.addPetty({ kind: 'topup', amount: 600 });
  const sp = biz.addPetty({ kind: 'spend', amount: 250, category: 'Tea & Snacks', note: 'chai' });
  assert.strictEqual(biz.getOverview({ from: T, to: T }).petty.balanceNow, 350);
  assert.strictEqual(biz.getOverview({ from: T, to: T }).cashBox.expected, 400, '1000 - 600 top-up');
  // spending the last of petty cash is fine; one rupee more is not
  biz.addPetty({ kind: 'spend', amount: 350, category: 'Cleaning' });
  assert.throws(() => biz.addPetty({ kind: 'spend', amount: 1, category: 'Cleaning' }), /only has/);
  // top-up cannot be cancelled while its money is already spent
  assert.throws(() => biz.voidPetty({ id: up.id, reason: 'oops' }), /already spent/);
  biz.voidPetty({ id: sp.id, reason: 'Entered twice' });
  assert.strictEqual(biz.getOverview({ from: T, to: T }).petty.balanceNow, 250);
  assert.throws(() => biz.voidPetty({ id: sp.id, reason: 'again' }), /already/);
  const opening = db.prepare(`SELECT id FROM petty_entries LIMIT 1`).get();
  assert(opening);
  // return puts money back into the box
  biz.addPetty({ kind: 'return', amount: 100 });
  assert.strictEqual(biz.getOverview({ from: T, to: T }).cashBox.expected, 500);
});

scenario('cancelling an expense on a day that was already counted tells the screen to recount', () => {
  reset(); setStart('00:00');
  const T = today();
  biz.setOpening({ date: T, amount: 2000, confirmGap: true });
  const e = biz.addPetty({ kind: 'till_spend', amount: 300, category: 'Repair' });
  biz.closeDay({ date: T, counted: 1700 });
  const res = biz.voidPetty({ id: e.id, reason: 'Wrong amount' });
  assert.strictEqual(res.affectsCountedDay, true);
  const d = biz._internals.computeDay(T, 0);
  assert.strictEqual(d.difference, -300);
  assert.strictEqual(d.changedAfterCount, true);
});

scenario('legacy opening balance never counts as spending or income', () => {
  reset(); setStart('00:00');
  db.prepare(`INSERT INTO petty_entries (kind, amount, category, business_date) VALUES ('opening', 900, 'Opening Balance', date('now'))`).run();
  const T = today();
  biz.setOpening({ date: T, amount: 500, confirmGap: true });
  const ov = biz.getOverview({ from: T, to: T });
  assert.strictEqual(ov.petty.balanceNow, 900);
  assert.strictEqual(ov.petty.spent, 0);
  assert.strictEqual(ov.cashBox.expected, 500, 'the old balance does not touch the cash box');
  assert.strictEqual(biz.listPetty({ from: T, to: T }).total, 0, 'and is not listed as an entry');
});

scenario('owner changes "Day starts at" later: petty cash and sales both follow the NEW setting', () => {
  reset(); setStart('00:00');
  const T = today();
  biz.setOpening({ date: T, amount: 5000, confirmGap: true });
  biz.addPetty({ kind: 'topup', amount: 100 });
  setStart('15:00');
  const nowKey = businessKeyOf(new Date(), 900);
  const ov = biz.getOverview({ from: nowKey, to: nowKey });
  assert.strictEqual(ov.petty.topups, 100, 'the entry is found under the business day it now belongs to');
  setStart('00:00');
});

scenario('multi-day period: opening = first day, difference = sum of counted days, uncounted days are reported', () => {
  reset(); setStart('00:00');
  const T = today(), D2 = shift(T, -2), D1 = shift(T, -1);
  biz.setOpening({ date: D2, amount: 1000, confirmGap: true }); sale(D2, '12:00', 500); biz.closeDay({ date: D2, counted: 1450, reason: 'Wrong change' }); // -50
  biz.setOpening({ date: D1, amount: 1450, confirmGap: true }); sale(D1, '12:00', 100);                                                              // uncounted
  const ov = biz.getOverview({ from: D2, to: T });
  assert.strictEqual(ov.cashBox.isSingleDay, false);
  assert.strictEqual(ov.cashBox.opening, 1000);
  assert.strictEqual(ov.cashBox.difference, -50);
  assert.strictEqual(ov.cashBox.unclosedDays >= 2, true);
  assert.strictEqual(ov.sales.total, 600);
  const ex = biz.exportData({ from: D2, to: T });
  assert.strictEqual(ex.days.length, 3);
});

scenario('categories: no category is forced; all menu categories are available to pick; graph covers all sales', () => {
  reset(); setStart('00:00');
  const items = require('./repositories/items');
  const orders = require('./repositories/orders');
  const a = items.createItem({ sku: 'S1', name: 'Zinger', category: 'Burgers', price: 500 });
  items.createItem({ sku: 'S2', name: 'Cola', category: 'Drinks', price: 100 });
  orders.createOrder({ orderType: 'Takeaway', taxRate: 0, lines: [{ itemId: a.id, name: 'Zinger', quantity: 2, unitPrice: 500 }] });
  const ov = biz.getOverview({ from: today(), to: today() });
  assert.strictEqual(ov.activeCategory, null);
  assert(ov.categories.map((c) => c.category).includes('Drinks'), 'available list has every menu category');
  assert.strictEqual(ov.series.points.reduce((s, p) => s + p.value, 0), 1000, 'graph = all sales when no category is picked');
  const one = biz.getOverview({ from: today(), to: today(), category: 'Drinks' });
  assert.strictEqual(one.activeCategory, 'Drinks');
  assert.strictEqual(one.series.points.reduce((s, p) => s + p.value, 0), 0);
});

scenario('customer hands over notes: change returned stays out of the box, change NOT returned stays in', () => {
  reset(); setStart('00:00');
  const orders = require('./repositories/orders');
  const items = require('./repositories/items');
  const it = items.createItem({ sku: 'N1', name: 'Pizza', category: 'Pizza', price: 1200 });
  const T = today();
  biz.setOpening({ date: T, amount: 1000, confirmGap: true });
  const line = [{ itemId: it.id, name: 'Pizza', quantity: 1, unitPrice: 1200 }];
  // A) 1 x 5000 given, 3800 returned as 3 x 1000 + 1 x 500 + 3 x 100
  orders.createOrder({ orderType: 'Takeaway', taxRate: 0, lines: line, cashReceived: 5000, changeReturned: 3800, receivedNotes: { 5000: 1 }, returnedNotes: { 1000: 3, 500: 1, 100: 3 } });
  assert.strictEqual(biz.getOverview({ from: T, to: T }).cashBox.expected, 1000 + 1200);
  // B) 2 x 1000 given, change 800 NOT returned (shop had no change) -> all 2000 sits in the box
  orders.createOrder({ orderType: 'Takeaway', taxRate: 0, lines: line, cashReceived: 2000, changeReturned: 0, receivedNotes: { 1000: 2 } });
  assert.strictEqual(biz.getOverview({ from: T, to: T }).cashBox.expected, 1000 + 1200 + 2000);
  // C) old-style order without notes still counts its bill
  orders.createOrder({ orderType: 'Takeaway', taxRate: 0, lines: line });
  assert.strictEqual(biz.getOverview({ from: T, to: T }).cashBox.expected, 1000 + 1200 + 2000 + 1200);
  assert.strictEqual(biz.getOverview({ from: T, to: T }).sales.total, 3600, 'sales are always the bill, not the cash handed over');
  // rules
  assert.throws(() => orders.createOrder({ orderType: 'Takeaway', taxRate: 0, lines: line, cashReceived: 1000 }), /less than the bill/);
  assert.throws(() => orders.createOrder({ orderType: 'Takeaway', taxRate: 0, lines: line, cashReceived: 2000, changeReturned: 900 }), /Change returned/);
  assert.throws(() => orders.createOrder({ orderType: 'Takeaway', taxRate: 0, lines: line, cashReceived: 2000, receivedNotes: { 5000: 1 } }), /more than/);
  // the list: totals + note counts
  const list = biz.salesList({ from: T, to: T });
  assert.strictEqual(list.summary.orders, 3);
  assert.strictEqual(list.summary.withCash, 2);
  assert.strictEqual(list.summary.cashReceived, 7000);
  assert.strictEqual(list.summary.changeReturned, 3800);
  assert.strictEqual(list.summary.notReturned, 800);
  assert.deepStrictEqual(list.summary.notesReceived, [{ denom: 5000, count: 1 }, { denom: 1000, count: 2 }]);
  assert.deepStrictEqual(list.summary.notesReturned.map((n) => [n.denom, n.count]), [[1000, 3], [500, 1], [100, 3]]);
  assert.strictEqual(list.rows.length, 3);
});

scenario('bank / wallet sales never enter the cash box, even with a cash amount typed', () => {
  reset(); setStart('00:00');
  const orders = require('./repositories/orders');
  const items = require('./repositories/items');
  const it = items.createItem({ sku: 'W1', name: 'Burger', category: 'Burgers', price: 500 });
  const wallet = db.prepare(`INSERT INTO accounts (name, type) VALUES ('JazzCash','wallet')`).run().lastInsertRowid;
  const T = today();
  biz.setOpening({ date: T, amount: 0, confirmGap: true });
  orders.createOrder({ orderType: 'Takeaway', taxRate: 0, paymentAccountId: wallet, lines: [{ itemId: it.id, name: 'Burger', quantity: 2, unitPrice: 500 }] });
  const ov = biz.getOverview({ from: T, to: T });
  assert.strictEqual(ov.cashBox.expected, 0);
  assert.strictEqual(ov.sales.other, 1000);
  const acc = biz.accountSummary({ from: T, to: T }).accounts;
  assert.strictEqual(acc.find((a) => a.name === 'JazzCash').received, 1000);
});

scenario('items: every menu item listed with sold qty and amount; deleted items still count', () => {
  reset(); setStart('00:00');
  const orders = require('./repositories/orders');
  const items = require('./repositories/items');
  const a = items.createItem({ sku: 'I1', name: 'Zinger Max', category: 'Burgers', price: 500 });
  items.createItem({ sku: 'I2', name: 'Fries', category: 'Sides', price: 150 });
  const gone = items.createItem({ sku: 'I3', name: 'Old Deal', category: 'Deals', price: 900 });
  orders.createOrder({ orderType: 'Takeaway', taxRate: 0, lines: [{ itemId: a.id, name: 'Zinger Max', quantity: 3, unitPrice: 500 }, { itemId: gone.id, name: 'Old Deal', quantity: 1, unitPrice: 900 }] });
  items.deleteItem(gone.id);
  const st = biz.itemStats({ from: today(), to: today() }).items;
  const by = Object.fromEntries(st.map((r) => [r.name, r]));
  assert.strictEqual(by['Zinger Max'].qty, 3);
  assert.strictEqual(by['Zinger Max'].sales, 1500);
  assert.strictEqual(by.Fries.qty, 0, 'unsold items are listed with 0');
  assert.strictEqual(by['Old Deal'].sales, 900, 'a deleted menu item keeps its sales');
  assert.strictEqual(st[0].name, 'Zinger Max', 'best sellers first');
});

scenario('accounts: add, rename, default, remove - with the safety rules', () => {
  const acc = require('./repositories/accounts');
  const jazz = acc.createAccount({ name: 'Easypaisa', type: 'wallet' });
  assert.throws(() => acc.createAccount({ name: ' easypaisa ', type: 'wallet' }), /already exists/);
  acc.renameAccount({ id: jazz.id, name: 'Easy Paisa' });
  assert.throws(() => acc.archiveAccount({ id: acc.getDefaultAccount().id }), /default/);
  acc.setDefaultAccount({ id: jazz.id });
  assert.strictEqual(acc.getDefaultAccount().id, jazz.id);
  const cash = acc.listAccounts().find((a) => a.type === 'cash' && !a.is_petty);
  assert.throws(() => acc.archiveAccount({ id: cash.id }), /at least one cash/);
  acc.setDefaultAccount({ id: cash.id });
  acc.archiveAccount({ id: jazz.id });
  assert(!acc.listAccounts().some((a) => a.id === jazz.id));
  assert(acc.listAccounts({ includeInactive: true }).some((a) => a.id === jazz.id), 'hidden, not deleted');
});

closeDatabase();
console.log(`\n${passed} scenarios passed`);
