-- =============================================================
-- Restaurant POS - SQLite Schema
-- Design notes:
--  - "Day" != midnight. A shift is the real unit of business time.
--    Every order is tied to shift_id, not to a calendar day.
--  - Order History defaults to a 24-hour rolling window for speed.
--    idx_orders_created_at makes that WHERE clause index-only.
--  - order_items snapshots item_name_snapshot + unit_price so that
--    editing/deleting a menu item later never corrupts old receipts.
--  - customers/customer_addresses are normalized (1-to-many) instead
--    of a single address column, since the brief explicitly calls
--    out "multiple delivery addresses" per customer.
-- =============================================================

PRAGMA foreign_keys = ON;

-- ---------- SHIFTS (Day Start / Day End) ----------
CREATE TABLE IF NOT EXISTS shifts (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    opened_by       TEXT,
    open_time       TEXT NOT NULL DEFAULT (datetime('now')),
    close_time      TEXT,
    opening_float   REAL NOT NULL DEFAULT 0,
    closing_cash    REAL,
    expected_cash   REAL,
    variance        REAL,
    status          TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED'))
);

-- Only one shift should ever be OPEN at a time. This partial unique
-- index enforces that at the database level, not just in app code.
CREATE UNIQUE INDEX IF NOT EXISTS idx_shifts_single_open
    ON shifts (status)
    WHERE status = 'OPEN';

-- ---------- ITEMS (Menu Setup) ----------
CREATE TABLE IF NOT EXISTS items (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    sku             TEXT NOT NULL UNIQUE,
    name            TEXT NOT NULL,
    name_urdu       TEXT,
    category        TEXT NOT NULL,
    price           REAL NOT NULL CHECK (price >= 0),
    is_available    INTEGER NOT NULL DEFAULT 1 CHECK (is_available IN (0, 1)),
    image_path      TEXT,
    description     TEXT,
    sort_order      INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_items_category   ON items (category);
CREATE INDEX IF NOT EXISTS idx_items_available  ON items (is_available);

-- Optional per-item price options (e.g. Small/Medium/Large). An item
-- with zero rows here is a plain single-price item (items.price is
-- used directly) - this table only ever ADDS choices, it never
-- replaces items.price, so every existing item keeps working exactly
-- as before with no migration needed.
CREATE TABLE IF NOT EXISTS item_price_variants (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id     INTEGER NOT NULL REFERENCES items (id) ON DELETE CASCADE,
    label       TEXT NOT NULL,
    price       REAL NOT NULL CHECK (price >= 0),
    sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_item_price_variants_item ON item_price_variants (item_id);

-- ---------- CUSTOMERS (secured directory) ----------
CREATE TABLE IF NOT EXISTS customers (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    name              TEXT NOT NULL,
    phone             TEXT NOT NULL UNIQUE,
    phone_normalized  TEXT,
    created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers (phone);
CREATE INDEX IF NOT EXISTS idx_customers_name  ON customers (name);
-- idx_customers_phone_normalized is created in db.js (after migrations
-- run), not here - on an existing/old database the phone_normalized
-- column doesn't exist yet at the point schema.sql executes, so an
-- unconditional CREATE INDEX here would crash startup on upgrade.

CREATE TABLE IF NOT EXISTS customer_addresses (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id   INTEGER NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
    label         TEXT,              -- e.g. "Home", "Office"
    address       TEXT NOT NULL,
    is_default    INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_customer_addresses_customer ON customer_addresses (customer_id);

-- ---------- ORDERS ----------
CREATE TABLE IF NOT EXISTS orders (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    shift_id            INTEGER NOT NULL REFERENCES shifts (id),
    customer_id         INTEGER REFERENCES customers (id),
    customer_name       TEXT,
    customer_phone      TEXT,
    customer_address    TEXT,
    order_type          TEXT NOT NULL CHECK (order_type IN ('Dine-In', 'Takeaway', 'Delivery')),
    subtotal            REAL NOT NULL DEFAULT 0,
    tax_rate            REAL NOT NULL DEFAULT 0,
    tax_amount          REAL NOT NULL DEFAULT 0,
    delivery_charge     REAL NOT NULL DEFAULT 0,
    total               REAL NOT NULL DEFAULT 0,
    created_at          TEXT NOT NULL DEFAULT (datetime('now')),
    status              TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED', 'VOID', 'REFUNDED')),
    deleted_at          TEXT
);

-- This is the single most important index in the whole schema:
-- Order History's default view filters created_at >= now-24h and
-- sorts DESC. Without this, that becomes a full table scan once
-- the orders table grows into the hundreds of thousands of rows.
CREATE INDEX IF NOT EXISTS idx_orders_created_at   ON orders (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_shift        ON orders (shift_id);
CREATE INDEX IF NOT EXISTS idx_orders_status_time  ON orders (status, created_at DESC);
-- Settings > Danger Zone soft-deletes orders (deleted_at set) instead
-- of removing rows, so the customer's underlying record/history never
-- gets destroyed - see deleteOrdersInRange() in orders.js. Every read
-- path (Order History, Reports & Analytics, a customer's own order
-- list) filters WHERE deleted_at IS NULL, so this index keeps that
-- filter cheap.
-- idx_orders_deleted_at is created in db.js (after migrations run),
-- not here - on an existing/old database the deleted_at column
-- doesn't exist yet at the point schema.sql executes, so an
-- unconditional CREATE INDEX here would crash startup on upgrade
-- (same reasoning as idx_customers_phone_normalized above).

-- ---------- ORDER ITEMS ----------
CREATE TABLE IF NOT EXISTS order_items (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id            INTEGER NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    item_id             INTEGER REFERENCES items (id),
    item_name_snapshot  TEXT NOT NULL,
    item_name_urdu_snapshot TEXT,
    quantity            INTEGER NOT NULL CHECK (quantity > 0),
    unit_price          REAL NOT NULL,
    total_price         REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items (order_id);

-- ---------- SECURITY CONFIG (Gatekeeper) ----------
-- Single-row table (id is always 1). Stores only hashes, never
-- plaintext PIN/password/pattern.
CREATE TABLE IF NOT EXISTS security_config (
    id                      INTEGER PRIMARY KEY CHECK (id = 1),
    lock_type               TEXT NOT NULL CHECK (lock_type IN ('PIN', 'PASSWORD', 'PATTERN')),
    credential_hash         TEXT NOT NULL,
    credential_salt         TEXT NOT NULL,
    security_question       TEXT,
    security_answer_hash    TEXT,
    security_answer_salt    TEXT,
    updated_at              TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- APP SETTINGS (key/value) ----------
-- Restaurant title, tax base, printer port, receipt header lines, etc.
CREATE TABLE IF NOT EXISTS app_settings (
    key         TEXT PRIMARY KEY,
    value       TEXT
);

INSERT OR IGNORE INTO app_settings (key, value) VALUES ('restaurant_name', 'A1 Bite Pizza');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('default_tax_rate', '0');
-- Flat delivery fee (Settings > Restaurant & Receipt), applied on top
-- of subtotal + tax for order_type = 'Delivery' only. Stored per-order
-- in orders.delivery_charge at the time of sale (same snapshot
-- reasoning as everything else here) so changing this later never
-- rewrites an old receipt's total.
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('delivery_charge', '0');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('receipt_header', '');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('receipt_footer', 'Thank you for visiting!');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('printer_port', '');
-- Item names on the printed receipt: 'urdu' (default, English only when an item has no
-- Urdu name) | 'english' | 'both'. See electron/print/receiptTemplate.js.
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('receipt_language', 'urdu');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('theme_mode', 'light');
-- Scheduled business hours: also decides what counts as "Today" in
-- Order History (see src/shell/businessDay.js). New Order never
-- blocks on this - see electron/database/repositories/orders.js,
-- which silently opens a shift behind the scenes if none is open.
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('day_start_time', '15:00');

-- ---------- WHATSAPP DEAL SENDER: TEMPLATES ----------
-- Lets a non-technical admin reuse a deal message/image instead of
-- retyping it every time (Friday Deal, Eid Special, etc).
CREATE TABLE IF NOT EXISTS whatsapp_templates (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    message     TEXT NOT NULL,
    image_path  TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- NOTE: Campaign "history" (who was sent what, sent/failed status) is
-- intentionally NOT a database table. Jin's call: it lives only in
-- main-process memory + a single overwritten JSON snapshot on disk
-- (electron/whatsapp/campaignStore.js), and is wiped by "New Campaign".
-- Nothing about past sends is kept long-term.


-- ---------- ACCOUNTS & PETTY CASH ----------
CREATE TABLE IF NOT EXISTS accounts (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT NOT NULL,
    type            TEXT NOT NULL CHECK (type IN ('cash', 'bank', 'wallet')),
    opening_balance REAL NOT NULL DEFAULT 0,
    current_balance REAL NOT NULL DEFAULT 0,
    is_default      INTEGER NOT NULL DEFAULT 0,
    is_petty        INTEGER NOT NULL DEFAULT 0,
    is_active       INTEGER NOT NULL DEFAULT 1,
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS account_transactions (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id          INTEGER NOT NULL REFERENCES accounts (id),
    txn_type            TEXT NOT NULL CHECK (txn_type IN (
        'sale', 'sale_void', 'cash_in', 'cash_out',
        'transfer_in', 'transfer_out', 'expense',
        'inventory_purchase', 'supplier_payment', 'opening_adjustment'
    )),
    amount              REAL NOT NULL CHECK (amount >= 0),
    direction           TEXT NOT NULL CHECK (direction IN ('in', 'out')),
    balance_after       REAL NOT NULL,
    related_account_id  INTEGER REFERENCES accounts (id),
    ref_type            TEXT,
    ref_id              INTEGER,
    description         TEXT,
    idempotency_key     TEXT UNIQUE,
    created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_acct_txns_account ON account_transactions (account_id, created_at DESC);

-- ---------- SUPPLIERS & PAYABLES ----------
CREATE TABLE IF NOT EXISTS suppliers (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT NOT NULL,
    phone           TEXT,
    notes           TEXT,
    advance_balance REAL NOT NULL DEFAULT 0,
    is_active       INTEGER NOT NULL DEFAULT 1,
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- INVENTORY & REINVESTMENT ----------
CREATE TABLE IF NOT EXISTS inventory_items (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    name                 TEXT NOT NULL,
    category             TEXT NOT NULL DEFAULT 'General',
    unit                 TEXT NOT NULL DEFAULT 'pcs',
    current_qty          REAL NOT NULL DEFAULT 0,
    avg_cost             REAL NOT NULL DEFAULT 0,
    selling_price        REAL NOT NULL DEFAULT 0,
    low_stock_threshold  REAL NOT NULL DEFAULT 0,
    total_purchased_qty  REAL NOT NULL DEFAULT 0,
    total_purchased_cost REAL NOT NULL DEFAULT 0,
    total_sold_qty       REAL NOT NULL DEFAULT 0,
    total_sold_revenue   REAL NOT NULL DEFAULT 0,
    total_cogs           REAL NOT NULL DEFAULT 0,
    reinvested_amount    REAL NOT NULL DEFAULT 0,
    is_active            INTEGER NOT NULL DEFAULT 1,
    created_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS menu_inventory_links (
    menu_item_id      INTEGER NOT NULL REFERENCES items (id) ON DELETE CASCADE,
    inventory_item_id INTEGER NOT NULL REFERENCES inventory_items (id) ON DELETE CASCADE,
    qty_per_sale      REAL NOT NULL DEFAULT 1 CHECK (qty_per_sale > 0),
    PRIMARY KEY (menu_item_id, inventory_item_id)
);

CREATE TABLE IF NOT EXISTS inventory_purchases (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    inventory_item_id INTEGER NOT NULL REFERENCES inventory_items (id),
    supplier_id       INTEGER REFERENCES suppliers (id),
    quantity          REAL NOT NULL CHECK (quantity > 0),
    total_cost        REAL NOT NULL CHECK (total_cost >= 0),
    unit_cost         REAL NOT NULL CHECK (unit_cost >= 0),
    payment_mode      TEXT NOT NULL CHECK (payment_mode IN ('paid', 'credit')),
    payment_status    TEXT NOT NULL DEFAULT 'PAID',
    paid_amount       REAL NOT NULL DEFAULT 0,
    account_id        INTEGER REFERENCES accounts (id),
    fund_id           INTEGER,
    purchase_date     TEXT,
    invoice_no        TEXT,
    is_reinvestment   INTEGER NOT NULL DEFAULT 0,
    notes             TEXT,
    created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS inventory_movements (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    inventory_item_id INTEGER NOT NULL REFERENCES inventory_items (id),
    movement_type     TEXT NOT NULL CHECK (movement_type IN ('purchase', 'sale', 'sale_void', 'adjustment', 'waste')),
    qty_change        REAL NOT NULL,
    qty_after         REAL NOT NULL,
    unit_cost         REAL NOT NULL DEFAULT 0,
    total_value       REAL NOT NULL DEFAULT 0,
    ref_type          TEXT,
    ref_id            INTEGER,
    notes             TEXT,
    created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_inv_movements_item ON inventory_movements (inventory_item_id, created_at DESC);

-- ---------- SUPPLIER PAYABLES & PAYMENTS ----------
CREATE TABLE IF NOT EXISTS supplier_payables (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    supplier_id  INTEGER NOT NULL REFERENCES suppliers (id),
    purchase_id  INTEGER REFERENCES inventory_purchases (id),
    total_amount REAL NOT NULL CHECK (total_amount > 0),
    paid_amount  REAL NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
    due_date     TEXT,
    status       TEXT NOT NULL DEFAULT 'UNPAID' CHECK (status IN ('UNPAID', 'PARTIAL', 'PAID')),
    notes        TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS supplier_payments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    payable_id  INTEGER NOT NULL REFERENCES supplier_payables (id),
    supplier_id INTEGER NOT NULL REFERENCES suppliers (id),
    account_id  INTEGER NOT NULL REFERENCES accounts (id),
    amount      REAL NOT NULL CHECK (amount > 0),
    notes       TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS staff_deductions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    staff_id    INTEGER NOT NULL REFERENCES staff_members (id),
    amount      REAL NOT NULL CHECK (amount > 0),
    reason      TEXT,
    pay_month   TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- EXPENSES ----------
CREATE TABLE IF NOT EXISTS expenses (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    category     TEXT NOT NULL,
    amount       REAL NOT NULL CHECK (amount > 0),
    description  TEXT,
    expense_date TEXT NOT NULL,
    account_id     INTEGER NOT NULL REFERENCES accounts (id),
    reference      TEXT,
    notes          TEXT,
    payment_mode   TEXT NOT NULL DEFAULT 'paid',
    payment_status TEXT NOT NULL DEFAULT 'PAID',
    paid_amount    REAL NOT NULL DEFAULT 0,
    idempotency_key TEXT,
    status         TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVERSED')),
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses (expense_date DESC);

-- ---------- STAFF & SALARIES ----------
CREATE TABLE IF NOT EXISTS staff_members (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    name           TEXT NOT NULL,
    role           TEXT,
    phone          TEXT,
    monthly_salary REAL NOT NULL DEFAULT 0 CHECK (monthly_salary >= 0),
    pay_cycle      TEXT NOT NULL DEFAULT 'monthly' CHECK (pay_cycle IN ('monthly', 'daily')),
    salary_due_day INTEGER NOT NULL DEFAULT 1 CHECK (salary_due_day >= 1 AND salary_due_day <= 28),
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

CREATE TABLE IF NOT EXISTS staff_deductions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    staff_id    INTEGER NOT NULL REFERENCES staff_members (id),
    amount      REAL NOT NULL CHECK (amount > 0),
    reason      TEXT,
    pay_month   TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- SUPPLIER RETURNS ----------
CREATE TABLE IF NOT EXISTS supplier_returns (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    supplier_id       INTEGER NOT NULL REFERENCES suppliers (id),
    inventory_item_id INTEGER NOT NULL REFERENCES inventory_items (id),
    quantity          REAL NOT NULL CHECK (quantity > 0),
    refund_amount     REAL NOT NULL DEFAULT 0 CHECK (refund_amount >= 0),
    refund_mode       TEXT NOT NULL DEFAULT 'payable' CHECK (refund_mode IN ('payable', 'cash', 'advance')),
    account_id        INTEGER REFERENCES accounts (id),
    notes             TEXT,
    created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- REINVESTMENT FUNDS ----------
CREATE TABLE IF NOT EXISTS reinvestment_funds (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    name              TEXT NOT NULL,
    inventory_item_id INTEGER REFERENCES inventory_items (id),
    category          TEXT,
    target_amount     REAL NOT NULL DEFAULT 0 CHECK (target_amount >= 0),
    allocated_total   REAL NOT NULL DEFAULT 0,
    spent_total       REAL NOT NULL DEFAULT 0,
    released_total    REAL NOT NULL DEFAULT 0,
    balance           REAL NOT NULL DEFAULT 0 CHECK (balance >= 0),
    source_account_id INTEGER REFERENCES accounts (id),
    is_active         INTEGER NOT NULL DEFAULT 1,
    created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reinvestment_fund_txns (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    fund_id         INTEGER NOT NULL REFERENCES reinvestment_funds (id),
    txn_type        TEXT NOT NULL CHECK (txn_type IN ('allocate', 'spend', 'transfer_in', 'transfer_out', 'release')),
    amount          REAL NOT NULL CHECK (amount >= 0),
    balance_after   REAL NOT NULL,
    account_id      INTEGER REFERENCES accounts (id),
    related_fund_id INTEGER REFERENCES reinvestment_funds (id),
    ref_type        TEXT,
    ref_id          INTEGER,
    notes           TEXT,
    idempotency_key TEXT,
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- CASH RECONCILIATIONS ----------
CREATE TABLE IF NOT EXISTS cash_reconciliations (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id    INTEGER NOT NULL REFERENCES accounts (id),
    expected_cash REAL NOT NULL,
    counted_cash  REAL NOT NULL,
    difference    REAL NOT NULL,
    reason        TEXT,
    notes         TEXT,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- SMARTKODE AI: GOALS & USAGE LOGS ----------
CREATE TABLE IF NOT EXISTS ai_business_goals (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    title         TEXT NOT NULL,
    metric        TEXT NOT NULL CHECK (metric IN ('sales', 'profit', 'orders', 'customers', 'aov')),
    target_value  REAL NOT NULL CHECK (target_value > 0),
    baseline_value REAL NOT NULL DEFAULT 0,
    deadline      TEXT,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS ai_usage_logs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    provider      TEXT NOT NULL,
    model         TEXT NOT NULL,
    tokens_used   INTEGER NOT NULL DEFAULT 0,
    status        TEXT NOT NULL DEFAULT 'ok',
    error_msg     TEXT,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- AUDIT TRAIL ----------
CREATE TABLE IF NOT EXISTS audit_logs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    action       TEXT NOT NULL,
    entity_type  TEXT NOT NULL,
    entity_id    INTEGER,
    summary      TEXT NOT NULL,
    details_json TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs (created_at DESC);


-- ---------- CASH & SALES (replaces the old Admin Hub money pages) ----------
-- One row per business day. The day itself starts at Settings > Day starts at.
-- Only the opening cash and the physically counted cash are stored; expected
-- cash and the difference are always recomputed live so adding a forgotten
-- order immediately fixes the difference.
CREATE TABLE IF NOT EXISTS cash_days (
    business_date TEXT PRIMARY KEY,
    opening_cash  REAL NOT NULL DEFAULT 0,
    counted_cash  REAL,
    expected_at_close REAL,
    diff_reason   TEXT,
    diff_note     TEXT,
    opened_at     TEXT,
    closed_at     TEXT,
    updated_at    TEXT
);

-- Petty cash ledger. Entries are never deleted - only cancelled with a reason.
--   topup      cash box -> petty cash        (reduces the cash box)
--   spend      paid out of petty cash
--   return     petty cash -> cash box        (adds back to the cash box)
--   till_spend paid straight from the cash box (reduces the cash box)
--   opening    balance carried over from the old Accounts module (one time)
CREATE TABLE IF NOT EXISTS petty_entries (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    kind          TEXT NOT NULL CHECK (kind IN ('topup','spend','return','till_spend','opening')),
    amount        REAL NOT NULL CHECK (amount > 0),
    category      TEXT,
    note          TEXT,
    paid_to       TEXT,
    business_date TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    voided_at     TEXT,
    void_reason   TEXT
);
CREATE INDEX IF NOT EXISTS idx_petty_date ON petty_entries (business_date, kind);
