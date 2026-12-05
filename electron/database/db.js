'use strict';

/**
 * Database connection singleton.
 *
 * IMPORTANT: This module is only ever require()'d from the Electron
 * MAIN process. The renderer never touches better-sqlite3 directly -
 * it only talks to main via the IPC channels in ipc-channels.js.
 */

const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

let db = null;

/**
 * @param {string} dbDir Directory the .sqlite file should live in.
 *   In production this is Electron's app.getPath('userData').
 *   The test harness passes a temp dir so we never touch real data.
 */
function initDatabase(dbDir) {
  if (db) return db;

  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  const dbPath = path.join(dbDir, 'pos.sqlite');
  db = new Database(dbPath);

  // --- Performance / durability pragmas ---
  // WAL = readers don't block the writer (cashier printing a receipt
  // shouldn't stall the analytics dashboard's query in another window).
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('temp_store = MEMORY');

  const schemaPath = path.join(__dirname, 'schema.sql');
  const schema = fs.readFileSync(schemaPath, 'utf8');
  db.exec(schema);

  runMigrations(db);

  return db;
}

/**
 * CREATE TABLE IF NOT EXISTS in schema.sql only helps brand-new
 * databases - it does nothing for a column added to an existing
 * table on an install that's already running. This covers that gap
 * with small, idempotent ALTER TABLE steps guarded by a column-
 * existence check, so upgrading never requires the client to delete
 * their database.
 */
function runMigrations(db) {
  const itemColumns = db.prepare('PRAGMA table_info(items)').all().map((c) => c.name);
  if (!itemColumns.includes('image_path')) {
    db.exec('ALTER TABLE items ADD COLUMN image_path TEXT');
  }
  if (!itemColumns.includes('description')) {
    db.exec('ALTER TABLE items ADD COLUMN description TEXT');
  }
  if (!itemColumns.includes('sort_order')) {
    db.exec('ALTER TABLE items ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0');
    // Existing installs: seed sort_order from id so current (category, name)
    // ordering is preserved on upgrade instead of every item collapsing to 0.
    db.exec('UPDATE items SET sort_order = id WHERE sort_order = 0');
  }
  if (!itemColumns.includes('name_urdu')) {
    db.exec('ALTER TABLE items ADD COLUMN name_urdu TEXT');
  }

  // Receipts must keep printing the Urdu name an item had at the time
  // of sale even if that item is later renamed/deleted - same reasoning
  // as item_name_snapshot above.
  const orderItemColumns = db.prepare('PRAGMA table_info(order_items)').all().map((c) => c.name);
  if (!orderItemColumns.includes('item_name_urdu_snapshot')) {
    db.exec('ALTER TABLE order_items ADD COLUMN item_name_urdu_snapshot TEXT');
  }

  const customerColumns = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name);
  if (!customerColumns.includes('phone_normalized')) {
    db.exec('ALTER TABLE customers ADD COLUMN phone_normalized TEXT');
    // Backfill every existing row so numbers entered before this
    // column existed (in whatever format they were typed in) still
    // match correctly going forward - see electron/utils/phone.js.
    const { normalizePhone } = require('../utils/phone');
    const rows = db.prepare('SELECT id, phone FROM customers').all();
    const update = db.prepare('UPDATE customers SET phone_normalized = ? WHERE id = ?');
    const backfill = db.transaction(() => {
      for (const row of rows) {
        update.run(normalizePhone(row.phone), row.id);
      }
    });
    backfill();
    // Not a UNIQUE index: pre-existing installs may already have two
    // (or more) customer rows that normalize to the same number - see
    // findDuplicateGroups() in the customers repository, which the
    // Customer Database screen uses to flag them for manual review
    // instead of silently failing to add this index.
    db.exec('CREATE INDEX IF NOT EXISTS idx_customers_phone_normalized ON customers (phone_normalized)');
  }

  // Danger Zone used to be a real SQL DELETE. It's now a soft delete
  // (deleted_at gets stamped instead of the row being removed) so that
  // wiping Order History / Reports & Analytics can never take a
  // customer's record or purchase history down with it. Existing
  // installs need the column added; every existing row defaults to
  // NULL (= not deleted), which is exactly correct.
  const orderColumns = db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
  if (!orderColumns.includes('deleted_at')) {
    db.exec('ALTER TABLE orders ADD COLUMN deleted_at TEXT');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_orders_deleted_at ON orders (deleted_at)');

  // Flat delivery fee (Settings > Restaurant & Receipt) added to
  // orders.total for order_type = 'Delivery'. Existing installs need
  // the column added; every existing row defaults to 0, which is
  // exactly correct (no receipt gets a delivery charge retroactively
  // added to it).
  if (!orderColumns.includes('delivery_charge')) {
    db.exec('ALTER TABLE orders ADD COLUMN delivery_charge REAL NOT NULL DEFAULT 0');
  }

  // Belt-and-suspenders: guarantee this index exists regardless of
  // whether we got here via a fresh install (column came from
  // schema.sql's CREATE TABLE) or an upgrade (column just got added
  // above). Safe to run unconditionally every startup - IF NOT EXISTS
  // makes it a no-op once created, and by this point in the function
  // the column is guaranteed to exist either way.
  db.exec('CREATE INDEX IF NOT EXISTS idx_customers_phone_normalized ON customers (phone_normalized)');

  // Live discount system: order-level and item-level discount fields.
  // Existing installs get the columns added with safe defaults (0 / NULL)
  // so every old row reads as "no discount applied".
  if (!orderColumns.includes('discount_type')) {
    db.exec("ALTER TABLE orders ADD COLUMN discount_type TEXT");          // 'flat' | 'percent' | NULL
    db.exec("ALTER TABLE orders ADD COLUMN discount_value REAL NOT NULL DEFAULT 0");
    db.exec("ALTER TABLE orders ADD COLUMN discount_amount REAL NOT NULL DEFAULT 0");
  }
  if (!orderItemColumns.includes('discount_type')) {
    db.exec("ALTER TABLE order_items ADD COLUMN discount_type TEXT");     // 'flat' | 'percent' | NULL
    db.exec("ALTER TABLE order_items ADD COLUMN discount_value REAL NOT NULL DEFAULT 0");
    db.exec("ALTER TABLE order_items ADD COLUMN discount_amount REAL NOT NULL DEFAULT 0");
  }

  // Link orders to the payment account (defaults to Cash in Hand).
  if (!orderColumns.includes('payment_account_id')) {
    db.exec("ALTER TABLE orders ADD COLUMN payment_account_id INTEGER REFERENCES accounts (id)");
  }

  // Separate Petty Cash from Cash in Hand on upgraded databases.
  const accountColumns = db.prepare('PRAGMA table_info(accounts)').all().map((c) => c.name);
  if (!accountColumns.includes('is_petty')) {
    db.exec('ALTER TABLE accounts ADD COLUMN is_petty INTEGER NOT NULL DEFAULT 0');
  }

  // Track paid vs credit on expenses on upgraded databases.
  const expenseColumns = db.prepare('PRAGMA table_info(expenses)').all().map((c) => c.name);
  if (!expenseColumns.includes('payment_mode')) {
    db.exec("ALTER TABLE expenses ADD COLUMN payment_mode TEXT NOT NULL DEFAULT 'paid'");
    db.exec("ALTER TABLE expenses ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'PAID'");
    db.exec('ALTER TABLE expenses ADD COLUMN paid_amount REAL NOT NULL DEFAULT 0');
    db.exec('UPDATE expenses SET paid_amount = amount WHERE payment_status = \'PAID\'');
  }
  if (!expenseColumns.includes('notes')) {
    db.exec('ALTER TABLE expenses ADD COLUMN notes TEXT');
  }

  // Supplier advances & enhanced purchase invoice tracking on upgraded databases.
  const supplierColumns = db.prepare('PRAGMA table_info(suppliers)').all().map((c) => c.name);
  if (!supplierColumns.includes('advance_balance')) {
    db.exec('ALTER TABLE suppliers ADD COLUMN advance_balance REAL NOT NULL DEFAULT 0');
  }
  if (!supplierColumns.includes('is_active')) {
    db.exec('ALTER TABLE suppliers ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1');
  }

  const purchaseColumns = db.prepare('PRAGMA table_info(inventory_purchases)').all().map((c) => c.name);
  if (!purchaseColumns.includes('purchase_date')) {
    db.exec('ALTER TABLE inventory_purchases ADD COLUMN purchase_date TEXT');
    db.exec('ALTER TABLE inventory_purchases ADD COLUMN invoice_no TEXT');
    db.exec('ALTER TABLE inventory_purchases ADD COLUMN paid_amount REAL NOT NULL DEFAULT 0');
    db.exec("ALTER TABLE inventory_purchases ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'PAID'");
    db.exec('ALTER TABLE inventory_purchases ADD COLUMN fund_id INTEGER');
    db.exec("UPDATE inventory_purchases SET paid_amount = CASE WHEN payment_mode = 'paid' THEN total_cost ELSE 0 END, payment_status = CASE WHEN payment_mode = 'paid' THEN 'PAID' ELSE 'UNPAID' END");
  }

  const fundCols = db.prepare('PRAGMA table_info(reinvestment_funds)').all().map((c) => c.name);
  if (fundCols.length > 0 && !fundCols.includes('released_total')) {
    db.exec('ALTER TABLE reinvestment_funds ADD COLUMN released_total REAL NOT NULL DEFAULT 0');
  }
  if (fundCols.length > 0 && !fundCols.includes('source_account_id')) {
    db.exec('ALTER TABLE reinvestment_funds ADD COLUMN source_account_id INTEGER REFERENCES accounts (id)');
  }

  const staffCols = db.prepare('PRAGMA table_info(staff_members)').all().map((c) => c.name);
  if (staffCols.length > 0 && !staffCols.includes('salary_due_day')) {
    db.exec('ALTER TABLE staff_members ADD COLUMN salary_due_day INTEGER NOT NULL DEFAULT 1');
  }
  if (staffCols.length > 0 && !staffCols.includes('pay_cycle')) {
    db.exec("ALTER TABLE staff_members ADD COLUMN pay_cycle TEXT NOT NULL DEFAULT 'monthly'");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_deductions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER NOT NULL REFERENCES staff_members (id),
      amount REAL NOT NULL CHECK (amount > 0),
      reason TEXT,
      pay_month TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  const fundTxnCols = db.prepare('PRAGMA table_info(reinvestment_fund_txns)').all().map((c) => c.name);
  if (fundTxnCols.length > 0 && !fundTxnCols.includes('idempotency_key')) {
    db.exec('ALTER TABLE reinvestment_fund_txns ADD COLUMN idempotency_key TEXT');
  }
  if (fundTxnCols.length > 0 && !fundTxnCols.includes('account_id')) {
    db.exec('ALTER TABLE reinvestment_fund_txns ADD COLUMN account_id INTEGER REFERENCES accounts (id)');
  }
  const expCols = db.prepare('PRAGMA table_info(expenses)').all().map((c) => c.name);
  if (expCols.length > 0 && !expCols.includes('idempotency_key')) {
    db.exec('ALTER TABLE expenses ADD COLUMN idempotency_key TEXT');
  }

  // Seed default Cash in Hand account on fresh or upgraded databases.
  const acctCount = db.prepare('SELECT COUNT(*) AS cnt FROM accounts').get().cnt;
  if (acctCount === 0) {
    db.prepare(
      "INSERT INTO accounts (name, type, opening_balance, current_balance, is_default) VALUES ('Cash in Hand', 'cash', 0, 0, 1)"
    ).run();
  }

  // WhatsApp campaign "history" moved out of the database entirely -
  // it now lives only in memory + a JSON snapshot (see
  // electron/whatsapp/campaignStore.js). Drop the old tables on any
  // install that still has them so nothing is silently left behind.
  db.exec('DROP TABLE IF EXISTS whatsapp_campaign_recipients');
  db.exec('DROP TABLE IF EXISTS whatsapp_campaigns');

  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_business_goals (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      title          TEXT NOT NULL,
      metric         TEXT NOT NULL CHECK (metric IN ('sales', 'profit', 'orders', 'customers', 'aov')),
      target_value   REAL NOT NULL CHECK (target_value > 0),
      baseline_value REAL NOT NULL DEFAULT 0,
      deadline       TEXT,
      created_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS ai_usage_logs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      provider    TEXT NOT NULL,
      model       TEXT NOT NULL,
      tokens_used INTEGER NOT NULL DEFAULT 0,
      status      TEXT NOT NULL DEFAULT 'ok',
      error_msg   TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS staff_members (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      name           TEXT NOT NULL,
      role           TEXT,
      phone          TEXT,
      monthly_salary REAL NOT NULL DEFAULT 0 CHECK (monthly_salary >= 0),
      is_active      INTEGER NOT NULL DEFAULT 1,
      created_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS staff_salary_payments (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id    INTEGER NOT NULL REFERENCES staff_members (id),
      expense_id  INTEGER REFERENCES expenses (id),
      pay_type    TEXT NOT NULL DEFAULT 'salary' CHECK (pay_type IN ('advance', 'salary')),
      amount      REAL NOT NULL CHECK (amount > 0),
      pay_month   TEXT NOT NULL,
      account_id  INTEGER NOT NULL REFERENCES accounts (id),
      notes       TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // --- Cash & Sales page (replaces Admin Hub) ---------------------------------
  // "Missed entry" orders created from the Cash & Sales page are tagged so they
  // can always be told apart from orders punched at the counter.
  const orderCols = db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
  if (!orderCols.includes('entry_source')) {
    db.exec('ALTER TABLE orders ADD COLUMN entry_source TEXT');
  }

  // Cash handed over by the customer and the change given back (Complete Order popup).
  for (const col of ['cash_received REAL', 'change_returned REAL', 'received_notes TEXT', 'returned_notes TEXT']) {
    if (!orderCols.includes(col.split(' ')[0])) db.exec(`ALTER TABLE orders ADD COLUMN ${col}`);
  }

  const cashDayCols = db.prepare('PRAGMA table_info(cash_days)').all().map((c) => c.name);
  if (!cashDayCols.includes('expected_at_close')) {
    db.exec('ALTER TABLE cash_days ADD COLUMN expected_at_close REAL');
  }

  // One-time carry-over: if the old Accounts module held petty cash, keep that
  // balance as the opening balance of the new petty cash ledger. The old
  // tables are NEVER dropped, so no customer data is lost on upgrade.
  const hasPetty = db.prepare('SELECT COUNT(*) AS n FROM petty_entries').get().n;
  if (!hasPetty) {
    const legacy = db
      .prepare(`SELECT COALESCE(SUM(current_balance), 0) AS bal FROM accounts WHERE is_petty = 1 AND is_active = 1`)
      .get();
    if (legacy && Number(legacy.bal) > 0) {
      db.prepare(
        `INSERT INTO petty_entries (kind, amount, category, note, business_date)
         VALUES ('opening', ?, 'Opening Balance', 'Carried over from previous system', date('now', 'localtime'))`
      ).run(Number(legacy.bal));
    }
  }
}

function getDb() {
  if (!db) {
    throw new Error('Database not initialized. Call initDatabase(dbDir) first.');
  }
  return db;
}

function closeDatabase() {
  if (db) {
    db.close();
    db = null;
  }
}

module.exports = { initDatabase, getDb, closeDatabase };
