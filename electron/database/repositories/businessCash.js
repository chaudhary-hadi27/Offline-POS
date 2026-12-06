'use strict';

/**
 * Cash & Sales - the single, simple "business" repository that replaces the
 * old Admin Hub (Accounts, Inventory, Expenses, Suppliers, Analytics).
 *
 * Rules that hold everywhere in this file:
 *  1. A "business day" starts at Settings > Day starts at (app_settings.day_start_time)
 *     and runs 24h. Every date in/out of here is the business date the day STARTED on.
 *  2. orders.created_at is stored in UTC. Ranges are built as naive LOCAL
 *     "YYYY-MM-DD HH:MM:SS" strings and converted with datetime(x, 'utc') -
 *     the same convention orders.js uses.
 *  3. Expected cash in the box =
 *       opening + CASH sales - petty top-ups + petty returns - direct-from-box spends
 *     Bank / wallet (EasyPaisa, JazzCash...) sales are NOT counted in the cash box.
 *  4. Nothing is ever hard-deleted here. Wrong entries are VOIDED (kept, with a reason).
 */

const { getDb } = require('../db');
const { createOrder } = require('./orders');
const { logAudit } = require('./audit');

const PETTY_KINDS = ['topup', 'spend', 'return', 'till_spend', 'opening'];

// ---------------------------------------------------------------- time helpers
const pad = (n) => String(n).padStart(2, '0');
const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localStamp = (d) => `${dateKey(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

function parseKey(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
  if (!m) throw new Error(`Invalid date "${key}". Expected YYYY-MM-DD.`);
  return { y: Number(m[1]), m: Number(m[2]) - 1, d: Number(m[3]) };
}

function getDayStartMinutes() {
  const row = getDb().prepare(`SELECT value FROM app_settings WHERE key = 'day_start_time'`).get();
  const [h, m] = String(row?.value || '00:00').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

/** Start instant of a business date (Date). */
function dayStart(key, startMin = getDayStartMinutes()) {
  const { y, m, d } = parseKey(key);
  return new Date(y, m, d, Math.floor(startMin / 60), startMin % 60, 0, 0);
}

/** Business date key that an instant belongs to. */
function businessKeyOf(date, startMin = getDayStartMinutes()) {
  const d = new Date(date);
  const nowMin = d.getHours() * 60 + d.getMinutes();
  if (nowMin < startMin) d.setDate(d.getDate() - 1);
  return dateKey(d);
}

function addDays(key, n) {
  const { y, m, d } = parseKey(key);
  return dateKey(new Date(y, m, d + n));
}

function listDateKeys(from, to) {
  const out = [];
  let cur = from;
  let guard = 0;
  while (cur <= to && guard++ < 800) {
    out.push(cur);
    cur = addDays(cur, 1);
  }
  return out;
}

/** { from, to } business dates -> naive-local start/end strings covering them fully. */
function rawRange(f, t, startMin = getDayStartMinutes()) {
  const start = dayStart(f, startMin);
  const end = new Date(dayStart(addDays(t, 1), startMin).getTime() - 1000);
  return { from: f, to: t, startMin, startLocal: localStamp(start), endLocal: localStamp(end) };
}

/** { from, to } business dates -> naive-local start/end strings covering them fully (validated for user input). */
function rangeOf(from, to) {
  const startMin = getDayStartMinutes();
  const today = businessKeyOf(new Date(), startMin);
  const f = from || today;
  let t = to || f;
  parseKey(f);
  parseKey(t);
  if (t < f) throw new Error('"To" date cannot be before "From" date.');
  if (f > today) throw new Error('"From" date is in the future. Please choose today or an earlier day.');
  if (t > today) t = today; // days that have not started have nothing to show
  const span = (dayStart(t, startMin).getTime() - dayStart(f, startMin).getTime()) / 86400000;
  if (span > 366) throw new Error('Please choose a period of one year or less.');
  return rawRange(f, t, startMin);
}

// -------------------------------------------------------------------- SQL bits
const ORDER_RANGE = `o.deleted_at IS NULL AND o.status = 'COMPLETED'
  AND o.created_at >= datetime(@startLocal, 'utc') AND o.created_at <= datetime(@endLocal, 'utc')`;

/** Orders paid in the cash box (no account recorded, or a cash-type account). */
const IS_CASH_ORDER = `(o.payment_account_id IS NULL OR EXISTS (
  SELECT 1 FROM accounts a WHERE a.id = o.payment_account_id AND a.type = 'cash'))`;

/** Cash that really stays in the box for an order: received - change given back (or the bill if not typed). */
const CASH_NET = `CASE WHEN o.cash_received IS NOT NULL THEN o.cash_received - COALESCE(o.change_returned, 0) ELSE o.total END`;

/** SQL expression: business date (YYYY-MM-DD) of orders.created_at. */
const BIZ_DATE_SQL = `date(datetime(o.created_at, 'localtime'), '-' || @startMin || ' minutes')`;

// ------------------------------------------------------------------ categories
function listCategories() {
  return getDb()
    .prepare(`SELECT DISTINCT category FROM items WHERE category IS NOT NULL AND TRIM(category) <> '' ORDER BY category`)
    .all()
    .map((r) => r.category);
}

function categoryStats(range) {
  const rows = getDb()
    .prepare(
      `SELECT COALESCE(NULLIF(TRIM(i.category), ''), 'Other') AS category,
              COALESCE(SUM(oi.quantity), 0) AS qty,
              COALESCE(SUM(oi.total_price - COALESCE(oi.discount_amount, 0)), 0) AS sales
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         LEFT JOIN items i ON i.id = oi.item_id
        WHERE ${ORDER_RANGE}
        GROUP BY 1`
    )
    .all({ startLocal: range.startLocal, endLocal: range.endLocal });

  const byName = new Map(rows.map((r) => [r.category, r]));
  // Every menu category is shown, even with zero sales in this period.
  for (const name of listCategories()) {
    if (!byName.has(name)) byName.set(name, { category: name, qty: 0, sales: 0 });
  }
  return [...byName.values()]
    .map((r) => ({ category: r.category, qty: Number(r.qty), sales: round2(r.sales) }))
    .sort((a, b) => b.sales - a.sales || a.category.localeCompare(b.category));
}

function categoryDetail({ from, to, category }) {
  const range = rangeOf(from, to);
  const db = getDb();
  const params = { startLocal: range.startLocal, endLocal: range.endLocal, category };
  const catExpr = `COALESCE(NULLIF(TRIM(i.category), ''), 'Other')`;

  const items = db
    .prepare(
      `SELECT oi.item_name_snapshot AS name,
              SUM(oi.quantity) AS qty,
              SUM(oi.total_price - COALESCE(oi.discount_amount, 0)) AS sales,
              COUNT(DISTINCT oi.order_id) AS orders
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         LEFT JOIN items i ON i.id = oi.item_id
        WHERE ${ORDER_RANGE} AND ${catExpr} = @category
        GROUP BY oi.item_name_snapshot
        ORDER BY sales DESC, name ASC`
    )
    .all(params)
    .map((r) => ({
      name: r.name,
      qty: Number(r.qty),
      sales: round2(r.sales),
      orders: Number(r.orders),
      avgPrice: r.qty ? round2(r.sales / r.qty) : 0,
    }));

  // "Example history" shown when a category is opened: the latest sold lines.
  const recent = db
    .prepare(
      `SELECT o.id AS order_id, datetime(o.created_at, 'localtime') AS at,
              oi.item_name_snapshot AS name, oi.quantity AS qty,
              (oi.total_price - COALESCE(oi.discount_amount, 0)) AS amount
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         LEFT JOIN items i ON i.id = oi.item_id
        WHERE ${ORDER_RANGE} AND ${catExpr} = @category
        ORDER BY o.created_at DESC, oi.id DESC
        LIMIT 8`
    )
    .all(params)
    .map((r) => ({ orderId: r.order_id, at: r.at, name: r.name, qty: Number(r.qty), amount: round2(r.amount) }));

  return {
    category,
    range: { from: range.from, to: range.to },
    totalQty: items.reduce((s, r) => s + r.qty, 0),
    totalSales: round2(items.reduce((s, r) => s + r.sales, 0)),
    items,
    recent,
  };
}

/** Sales trend: hourly buckets for a single business day, daily buckets otherwise. */
function salesSeries(range, category) {
  const db = getDb();
  const params = { startLocal: range.startLocal, endLocal: range.endLocal, startMin: range.startMin };
  const catJoin = category
    ? `AND COALESCE(NULLIF(TRIM(i.category), ''), 'Other') = @category`
    : '';
  if (category) params.category = category;

  if (range.from === range.to) {
    const rows = db
      .prepare(
        `SELECT CAST(strftime('%H', datetime(o.created_at, 'localtime')) AS INTEGER) AS hr,
                SUM(oi.total_price - COALESCE(oi.discount_amount, 0)) AS sales
           FROM order_items oi JOIN orders o ON o.id = oi.order_id LEFT JOIN items i ON i.id = oi.item_id
          WHERE ${ORDER_RANGE} ${catJoin}
          GROUP BY hr`
      )
      .all(params);
    const byHr = new Map(rows.map((r) => [r.hr, Number(r.sales)]));
    const startHr = Math.floor(range.startMin / 60);
    const points = [];
    for (let k = 0; k < 24; k++) {
      const hr = (startHr + k) % 24;
      const h12 = hr % 12 === 0 ? 12 : hr % 12;
      points.push({ label: `${h12}${hr < 12 ? 'a' : 'p'}`, value: round2(byHr.get(hr) || 0) });
    }
    return { unit: 'hour', points };
  }

  const rows = db
    .prepare(
      `SELECT ${BIZ_DATE_SQL} AS day, SUM(oi.total_price - COALESCE(oi.discount_amount, 0)) AS sales
         FROM order_items oi JOIN orders o ON o.id = oi.order_id LEFT JOIN items i ON i.id = oi.item_id
        WHERE ${ORDER_RANGE} ${catJoin}
        GROUP BY day`
    )
    .all(params);
  const byDay = new Map(rows.map((r) => [r.day, Number(r.sales)]));
  return {
    unit: 'day',
    points: listDateKeys(range.from, range.to).map((k) => ({ label: k.slice(8) + '/' + k.slice(5, 7), key: k, value: round2(byDay.get(k) || 0) })),
  };
}

// ------------------------------------------------------------- petty cash core
function pettyBalance(untilLocalOrNull) {
  const params = {};
  let where = 'voided_at IS NULL';
  if (untilLocalOrNull) {
    where += ` AND created_at <= datetime(@until, 'utc')`;
    params.until = untilLocalOrNull;
  }
  const r = getDb()
    .prepare(
      `SELECT COALESCE(SUM(CASE kind WHEN 'opening' THEN amount WHEN 'topup' THEN amount
                                      WHEN 'spend' THEN -amount WHEN 'return' THEN -amount ELSE 0 END), 0) AS bal
         FROM petty_entries WHERE ${where}`
    )
    .get(params);
  return round2(r.bal);
}

function pettySummary(range) {
  const rows = getDb()
    .prepare(
      `SELECT kind, COALESCE(SUM(amount), 0) AS total, COUNT(*) AS n
         FROM petty_entries
        WHERE voided_at IS NULL AND created_at >= datetime(@startLocal, 'utc') AND created_at <= datetime(@endLocal, 'utc')
        GROUP BY kind`
    )
    .all({ startLocal: range.startLocal, endLocal: range.endLocal });
  const m = Object.fromEntries(rows.map((r) => [r.kind, round2(r.total)]));
  const spendRows = getDb()
    .prepare(
      `SELECT category, COALESCE(SUM(amount), 0) AS total FROM petty_entries
        WHERE voided_at IS NULL AND kind IN ('spend','till_spend')
          AND created_at >= datetime(@startLocal, 'utc') AND created_at <= datetime(@endLocal, 'utc')
        GROUP BY category ORDER BY total DESC LIMIT 3`
    )
    .all({ startLocal: range.startLocal, endLocal: range.endLocal });
  return {
    topups: m.topup || 0,
    spent: round2((m.spend || 0) + (m.till_spend || 0)),
    spentFromPetty: m.spend || 0,
    spentFromBox: m.till_spend || 0,
    returned: m.return || 0,
    topCategories: spendRows.map((r) => r.category),
    balance: pettyBalance(range.endLocal),
    balanceNow: pettyBalance(null),
  };
}

function addPetty({ kind, amount, category, note, paidTo, date, time, fromImport = false } = {}) {
  if (!['topup', 'spend', 'return', 'till_spend'].includes(kind)) throw new Error('Unknown petty cash type.');
  const amt = round2(amount);
  if (!(amt > 0)) throw new Error('Amount must be greater than zero.');
  if (amt > 10000000) throw new Error('Amount looks too large. Please re-check.');
  if (String(note || '').length > 120) throw new Error('Note is too long (120 letters at most).');
  if (String(paidTo || '').length > 60) throw new Error('"Paid to" is too long (60 letters at most).');
  const cat = String(category || '').trim().slice(0, 40) || (kind === 'topup' ? 'From Cash Box' : kind === 'return' ? 'Back to Cash Box' : 'Other');
  const startMin = getDayStartMinutes();
  const todayKey = businessKeyOf(new Date(), startMin);
  if (date) assertNotFuture(date, startMin, 'Cannot add petty cash');
  let stamp = stampInBusinessDay(date, time, startMin);
  // A live entry for a PAST day without a time is recorded at the END of that day,
  // so the balance check sees everything that happened during that day.
  if (date && !time && date !== todayKey && !fromImport) {
    stamp = new Date(dayStart(addDays(date, 1), startMin).getTime() - 60 * 1000);
  }
  if (stamp.getTime() > Date.now() + 60 * 1000) throw new Error('Time is in the future. Please choose a time that has already passed.');
  const bizDate = businessKeyOf(stamp, startMin);

  // Guard rail: spending more than what is in petty cash is almost always a typo.
  // Checked at the entry's own time AND now, so a back-dated entry can never leave petty cash negative later.
  // (Skipped for Excel imports of old records - those are history, not live cash.)
  if ((kind === 'spend' || kind === 'return') && !fromImport) {
    const bal = Math.min(pettyBalance(localStamp(stamp)), pettyBalance(null));
    if (amt > bal + 0.001) {
      throw new Error(`Petty cash only has Rs ${Math.max(0, bal).toLocaleString('en-PK')}${date && date !== todayKey ? ' for that day' : ''}. Top it up first, or choose "Cash Box".`);
    }
  }

  // Guard rail: cash cannot leave an empty box. (Excel imports of old records are history - skipped.)
  if ((kind === 'topup' || kind === 'till_spend') && !fromImport) {
    const day = computeDay(bizDate, startMin);
    if (!day.openingSet && day.suggestedOpening == null) {
      throw new Error('Please confirm the opening cash first (Cash Box > Opening cash), then try again.');
    }
    if (amt > day.expected + 0.5) {
      throw new Error(`The cash box should only have Rs ${Math.max(0, day.expected).toLocaleString('en-PK')} right now. Check the opening cash or the amount.`);
    }
  }

  const db = getDb();
  if (fromImport) {
    const dup = db
      .prepare(
        `SELECT id FROM petty_entries WHERE voided_at IS NULL AND kind = @kind AND amount = @amt
            AND business_date = @bizDate AND COALESCE(note,'') = @note AND COALESCE(category,'') = @cat LIMIT 1`
      )
      .get({ kind, amt, bizDate, note: String(note || '').trim(), cat });
    if (dup) throw new Error('Already imported (same date, amount and note).');
  }

  const info = db
    .prepare(
      `INSERT INTO petty_entries (kind, amount, category, note, paid_to, business_date, created_at)
       VALUES (@kind, @amt, @cat, @note, @paidTo, @bizDate, datetime(@stamp, 'utc'))`
    )
    .run({
      kind,
      amt,
      cat,
      note: String(note || '').trim() || null,
      paidTo: String(paidTo || '').trim() || null,
      bizDate,
      stamp: localStamp(stamp),
    });
  logAudit({
    action: 'PETTY_CASH_ADDED',
    entityType: 'petty_entry',
    entityId: info.lastInsertRowid,
    summary: `Petty cash ${kind}: Rs ${amt} (${cat})`,
    details: { kind, amount: amt, category: cat },
  });
  return db.prepare('SELECT * FROM petty_entries WHERE id = ?').get(info.lastInsertRowid);
}

function voidPetty({ id, reason }) {
  const why = String(reason || '').trim().slice(0, 160);
  if (!why) throw new Error('Please write why this entry is being cancelled.');
  if (!Number.isInteger(Number(id))) throw new Error('Entry not found.');
  const db = getDb();
  const row = db.prepare('SELECT * FROM petty_entries WHERE id = ?').get(id);
  if (!row) throw new Error('Entry not found.');
  if (row.voided_at) throw new Error('Entry is already cancelled.');
  if (row.kind === 'opening') throw new Error('The carried-over opening balance cannot be cancelled.');

  // Cancelling a top-up/return must not leave petty cash negative.
  if (row.kind === 'topup') {
    const bal = pettyBalance(null);
    if (bal - row.amount < -0.001) {
      throw new Error('Cannot cancel this top-up: money from it was already spent. Cancel the spends first.');
    }
  }
  db.prepare(`UPDATE petty_entries SET voided_at = datetime('now'), void_reason = ? WHERE id = ?`).run(why, id);
  logAudit({
    action: 'PETTY_CASH_VOIDED',
    entityType: 'petty_entry',
    entityId: id,
    summary: `Cancelled petty cash ${row.kind} Rs ${row.amount}: ${why}`,
    details: { reason: why },
  });
  const closed = getCashDayRow(businessKeyOf(new Date(`${String(row.created_at).replace(' ', 'T')}Z`)));
  return { ok: true, affectsCountedDay: !!(closed && closed.counted_cash != null) };
}

function listPetty({ from, to, kind = 'all', category = '', search = '', includeVoided = true, page = 1, pageSize = 30 } = {}) {
  const range = rangeOf(from, to);
  const where = [`created_at >= datetime(@startLocal, 'utc')`, `created_at <= datetime(@endLocal, 'utc')`, `kind <> 'opening'`];
  const params = { startLocal: range.startLocal, endLocal: range.endLocal };
  if (kind && kind !== 'all') {
    where.push('kind = @kind');
    params.kind = kind;
  }
  if (category) {
    where.push('category = @category');
    params.category = category;
  }
  if (search) {
    where.push(`(COALESCE(note,'') LIKE @q OR COALESCE(paid_to,'') LIKE @q OR COALESCE(category,'') LIKE @q)`);
    params.q = `%${search}%`;
  }
  if (!includeVoided) where.push('voided_at IS NULL');

  const db = getDb();
  const total = db.prepare(`SELECT COUNT(*) AS n FROM petty_entries WHERE ${where.join(' AND ')}`).get(params).n;
  const rows = db
    .prepare(
      `SELECT id, kind, amount, category, note, paid_to, business_date,
              datetime(created_at, 'localtime') AS at, voided_at, void_reason
         FROM petty_entries WHERE ${where.join(' AND ')}
        ORDER BY created_at DESC, id DESC LIMIT @limit OFFSET @offset`
    )
    .all({ ...params, limit: pageSize, offset: (Math.max(1, page) - 1) * pageSize });
  const cats = db
    .prepare(`SELECT DISTINCT category FROM petty_entries WHERE kind <> 'opening' AND category IS NOT NULL ORDER BY category`)
    .all()
    .map((r) => r.category);
  return { rows, total, page, pageSize, categories: cats, summary: pettySummary(range) };
}

/** Pins an optional "HH:MM" onto a business date, honouring the day-start rule. */
function stampInBusinessDay(dateKeyStr, timeStr, startMin) {
  const now = new Date();
  if (!dateKeyStr) return now;
  const base = parseKey(dateKeyStr);
  const todayKey = businessKeyOf(now, startMin);
  if (!timeStr) {
    // Same business day as "now": use the real time. Past day: use day start + 1 minute.
    if (dateKeyStr === todayKey) return now;
    return new Date(dayStart(dateKeyStr, startMin).getTime() + 60 * 1000);
  }
  const [hh, mm] = String(timeStr).split(':').map(Number);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) throw new Error('Invalid time.');
  // Times before the day start belong to the NEXT calendar date of the business day.
  const mins = hh * 60 + mm;
  const extra = mins < startMin ? 1 : 0;
  return new Date(base.y, base.m, base.d + extra, hh, mm, 0, 0);
}

// ----------------------------------------------------------------- cash days
function getCashDayRow(key) {
  return getDb().prepare('SELECT * FROM cash_days WHERE business_date = ?').get(key) || null;
}

/**
 * What should the box hold when business day `key` starts?
 *  - normally: the cash counted at the end of the last counted day, rolled forward;
 *  - if one or more days in between were NOT counted (the owner forgot), the
 *    movements of those days are added so the number is a good estimate, and
 *    `estimated` is true so the screen can say so.
 * Returns null when nothing was ever counted (first day of use).
 */
function carryForward(key, startMin) {
  let last = null;
  for (let i = 1; i <= 45 && !last; i++) {
    const k = addDays(key, -i);
    const row = getCashDayRow(k);
    if (row && row.counted_cash != null) last = { key: k, cash: Number(row.counted_cash) };
  }
  if (!last) return null;
  let cash = last.cash;
  let estimated = false;
  for (let k = addDays(last.key, 1); k < key; k = addDays(k, 1)) {
    const row = getCashDayRow(k);
    if (row) cash = Number(row.opening_cash); // the owner typed a real opening: trust it
    const mv = dayMovements(k, startMin);
    cash += mv.cashSales - mv.toPetty + mv.fromPetty - mv.directSpend;
    if (mv.activity) estimated = true;
  }
  return { amount: round2(cash), estimated, from: last.key };
}

/** Everything that moves the cash box for ONE business day. */
function dayMovements(key, startMin) {
  const r = rawRange(key, key, startMin);
  const db = getDb();
  const sales = db
    .prepare(
      `SELECT COUNT(*) AS orders,
              COALESCE(SUM(o.total), 0) AS total,
              COALESCE(SUM(CASE WHEN ${IS_CASH_ORDER} THEN ${CASH_NET} ELSE 0 END), 0) AS cash
         FROM orders o WHERE ${ORDER_RANGE}`
    )
    .get({ startLocal: r.startLocal, endLocal: r.endLocal });
  const petty = db
    .prepare(
      `SELECT kind, COALESCE(SUM(amount), 0) AS total FROM petty_entries
        WHERE voided_at IS NULL AND created_at >= datetime(@startLocal, 'utc') AND created_at <= datetime(@endLocal, 'utc')
        GROUP BY kind`
    )
    .all({ startLocal: r.startLocal, endLocal: r.endLocal });
  const p = Object.fromEntries(petty.map((x) => [x.kind, Number(x.total)]));
  const pettyCount = petty.filter((x) => x.kind !== 'opening').length;
  return {
    activity: Number(sales.orders) > 0 || pettyCount > 0,
    orders: Number(sales.orders),
    totalSales: round2(sales.total),
    cashSales: round2(sales.cash),
    toPetty: round2(p.topup || 0),
    fromPetty: round2(p.return || 0),
    directSpend: round2(p.till_spend || 0),
  };
}

function computeDay(key, startMin) {
  const row = getCashDayRow(key);
  const mv = dayMovements(key, startMin);
  const ref = carryForward(key, startMin); // what the box should hold when this day starts
  const carry = row ? null : ref;
  const suggestedOpening = carry ? carry.amount : null;
  const openingSet = !!row;
  const opening = row ? Number(row.opening_cash) : suggestedOpening ?? 0;
  const expected = round2(opening + mv.cashSales - mv.toPetty + mv.fromPetty - mv.directSpend);
  const counted = row && row.counted_cash != null ? Number(row.counted_cash) : null;
  return {
    date: key,
    openingSet,
    suggestedOpening,
    suggestedEstimated: !!carry?.estimated,
    suggestedFrom: carry?.from || null,
    // Opening typed by the owner vs. what the last counted cash says it should be.
    expectedOpening: ref ? ref.amount : null,
    openingGap: row && ref ? round2(Number(row.opening_cash) - ref.amount) : null,
    openingGapEstimated: !!ref?.estimated,
    opening: round2(opening),
    ...mv,
    expected,
    counted,
    difference: counted == null ? null : round2(counted - expected),
    // Something changed (new order, cancelled order, expense) after the cash was counted.
    changedAfterCount:
      counted != null && row?.expected_at_close != null && Math.abs(expected - Number(row.expected_at_close)) >= 0.5,
    reason: row?.diff_reason || null,
    note: row?.diff_note || null,
    closedAt: row?.closed_at || null,
  };
}

function assertNotFuture(key, startMin, what) {
  parseKey(key);
  if (key > businessKeyOf(new Date(), startMin)) throw new Error(`${what} - that business day has not started yet.`);
}

function setOpening({ date, amount, confirmGap = false } = {}) {
  const amt = round2(amount);
  if (!Number.isFinite(amt)) throw new Error('Please enter the opening cash.');
  if (amt < 0) throw new Error('Opening cash cannot be negative.');
  if (amt > 100000000) throw new Error('Amount looks too large. Please re-check.');
  const startMin = getDayStartMinutes();
  const key = date || businessKeyOf(new Date(), startMin);
  assertNotFuture(key, startMin, 'Cannot set opening cash');

  const existing = getCashDayRow(key);
  if (existing && existing.counted_cash != null) {
    throw new Error('This day is already counted. Re-open it first, then change the opening cash.');
  }
  // Opening must continue from the last counted cash. A different number is a "previous difference"
  // - allowed only when the owner confirms it on purpose.
  const ref = carryForward(key, startMin);
  const gap = ref ? round2(amt - ref.amount) : 0;
  if (ref && Math.abs(gap) >= 0.5 && !confirmGap) {
    throw new Error(
      `Opening Rs ${amt.toLocaleString('en-PK')} is Rs ${Math.abs(gap).toLocaleString('en-PK')} ${gap > 0 ? 'more' : 'less'} than expected ` +
      `(Rs ${ref.amount.toLocaleString('en-PK')}, ${ref.estimated ? 'estimated from the days after the last count' : 'last counted cash'}). Check it, or confirm to save anyway.`
    );
  }
  getDb()
    .prepare(
      `INSERT INTO cash_days (business_date, opening_cash, opened_at, updated_at)
       VALUES (@key, @amt, datetime('now'), datetime('now'))
       ON CONFLICT(business_date) DO UPDATE SET opening_cash = @amt, updated_at = datetime('now')`
    )
    .run({ key, amt });
  logAudit({
    action: 'CASH_OPENING_SET',
    entityType: 'cash_day',
    entityId: null,
    summary: `Opening cash for ${key}: Rs ${amt}${Math.abs(gap) >= 0.5 ? ` (differs from expected Rs ${ref.amount} by Rs ${gap})` : ''}`,
    details: { date: key, amount: amt, expected: ref ? ref.amount : null, gap },
  });
  return computeDay(key, startMin);
}

function closeDay({ date, counted, reason, note }) {
  const amt = round2(counted);
  if (counted === '' || counted == null || !Number.isFinite(amt)) throw new Error('Please enter the counted cash.');
  if (amt < 0) throw new Error('Counted cash cannot be negative.');
  if (amt > 100000000) throw new Error('Amount looks too large. Please re-check.');
  const startMin = getDayStartMinutes();
  const key = date || businessKeyOf(new Date(), startMin);
  assertNotFuture(key, startMin, 'Cannot count cash');
  const day = computeDay(key, startMin);
  if (!day.openingSet && day.suggestedOpening == null) {
    throw new Error('Please set the opening cash for this day first (Cash Box > Opening), then count.');
  }
  const diff = round2(amt - day.expected);
  if (Math.abs(diff) >= 0.5 && !String(reason || '').trim()) {
    throw new Error('Cash does not match. Please choose a reason for the difference.');
  }
  getDb()
    .prepare(
      `INSERT INTO cash_days (business_date, opening_cash, counted_cash, expected_at_close, diff_reason, diff_note, opened_at, closed_at, updated_at)
       VALUES (@key, @opening, @amt, @expected, @reason, @note, datetime('now'), datetime('now'), datetime('now'))
       ON CONFLICT(business_date) DO UPDATE SET counted_cash = @amt, expected_at_close = @expected, diff_reason = @reason, diff_note = @note,
         closed_at = datetime('now'), updated_at = datetime('now')`
    )
    .run({ key, opening: day.opening, amt, expected: day.expected, reason: String(reason || '').trim().slice(0, 80) || null, note: String(note || '').trim().slice(0, 160) || null });
  logAudit({
    action: 'CASH_DAY_CLOSED',
    entityType: 'cash_day',
    entityId: null,
    summary: `Day ${key} closed: counted Rs ${amt}, expected Rs ${day.expected}, difference Rs ${diff}`,
    details: { date: key, counted: amt, expected: day.expected, difference: diff, reason: reason || null },
  });
  return computeDay(key, startMin);
}

function reopenDay({ date }) {
  const startMin = getDayStartMinutes();
  const key = date || businessKeyOf(new Date(), startMin);
  parseKey(key);
  const row = getCashDayRow(key);
  if (!row || row.counted_cash == null) throw new Error('This day is not counted, so there is nothing to re-open.');
  getDb()
    .prepare(`UPDATE cash_days SET counted_cash = NULL, expected_at_close = NULL, diff_reason = NULL, diff_note = NULL, closed_at = NULL, updated_at = datetime('now') WHERE business_date = ?`)
    .run(key);
  logAudit({ action: 'CASH_DAY_REOPENED', entityType: 'cash_day', entityId: null, summary: `Day ${key} re-opened for correction`, details: { date: key } });
  return computeDay(key, startMin);
}

// --------------------------------------------------------------- missing order
/**
 * "I forgot to punch an order": creates a REAL, back-dated order inside the chosen
 * business day, so Order History, Reports and the cash box all agree afterwards.
 */
function createMissingOrder({ date, time, lines, amount, note, orderType = 'Takeaway', paymentAccountId = null } = {}) {
  const startMin = getDayStartMinutes();
  const key = date || businessKeyOf(new Date(), startMin);
  const stamp = stampInBusinessDay(key, time, startMin);
  if (stamp.getTime() > Date.now() + 60 * 1000) throw new Error('Time is in the future. Please choose a time that has already passed.');

  let useLines = Array.isArray(lines) ? lines.filter((l) => l && Number(l.quantity) > 0) : [];
  if (!useLines.length) {
    const amt = round2(amount);
    if (!(amt > 0)) throw new Error('Add at least one item, or enter the amount received.');
    if (amt > 10000000) throw new Error('Amount looks too large. Please re-check.');
    useLines = [{ itemId: null, name: String(note || '').trim() || 'Manual sale (missed entry)', quantity: 1, unitPrice: amt }];
  }
  const order = createOrder({
    orderType,
    lines: useLines.map((l) => ({
      itemId: l.itemId ?? null,
      name: l.name,
      nameUrdu: l.nameUrdu || null,
      quantity: Number(l.quantity),
      unitPrice: Number(l.unitPrice),
    })),
    taxRate: 0,
    paymentAccountId,
    createdAtLocal: localStamp(stamp),
    entrySource: 'MISSED_ENTRY',
  });
  return { order, day: computeDay(businessKeyOf(stamp, startMin), startMin) };
}

// ------------------------------------------------------------------ overview
function getOverview({ from, to, category = null } = {}) {
  const range = rangeOf(from, to);
  const db = getDb();
  const startMin = range.startMin;
  const params = { startLocal: range.startLocal, endLocal: range.endLocal };

  const totals = db
    .prepare(
      `SELECT COUNT(*) AS orders,
              COALESCE(SUM(o.total), 0) AS total,
              COALESCE(SUM(o.subtotal), 0) AS gross,
              COALESCE(SUM(o.discount_amount), 0) AS discounts,
              COALESCE(SUM(o.tax_amount), 0) AS tax,
              COALESCE(SUM(o.delivery_charge), 0) AS delivery,
              COALESCE(SUM(CASE WHEN ${IS_CASH_ORDER} THEN ${CASH_NET} ELSE 0 END), 0) AS cash
         FROM orders o WHERE ${ORDER_RANGE}`
    )
    .get(params);
  const qtyRow = db
    .prepare(`SELECT COALESCE(SUM(oi.quantity), 0) AS qty FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE ${ORDER_RANGE}`)
    .get(params);

  const categories = categoryStats(range);
  // No category picked -> graph shows ALL sales. (The page decides which categories to show.)
  const activeCategory = category && categories.some((c) => c.category === category) ? category : null;

  // Cash box for the whole range = first day's opening ... last day's counted cash.
  const days = listDateKeys(range.from, range.to).map((k) => computeDay(k, startMin));
  const first = days[0];
  const last = days[days.length - 1];
  const closedDays = days.filter((d) => d.counted != null);
  const sum = (arr, f) => round2(arr.reduce((s, x) => s + f(x), 0));
  // The day just before the period: its counted cash and difference ("previous difference").
  const prevDay = computeDay(addDays(range.from, -1), startMin);
  const previous = prevDay.counted != null || prevDay.activity
    ? { date: prevDay.date, counted: prevDay.counted, expected: prevDay.expected, difference: prevDay.difference, reason: prevDay.reason }
    : null;
  // For a multi-day period the days chain together (each opening = the cash counted the day before),
  // so differences found on earlier days are already inside the last day's expected cash.
  const flowSum = sum(days, (d) => d.cashSales) - sum(days, (d) => d.toPetty) + sum(days, (d) => d.fromPetty) - sum(days, (d) => d.directSpend);
  const carriedAdjust = round2(last.expected - (first.opening + flowSum));
  const cashBox = {
    previous,
    openingGap: first.openingGap,
    openingGapEstimated: first.openingGapEstimated,
    expectedOpening: first.expectedOpening,
    carriedAdjust: days.length > 1 && Math.abs(carriedAdjust) >= 0.5 ? carriedAdjust : 0,
    isSingleDay: days.length === 1,
    opening: first.opening,
    openingSet: first.openingSet,
    suggestedOpening: first.suggestedOpening,
    expected: last.expected,
    counted: last.counted,
    difference: closedDays.length ? sum(closedDays, (d) => d.difference) : null,
    unclosedDays: days.length - closedDays.length,
    cashSales: sum(days, (d) => d.cashSales),
    toPetty: sum(days, (d) => d.toPetty),
    fromPetty: sum(days, (d) => d.fromPetty),
    directSpend: sum(days, (d) => d.directSpend),
    reason: first.reason,
    note: first.note,
    suggestedEstimated: first.suggestedEstimated,
    suggestedFrom: first.suggestedFrom,
    changedAfterCount: last.changedAfterCount,
    // Earlier days with business but no counted cash - looked up over the last 31 days,
    // whatever period is on screen, so a forgotten close is never hidden.
    pendingDays: findPendingDays(startMin),
  };

  return {
    range: { from: range.from, to: range.to, startMin, startLocal: range.startLocal, endLocal: range.endLocal },
    currentBusinessDate: businessKeyOf(new Date(), startMin),
    sales: {
      orders: Number(totals.orders),
      total: round2(totals.total),
      gross: round2(totals.gross),
      discounts: round2(totals.discounts),
      tax: round2(totals.tax),
      delivery: round2(totals.delivery),
      cash: round2(totals.cash),
      other: round2(totals.total - totals.cash),
      itemsSold: Number(qtyRow.qty),
    },
    categories,
    activeCategory,
    series: salesSeries(range, activeCategory),
    cashBox,
    petty: pettySummary(range),
  };
}

function findPendingDays(startMin) {
  const today = businessKeyOf(new Date(), startMin);
  const out = [];
  for (let i = 1; i <= 31; i++) {
    const k = addDays(today, -i);
    const row = getCashDayRow(k);
    if (row && row.counted_cash != null) continue;
    const mv = dayMovements(k, startMin);
    if (mv.activity) out.push(k); // a day with no orders and no petty movement (shop closed) is never "pending"
  }
  return out.reverse();
}


// ------------------------------------------------------------------ items
/**
 * Every menu item with what it sold in the period (zero if nothing).
 * Items deleted from the menu but sold earlier are listed under "Other" by name.
 */
function itemStats({ from, to } = {}) {
  const range = rangeOf(from, to);
  const params = { startLocal: range.startLocal, endLocal: range.endLocal };
  const inRange = `o.deleted_at IS NULL AND o.status = 'COMPLETED' AND o.created_at >= datetime(@startLocal, 'utc') AND o.created_at <= datetime(@endLocal, 'utc')`;
  const db = getDb();
  const live = db
    .prepare(
      `SELECT 'i' || i.id AS key, i.name AS name, COALESCE(NULLIF(TRIM(i.category), ''), 'Other') AS category,
              COALESCE(SUM(CASE WHEN o.id IS NOT NULL THEN oi.quantity END), 0) AS qty,
              COALESCE(SUM(CASE WHEN o.id IS NOT NULL THEN oi.total_price - COALESCE(oi.discount_amount, 0) END), 0) AS sales
         FROM items i
         LEFT JOIN order_items oi ON oi.item_id = i.id
         LEFT JOIN orders o ON o.id = oi.order_id AND ${inRange}
        GROUP BY i.id`
    )
    .all(params);
  const gone = db
    .prepare(
      `SELECT 'n' || oi.item_name_snapshot AS key, oi.item_name_snapshot AS name, 'Other' AS category,
              SUM(oi.quantity) AS qty, SUM(oi.total_price - COALESCE(oi.discount_amount, 0)) AS sales
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE oi.item_id IS NULL AND ${inRange}
        GROUP BY oi.item_name_snapshot`
    )
    .all(params);
  const rows = [...live, ...gone].map((r) => ({ key: r.key, name: r.name, category: r.category, qty: Number(r.qty), sales: round2(r.sales) }));
  rows.sort((a, b) => b.sales - a.sales || b.qty - a.qty || a.name.localeCompare(b.name));
  return { range: { from: range.from, to: range.to }, items: rows };
}

// ------------------------------------------------------------- sales list
/** Orders of the period with the cash handed over, the change given back and the notes. */
function salesList({ from, to, page = 1, pageSize = 40 } = {}) {
  const range = rangeOf(from, to);
  const params = { startLocal: range.startLocal, endLocal: range.endLocal };
  const db = getDb();
  const all = db
    .prepare(
      `SELECT o.id, datetime(o.created_at, 'localtime') AS at, o.total, o.order_type, o.entry_source,
              o.cash_received, o.change_returned, o.received_notes, o.returned_notes,
              a.name AS account, a.type AS account_type,
              (SELECT COALESCE(SUM(quantity), 0) FROM order_items WHERE order_id = o.id) AS items
         FROM orders o LEFT JOIN accounts a ON a.id = o.payment_account_id
        WHERE ${ORDER_RANGE}
        ORDER BY o.created_at DESC, o.id DESC`
    )
    .all(params);

  const received = {};
  const returned = {};
  const add = (bag, json) => {
    if (!json) return;
    for (const [d, n] of Object.entries(JSON.parse(json))) bag[d] = (bag[d] || 0) + Number(n);
  };
  let totalSales = 0, cashReceived = 0, changeReturned = 0, notReturned = 0, withCash = 0;
  for (const r of all) {
    totalSales += r.total;
    add(received, r.received_notes);
    add(returned, r.returned_notes);
    if (r.cash_received != null) {
      withCash += 1;
      cashReceived += r.cash_received;
      changeReturned += r.change_returned || 0;
      notReturned += Math.max(0, r.cash_received - r.total - (r.change_returned || 0));
    }
  }
  const toList = (bag) => Object.entries(bag).map(([d, n]) => ({ denom: Number(d), count: n })).sort((a, b) => b.denom - a.denom);
  const start = (Math.max(1, page) - 1) * pageSize;
  return {
    range: { from: range.from, to: range.to },
    summary: {
      orders: all.length, totalSales: round2(totalSales), withCash,
      cashReceived: round2(cashReceived), changeReturned: round2(changeReturned), notReturned: round2(notReturned),
      notesReceived: toList(received), notesReturned: toList(returned),
    },
    rows: all.slice(start, start + pageSize).map((r) => ({
      id: r.id, at: r.at, total: round2(r.total), items: Number(r.items), account: r.account || 'Cash', accountType: r.account_type || 'cash',
      missed: r.entry_source === 'MISSED_ENTRY',
      cashReceived: r.cash_received, changeReturned: r.change_returned,
      receivedNotes: r.received_notes ? JSON.parse(r.received_notes) : null,
      returnedNotes: r.returned_notes ? JSON.parse(r.returned_notes) : null,
    })),
    total: all.length,
    page,
    pageSize,
  };
}

// --------------------------------------------------------------- accounts
/** Payment accounts (Cash in Hand, JazzCash, Bank...) with what came in through each in the period. */
function accountSummary({ from, to } = {}) {
  const range = rangeOf(from, to);
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT a.id, a.name, a.type, a.is_default,
              COALESCE(SUM(CASE WHEN o.id IS NOT NULL THEN o.total END), 0) AS received,
              COUNT(o.id) AS orders
         FROM accounts a
         LEFT JOIN orders o ON o.deleted_at IS NULL AND o.status = 'COMPLETED'
              AND (o.payment_account_id = a.id OR (o.payment_account_id IS NULL AND a.is_default = 1))
              AND o.created_at >= datetime(@startLocal, 'utc') AND o.created_at <= datetime(@endLocal, 'utc')
        WHERE a.is_active = 1 AND a.is_petty = 0
        GROUP BY a.id
        ORDER BY a.is_default DESC, a.type ASC, a.name ASC`
    )
    .all({ startLocal: range.startLocal, endLocal: range.endLocal });
  const today = businessKeyOf(new Date(), range.startMin);
  return {
    range: { from: range.from, to: range.to },
    accounts: rows.map((r) => ({ ...r, received: round2(r.received), orders: Number(r.orders) })),
    // Petty cash is an account too: balance now, top-ups and spending in the period.
    petty: pettySummary(range),
    boxCash: computeDay(today, range.startMin).expected,
    boxOpeningReady: (() => { const d = computeDay(today, range.startMin); return d.openingSet || d.suggestedOpening != null; })(),
    today,
  };
}

// -------------------------------------------------------------------- alerts
/**
 * Things the owner should know about right now. Computed fresh every time
 * (nothing is stored), so a finished task simply stops being listed.
 * level: 'important' (shows in the bar under the top bar) | 'info' (bell only)
 * title / hint: short, simple English.
 */
function getAlerts() {
  const startMin = getDayStartMinutes();
  const now = new Date();
  const today = businessKeyOf(now, startMin);
  const out = [];

  const pending = findPendingDays(startMin);
  if (pending.length) {
    const nice = pending.slice(-3).map((k) => k.slice(8) + '/' + k.slice(5, 7)).join(', ');
    out.push({
      id: `uncounted:${pending[pending.length - 1]}:${pending.length}`,
      level: 'important',
      title: pending.length === 1 ? 'A past day was not counted' : `${pending.length} past days were not counted`,
      hint: `Cash was not counted for ${nice}. Tap to fix.`,
      action: { route: 'business', intent: 'days' },
    });
  }

  const day = computeDay(today, startMin);
  if (!day.openingSet) {
    out.push({
      id: `opening:${today}`,
      level: 'important',
      title: 'Confirm today\'s opening cash',
      hint: day.suggestedOpening != null
        ? `Suggested ${Math.round(day.suggestedOpening).toLocaleString('en-PK')}${day.suggestedEstimated ? ' (estimate)' : ''}. Tap to confirm.`
        : 'Enter the cash in the box to start the day.',
      action: { route: 'business', intent: 'opening' },
    });
  }

  // Close-day reminder in the last hour of the business day.
  const end = dayStart(addDays(today, 1), startMin);
  const minsLeft = Math.round((end.getTime() - now.getTime()) / 60000);
  if (day.counted == null && minsLeft <= 60 && minsLeft >= 0 && day.activity) {
    out.push({
      id: `close-soon:${today}`,
      level: 'important',
      title: `Business day ends in ${minsLeft} min`,
      hint: 'Count the cash before the day ends.',
      action: { route: 'business', intent: 'close' },
    });
  }

  if (day.counted != null && day.changedAfterCount && Math.abs(day.difference) >= 0.5) {
    out.push({
      id: `changed:${today}:${Math.round(day.expected)}`,
      level: 'info',
      title: 'Cash changed after you counted',
      hint: 'A new order or expense came after counting. Count again.',
      action: { route: 'business', intent: 'close' },
    });
  }

  const bal = pettyBalance(null);
  const hasPetty = getDb().prepare(`SELECT 1 FROM petty_entries WHERE kind <> 'opening' LIMIT 1`).get();
  if (hasPetty && bal < 500) {
    out.push({
      id: `petty-low:${today}`,
      level: 'info',
      title: 'Petty cash is low',
      hint: `Only Rs ${Math.max(0, Math.round(bal)).toLocaleString('en-PK')} left. Top it up.`,
      action: { route: 'business', intent: 'petty-topup' },
    });
  }
  return out;
}

function listCashDays({ from, to } = {}) {
  const range = rangeOf(from, to);
  return listDateKeys(range.from, range.to)
    .reverse()
    .map((k) => computeDay(k, range.startMin));
}

// --------------------------------------------------------------------- export
function exportData({ from, to } = {}) {
  const range = rangeOf(from, to);
  const ov = getOverview({ from, to });
  const days = listCashDays({ from, to }).reverse();
  const petty = listPetty({ from, to, pageSize: 100000, includeVoided: true }).rows;
  const items = getDb()
    .prepare(
      `SELECT COALESCE(NULLIF(TRIM(i.category), ''), 'Other') AS category, oi.item_name_snapshot AS name,
              SUM(oi.quantity) AS qty, SUM(oi.total_price - COALESCE(oi.discount_amount, 0)) AS sales
         FROM order_items oi JOIN orders o ON o.id = oi.order_id LEFT JOIN items i ON i.id = oi.item_id
        WHERE ${ORDER_RANGE} GROUP BY 1, 2 ORDER BY 1, sales DESC`
    )
    .all({ startLocal: range.startLocal, endLocal: range.endLocal });
  return { overview: ov, days, petty, items, range: { from: range.from, to: range.to } };
}

module.exports = {
  PETTY_KINDS,
  getOverview,
  categoryDetail,
  listPetty,
  addPetty,
  voidPetty,
  setOpening,
  closeDay,
  reopenDay,
  listCashDays,
  getAlerts,
  itemStats,
  salesList,
  accountSummary,
  createMissingOrder,
  exportData,
  listCategories,
  // exposed for tests
  _internals: { rangeOf, businessKeyOf, stampInBusinessDay, computeDay, pettyBalance },
};
