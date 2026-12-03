'use strict';

const { getDb } = require('../db');

/**
 * Profit & Loss + Cash/Payables/Inventory summary using actual database records.
 * Accounting rules:
 *   - Revenue = net sales (subtotal - discounts, excluding tax & delivery pass-through)
 *   - COGS = sum of inventory 'sale' movement values (net of 'sale_void')
 *   - Gross Profit = Revenue - COGS
 *   - Operational Expenses = sum of ACTIVE expenses in range (excludes inventory purchases & supplier payable payments)
 *   - Net Profit = Gross Profit - Operational Expenses
 */
function normalizeSqliteDt(val) {
  if (!val) return val;
  return String(val).replace('T', ' ').replace(/\.\d+Z$/, '').replace(/Z$/, '').slice(0, 19);
}

function getProfitAndLoss({ startDate, endDate }) {
  const db = getDb();
  const params = { startDate: normalizeSqliteDt(startDate), endDate: normalizeSqliteDt(endDate) };

  const salesRow = db
    .prepare(
      `SELECT
         COUNT(*) AS order_count,
         COALESCE(SUM(subtotal), 0) AS gross_sales,
         COALESCE(SUM(subtotal - (total - tax_amount - delivery_charge)), 0) AS total_discounts,
         COALESCE(SUM(total - tax_amount - delivery_charge), 0) AS net_revenue,
         COALESCE(SUM(tax_amount), 0) AS total_tax,
         COALESCE(SUM(delivery_charge), 0) AS total_delivery,
         COALESCE(SUM(total), 0) AS total_collected
       FROM orders
       WHERE deleted_at IS NULL AND status = 'COMPLETED'
         AND created_at >= @startDate AND created_at <= @endDate`
    )
    .get(params);

  const cogsRow = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN movement_type = 'sale' THEN total_value WHEN movement_type = 'sale_void' THEN -total_value ELSE 0 END), 0) AS cogs
       FROM inventory_movements
       WHERE created_at >= @startDate AND created_at <= @endDate`
    )
    .get(params);

  const startYmd = String(startDate).slice(0, 10);
  const endYmd = String(endDate).slice(0, 10);

  const expRow = db
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) AS total_expenses
       FROM expenses
       WHERE status = 'ACTIVE' AND expense_date >= @startYmd AND expense_date <= @endYmd`
    )
    .get({ startYmd, endYmd });

  const expensesByCategory = db
    .prepare(
      `SELECT category, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
       FROM expenses
       WHERE status = 'ACTIVE' AND expense_date >= @startYmd AND expense_date <= @endYmd
       GROUP BY category
       ORDER BY total DESC`
    )
    .all({ startYmd, endYmd });

  const dailySales = db
    .prepare(
      `SELECT date(created_at, 'localtime') AS day,
              COALESCE(SUM(total - tax_amount - delivery_charge), 0) AS revenue,
              COALESCE(SUM(total), 0) AS collected
       FROM orders
       WHERE deleted_at IS NULL AND status = 'COMPLETED'
         AND created_at >= @startDate AND created_at <= @endDate
       GROUP BY day
       ORDER BY day ASC`
    )
    .all(params);

  const dailyExpenses = db
    .prepare(
      `SELECT expense_date AS day, COALESCE(SUM(amount), 0) AS expenses
       FROM expenses
       WHERE status = 'ACTIVE' AND expense_date >= @startYmd AND expense_date <= @endYmd
       GROUP BY day
       ORDER BY day ASC`
    )
    .all({ startYmd, endYmd });

  const netRevenue = +Number(salesRow.net_revenue || 0).toFixed(2);
  const cogs = +Number(cogsRow.cogs || 0).toFixed(2);
  const grossProfit = +(netRevenue - cogs).toFixed(2);
  const totalExpenses = +Number(expRow.total_expenses || 0).toFixed(2);
  const netProfit = +(grossProfit - totalExpenses).toFixed(2);

  const accounts = db
    .prepare('SELECT id, name, type, is_petty, current_balance FROM accounts WHERE is_active = 1 ORDER BY is_default DESC, name ASC')
    .all();

  const cashInHand = +accounts
    .filter((a) => !a.is_petty && a.type === 'cash')
    .reduce((s, a) => s + Number(a.current_balance || 0), 0)
    .toFixed(2);
  const pettyCashBalance = +accounts
    .filter((a) => Boolean(a.is_petty))
    .reduce((s, a) => s + Number(a.current_balance || 0), 0)
    .toFixed(2);
  const totalCashAndBank = +accounts
    .filter((a) => !a.is_petty)
    .reduce((s, a) => s + Number(a.current_balance || 0), 0)
    .toFixed(2);

  const reservedRow = db
    .prepare('SELECT COALESCE(SUM(balance), 0) AS total_reserved FROM reinvestment_funds WHERE is_active = 1')
    .get();
  const reservedFundsTotal = +Number(reservedRow?.total_reserved || 0).toFixed(2);
  const availableFundsTotal = +(totalCashAndBank - reservedFundsTotal).toFixed(2);

  const unpaidBillsRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt,
              COALESCE(SUM(amount - paid_amount), 0) AS total_unpaid
       FROM expenses
       WHERE status = 'ACTIVE' AND payment_status != 'PAID'`
    )
    .get();

  const payablesSummary = db
    .prepare(
      `SELECT COUNT(*) AS open_count,
              COALESCE(SUM(total_amount - paid_amount), 0) AS total_outstanding
       FROM supplier_payables
       WHERE status IN ('UNPAID', 'PARTIAL')`
    )
    .get();

  const inventorySummary = db
    .prepare(
      `SELECT COUNT(*) AS item_count,
              COALESCE(SUM(current_qty * avg_cost), 0) AS total_valuation,
              COALESCE(SUM(CASE WHEN low_stock_threshold > 0 AND current_qty <= low_stock_threshold THEN 1 ELSE 0 END), 0) AS low_stock_count
       FROM inventory_items
       WHERE is_active = 1`
    )
    .get();

  return {
    orderCount: salesRow.order_count,
    grossSales: +Number(salesRow.gross_sales || 0).toFixed(2),
    totalDiscounts: +Number(salesRow.total_discounts || 0).toFixed(2),
    netRevenue,
    totalTax: +Number(salesRow.total_tax || 0).toFixed(2),
    totalDelivery: +Number(salesRow.total_delivery || 0).toFixed(2),
    totalCollected: +Number(salesRow.total_collected || 0).toFixed(2),
    cogs,
    grossProfit,
    totalExpenses,
    netProfit,
    expensesByCategory,
    dailySales,
    dailyExpenses,
    accounts,
    cashInHand,
    pettyCashBalance,
    totalCashAndBank,
    reservedFundsTotal,
    availableFundsTotal,
    unpaidBillsCount: unpaidBillsRow?.cnt || 0,
    unpaidBillsTotal: +Number(unpaidBillsRow?.total_unpaid || 0).toFixed(2),
    openPayablesCount: payablesSummary.open_count,
    totalOutstandingPayables: +Number(payablesSummary.total_outstanding || 0).toFixed(2),
    inventoryItemCount: inventorySummary.item_count,
    inventoryValuation: +Number(inventorySummary.total_valuation || 0).toFixed(2),
    lowStockCount: inventorySummary.low_stock_count || 0,
  };
}

function getAlertsAndLeakage({ startDate, endDate } = {}) {
  const db = getDb();
  const { listStaff } = require('./expenses');
  const { listSuppliers } = require('./suppliers');

  const now = new Date();
  const defaultEnd = now.toISOString().slice(0, 19).replace('T', ' ');
  const defaultStart = new Date(now.getTime() - 29 * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  const params = {
    startDate: normalizeSqliteDt(startDate) || defaultStart,
    endDate: normalizeSqliteDt(endDate) || defaultEnd,
  };

  const voidedOrders = db
    .prepare(
      `SELECT id, order_type, total, created_at, deleted_at, status
       FROM orders
       WHERE (status IN ('VOID', 'REFUNDED') OR deleted_at IS NOT NULL)
         AND created_at >= @startDate AND created_at <= @endDate
       ORDER BY id DESC LIMIT 50`
    )
    .all(params);

  const highDiscounts = db
    .prepare(
      `SELECT id, subtotal, discount_amount, total, created_at
       FROM orders
       WHERE deleted_at IS NULL AND status = 'COMPLETED'
         AND discount_amount > 0
         AND (discount_amount >= 500 OR (subtotal > 0 AND (discount_amount / subtotal) >= 0.10))
         AND created_at >= @startDate AND created_at <= @endDate
       ORDER BY discount_amount DESC LIMIT 50`
    )
    .all(params);

  let cashVariances = [];
  try {
    cashVariances = db
      .prepare(
        `SELECT r.id, a.name AS account_name, r.expected_balance, r.counted_balance, r.difference, r.notes, r.created_at
         FROM cash_reconciliations r
         LEFT JOIN accounts a ON a.id = r.account_id
         WHERE ABS(r.difference) > 0.01
           AND r.created_at >= @startDate AND r.created_at <= @endDate
         ORDER BY r.id DESC LIMIT 30`
      )
      .all(params);
  } catch {
    cashVariances = [];
  }

  const stockAdjustments = db
    .prepare(
      `SELECT m.id, i.name AS item_name, i.unit, m.qty_change, m.total_value, m.notes, m.created_at
       FROM inventory_movements m
       JOIN inventory_items i ON i.id = m.inventory_item_id
       WHERE m.movement_type = 'adjustment'
         AND m.created_at >= @startDate AND m.created_at <= @endDate
       ORDER BY m.id DESC LIMIT 30`
    )
    .all(params);

  const staffDue = listStaff(now.toISOString().slice(0, 7)).filter((s) => s.is_due);
  const unpaidSuppliers = listSuppliers().filter((s) => Number(s.outstanding_balance || 0) > 0);
  const unpaidExpenses = db
    .prepare(
      `SELECT id, category, description, amount, paid_amount, expense_date
       FROM expenses
       WHERE status = 'ACTIVE' AND payment_status != 'PAID'
       ORDER BY id DESC LIMIT 30`
    )
    .all();
  const lowStockItems = db
    .prepare(
      `SELECT id, name, category, unit, current_qty, low_stock_threshold
       FROM inventory_items
       WHERE is_active = 1 AND current_qty <= low_stock_threshold
       ORDER BY current_qty ASC LIMIT 50`
    )
    .all();

  return {
    voidedOrders,
    highDiscounts,
    cashVariances,
    stockAdjustments,
    staffDue,
    unpaidSuppliers,
    unpaidExpenses,
    lowStockItems,
  };
}

module.exports = { getProfitAndLoss, getAlertsAndLeakage };
