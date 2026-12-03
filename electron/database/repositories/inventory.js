'use strict';

const { getDb } = require('../db');
const { applyAccountTransaction } = require('./accounts');
const { logAudit } = require('./audit');

function listInventoryItems({ search = '', category = '', lowStockOnly = false, sortBy = 'name' } = {}) {
  const db = getDb();
  const clauses = ['is_active = 1'];
  const params = {};

  if (search && String(search).trim()) {
    clauses.push('(name LIKE @search OR category LIKE @search)');
    params.search = `%${String(search).trim()}%`;
  }
  if (category && category !== 'All') {
    clauses.push('category = @category');
    params.category = category;
  }
  if (lowStockOnly) {
    clauses.push('low_stock_threshold > 0 AND current_qty <= low_stock_threshold');
  }

  const sortMap = {
    name: 'name ASC',
    qty_asc: 'current_qty ASC',
    qty_desc: 'current_qty DESC',
    value_desc: '(current_qty * avg_cost) DESC',
    sold_desc: 'total_sold_qty DESC',
  };
  const orderBy = sortMap[sortBy] || 'name ASC';

  return db
    .prepare(
      `SELECT *,
              ROUND(current_qty * avg_cost, 2) AS stock_value,
              ROUND(total_sold_revenue - total_cogs, 2) AS gross_profit
       FROM inventory_items
       WHERE ${clauses.join(' AND ')}
       ORDER BY ${orderBy}`
    )
    .all(params);
}

const INV_CATS_KEY = 'inventory_categories_list';

function loadPersistedInventoryCategories(db) {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(INV_CATS_KEY);
  if (row && row.value) {
    try {
      const parsed = JSON.parse(row.value);
      if (Array.isArray(parsed)) return parsed.map((c) => String(c || '').trim()).filter(Boolean);
    } catch (_) {
      // fall through
    }
  }
  const existing = db.prepare('SELECT DISTINCT category FROM inventory_items WHERE is_active = 1 ORDER BY category ASC').all().map((r) => r.category);
  const seeded = Array.from(new Set(['General', 'Beverages', 'Raw Material', 'Packaging', ...existing]));
  savePersistedInventoryCategories(db, seeded);
  return seeded;
}

function savePersistedInventoryCategories(db, list) {
  const clean = Array.from(new Set(list.map((c) => String(c || '').trim()).filter(Boolean)));
  db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    INV_CATS_KEY,
    JSON.stringify(clean)
  );
  return clean;
}

function listInventoryCategories() {
  const db = getDb();
  const persisted = loadPersistedInventoryCategories(db);
  const rows = db
    .prepare('SELECT DISTINCT category FROM inventory_items WHERE is_active = 1 ORDER BY category ASC')
    .all()
    .map((r) => r.category);
  return Array.from(new Set([...persisted, ...rows])).sort((a, b) => a.localeCompare(b));
}

function addInventoryCategory(name) {
  const db = getDb();
  const clean = String(name || '').trim();
  if (!clean) throw new Error('Category name cannot be empty.');
  const persisted = loadPersistedInventoryCategories(db);
  if (!persisted.includes(clean)) {
    savePersistedInventoryCategories(db, [...persisted, clean]);
  }
  return { category: clean };
}

function renameInventoryCategory(oldName, newName) {
  const db = getDb();
  const from = String(oldName || '').trim();
  const to = String(newName || '').trim();
  if (!from || !to) throw new Error('Category name cannot be empty.');
  return db.transaction(() => {
    const info = db.prepare('UPDATE inventory_items SET category = ? WHERE category = ? AND is_active = 1').run(to, from);
    const persisted = loadPersistedInventoryCategories(db);
    const next = persisted.map((c) => (c === from ? to : c));
    if (!next.includes(to)) next.push(to);
    savePersistedInventoryCategories(db, next);
    return { renamed: info.changes, category: to };
  })();
}

function deleteInventoryCategory(categoryName, { mode = 'move', moveTo = 'General' } = {}) {
  const db = getDb();
  const from = String(categoryName || '').trim();
  if (!from) throw new Error('Category not found.');
  const target = mode === 'move' ? String(moveTo || 'General').trim() : 'General';
  return db.transaction(() => {
    const info = db.prepare('UPDATE inventory_items SET category = ? WHERE category = ? AND is_active = 1').run(target, from);
    const persisted = loadPersistedInventoryCategories(db);
    const next = persisted.filter((c) => c !== from);
    if (info.changes > 0 && !next.includes(target)) next.push(target);
    savePersistedInventoryCategories(db, next);
    return { updated: info.changes, movedTo: target };
  })();
}

function getInventoryItem(id) {
  const db = getDb();
  return (
    db
      .prepare(
        `SELECT *,
                ROUND(current_qty * avg_cost, 2) AS stock_value,
                ROUND(total_sold_revenue - total_cogs, 2) AS gross_profit
         FROM inventory_items WHERE id = ?`
      )
      .get(id) || null
  );
}

function createInventoryItem({
  name,
  category = 'General',
  unit = 'pcs',
  sellingPrice = 0,
  lowStockThreshold = 0,
  openingQty = 0,
  openingCost = 0,
  supplierId = null,
  paymentStatus = 'paid',
  paidAmount = null,
  accountId = null,
}) {
  const db = getDb();
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Product name is required.');
  const dupItem = db
    .prepare('SELECT id FROM inventory_items WHERE is_active = 1 AND LOWER(TRIM(name)) = LOWER(?)')
    .get(cleanName);
  if (dupItem) throw new Error(`Product "${cleanName}" already exists.`);

  const cleanCat = String(category || 'General').trim() || 'General';
  const cleanUnit = String(unit || 'pcs').trim() || 'pcs';
  const sell = Math.max(0, +(Number(sellingPrice) || 0).toFixed(2));
  const threshold = Math.max(0, +(Number(lowStockThreshold) || 0).toFixed(2));
  const qty = Math.max(0, +(Number(openingQty) || 0).toFixed(4));
  const cost = Math.max(0, +(Number(openingCost) || 0).toFixed(2));
  const avgCost = qty > 0 && cost > 0 ? +(cost / qty).toFixed(4) : 0;

  return db.transaction(() => {
    if (qty > 0 && (paymentStatus === 'unpaid' || paymentStatus === 'partial') && !supplierId) {
      throw new Error('Please select a Supplier when buying opening stock on credit or partial payment.');
    }
    const useSupplierBatch = Boolean(supplierId && qty > 0);
    const info = db
      .prepare(
        `INSERT INTO inventory_items
          (name, category, unit, current_qty, avg_cost, selling_price, low_stock_threshold,
           total_purchased_qty, total_purchased_cost)
         VALUES
          (@name, @category, @unit, @qty, @avgCost, @sell, @threshold, @qty, @cost)`
      )
      .run({
        name: cleanName,
        category: cleanCat,
        unit: cleanUnit,
        qty: useSupplierBatch ? 0 : qty,
        avgCost: useSupplierBatch ? 0 : avgCost,
        sell,
        threshold,
        cost: useSupplierBatch ? 0 : cost,
      });

    const id = info.lastInsertRowid;
    if (useSupplierBatch) {
      recordPurchaseBatch({
        supplierId: Number(supplierId),
        items: [{ inventoryItemId: id, quantity: qty, totalCost: cost, sellingPrice: sell }],
        paymentStatus: paymentStatus || 'paid',
        paidAmount: paymentStatus === 'partial' ? Number(paidAmount) : null,
        accountId: accountId ? Number(accountId) : null,
        notes: 'Opening stock purchase',
      });
    } else if (qty > 0) {
      db.prepare(
        `INSERT INTO inventory_movements
          (inventory_item_id, movement_type, qty_change, qty_after, unit_cost, total_value, ref_type, ref_id, notes)
         VALUES
          (@id, 'purchase', @qty, @qty, @avgCost, @cost, 'opening', @id, 'Opening stock')`
      ).run({ id, qty, avgCost, cost });
    }

    logAudit({
      action: 'INVENTORY_ITEM_CREATED',
      entityType: 'inventory_item',
      entityId: id,
      summary: `Created inventory item "${cleanName}" (${cleanCat}, ${qty} ${cleanUnit})`,
      details: { name: cleanName, category: cleanCat, unit: cleanUnit, openingQty: qty, openingCost: cost },
    });

    return getInventoryItem(id);
  })();
}

function updateInventoryItem(id, { name, category, unit, sellingPrice, lowStockThreshold }) {
  const db = getDb();
  const existing = getInventoryItem(id);
  if (!existing) throw new Error('Inventory item not found.');

  db.prepare(
    `UPDATE inventory_items
     SET name = @name, category = @category, unit = @unit,
         selling_price = @sellingPrice, low_stock_threshold = @lowStockThreshold
     WHERE id = @id`
  ).run({
    id,
    name: String(name ?? existing.name).trim(),
    category: String(category ?? existing.category).trim() || 'General',
    unit: String(unit ?? existing.unit).trim() || 'pcs',
    sellingPrice: Math.max(0, +(Number(sellingPrice ?? existing.selling_price) || 0).toFixed(2)),
    lowStockThreshold: Math.max(0, +(Number(lowStockThreshold ?? existing.low_stock_threshold) || 0).toFixed(2)),
  });

  return getInventoryItem(id);
}

function deleteInventoryItem(id) {
  const db = getDb();
  const existing = getInventoryItem(id);
  if (!existing || !existing.is_active) throw new Error('Product not found.');
  return db.transaction(() => {
    db.prepare('DELETE FROM menu_inventory_links WHERE inventory_item_id = ?').run(id);
    db.prepare('UPDATE inventory_items SET is_active = 0 WHERE id = ?').run(id);
    logAudit({
      action: 'INVENTORY_ITEM_DELETED',
      entityType: 'inventory_item',
      entityId: id,
      summary: `Deleted product "${existing.name}"`,
    });
    return { deleted: true, id };
  })();
}

/**
 * Record an inventory purchase (paid from an account or on credit from a supplier).
 * Uses Moving Weighted Average Cost for inventory valuation.
 */
function recordPurchase({
  inventoryItemId,
  supplierId = null,
  quantity,
  totalCost,
  paymentMode = 'paid',
  accountId = null,
  isReinvestment = false,
  dueDate = null,
  notes = null,
}) {
  const db = getDb();
  const qty = +(Number(quantity) || 0).toFixed(4);
  const cost = +(Number(totalCost) || 0).toFixed(2);
  if (qty <= 0) throw new Error('Purchase quantity must be greater than zero.');
  if (cost < 0) throw new Error('Purchase cost cannot be negative.');
  if (!['paid', 'credit'].includes(paymentMode)) throw new Error('Invalid payment mode.');
  if (paymentMode === 'paid' && !accountId) throw new Error('Select a payment account for paid purchase.');
  if (paymentMode === 'credit' && !supplierId) throw new Error('Select a supplier for credit purchase.');

  const unitCost = +(cost / qty).toFixed(4);

  return db.transaction(() => {
    const item = db.prepare('SELECT * FROM inventory_items WHERE id = ?').get(inventoryItemId);
    if (!item) throw new Error('Inventory item not found.');

    const oldQty = Number(item.current_qty) || 0;
    const oldAvg = Number(item.avg_cost) || 0;
    const newQty = +(oldQty + qty).toFixed(4);
    const newAvgCost = newQty > 0 ? +((oldQty * oldAvg + cost) / newQty).toFixed(4) : unitCost;

    db.prepare(
      `UPDATE inventory_items
       SET current_qty = @newQty,
           avg_cost = @newAvgCost,
           total_purchased_qty = total_purchased_qty + @qty,
           total_purchased_cost = total_purchased_cost + @cost,
           reinvested_amount = reinvested_amount + @reinvestAmt
       WHERE id = @id`
    ).run({
      id: inventoryItemId,
      newQty,
      newAvgCost,
      qty,
      cost,
      reinvestAmt: isReinvestment ? cost : 0,
    });

    const pInfo = db
      .prepare(
        `INSERT INTO inventory_purchases
          (inventory_item_id, supplier_id, quantity, total_cost, unit_cost, payment_mode, account_id, is_reinvestment, notes)
         VALUES
          (@inventoryItemId, @supplierId, @qty, @cost, @unitCost, @paymentMode, @accountId, @isReinvestment, @notes)`
      )
      .run({
        inventoryItemId,
        supplierId: supplierId || null,
        qty,
        cost,
        unitCost,
        paymentMode,
        accountId: paymentMode === 'paid' ? accountId : null,
        isReinvestment: isReinvestment ? 1 : 0,
        notes: notes ? String(notes).trim() : null,
      });

    const purchaseId = pInfo.lastInsertRowid;

    db.prepare(
      `INSERT INTO inventory_movements
        (inventory_item_id, movement_type, qty_change, qty_after, unit_cost, total_value, ref_type, ref_id, notes)
       VALUES
        (@inventoryItemId, 'purchase', @qty, @newQty, @unitCost, @cost, 'purchase', @purchaseId, @notes)`
    ).run({
      inventoryItemId,
      qty,
      newQty,
      unitCost,
      cost,
      purchaseId,
      notes: notes ? String(notes).trim() : `Purchase #${purchaseId}`,
    });

    if (paymentMode === 'paid' && cost > 0) {
      applyAccountTransaction({
        accountId,
        txnType: 'inventory_purchase',
        amount: cost,
        direction: 'out',
        refType: 'purchase',
        refId: purchaseId,
        description: `Inventory purchase: ${item.name} (${qty} ${item.unit})${isReinvestment ? ' [Reinvestment]' : ''}`,
        idempotencyKey: `inv_purchase:${purchaseId}`,
      });
    } else if (paymentMode === 'credit' && cost > 0) {
      db.prepare(
        `INSERT INTO supplier_payables (supplier_id, purchase_id, total_amount, paid_amount, due_date, status, notes)
         VALUES (@supplierId, @purchaseId, @cost, 0, @dueDate, 'UNPAID', @notes)`
      ).run({
        supplierId,
        purchaseId,
        cost,
        dueDate: dueDate || null,
        notes: notes ? String(notes).trim() : `Credit purchase: ${item.name} (${qty} ${item.unit})`,
      });
    }

    logAudit({
      action: 'INVENTORY_PURCHASE',
      entityType: 'inventory_purchase',
      entityId: purchaseId,
      summary: `Purchased ${qty} ${item.unit} of "${item.name}" for Rs. ${cost} (${paymentMode}${isReinvestment ? ', reinvestment' : ''})`,
      details: { inventoryItemId, supplierId, quantity: qty, totalCost: cost, paymentMode, accountId, isReinvestment },
    });

    return {
      purchase: db.prepare('SELECT * FROM inventory_purchases WHERE id = ?').get(purchaseId),
      item: getInventoryItem(inventoryItemId),
    };
  })();
}

function adjustStock({ inventoryItemId, qtyChange, movementType = 'adjustment', notes = null }) {
  const db = getDb();
  const delta = +(Number(qtyChange) || 0).toFixed(4);
  if (delta === 0) throw new Error('Quantity change cannot be zero.');
  if (!['adjustment', 'waste'].includes(movementType)) throw new Error('Invalid movement type.');

  return db.transaction(() => {
    const item = db.prepare('SELECT * FROM inventory_items WHERE id = ?').get(inventoryItemId);
    if (!item) throw new Error('Inventory item not found.');

    const newQty = +(Number(item.current_qty) + delta).toFixed(4);
    if (newQty < 0) {
      throw new Error(`Insufficient stock for "${item.name}" (available: ${item.current_qty} ${item.unit}).`);
    }

    db.prepare('UPDATE inventory_items SET current_qty = ? WHERE id = ?').run(newQty, inventoryItemId);
    const val = +(Math.abs(delta) * Number(item.avg_cost || 0)).toFixed(2);

    db.prepare(
      `INSERT INTO inventory_movements
        (inventory_item_id, movement_type, qty_change, qty_after, unit_cost, total_value, ref_type, notes)
       VALUES
        (@inventoryItemId, @movementType, @delta, @newQty, @avgCost, @val, 'manual', @notes)`
    ).run({
      inventoryItemId,
      movementType,
      delta,
      newQty,
      avgCost: item.avg_cost || 0,
      val,
      notes: notes ? String(notes).trim() : null,
    });

    logAudit({
      action: 'INVENTORY_ADJUSTED',
      entityType: 'inventory_item',
      entityId: inventoryItemId,
      summary: `Stock ${movementType} for "${item.name}": ${delta > 0 ? '+' : ''}${delta} ${item.unit} (now ${newQty})`,
      details: { inventoryItemId, qtyChange: delta, movementType, notes },
    });

    return getInventoryItem(inventoryItemId);
  })();
}

/**
 * Deduct linked inventory items when an order is created.
 * Must be called inside the order creation transaction.
 */
function deductInventoryForOrder(orderId, lines) {
  const db = getDb();
  const getLinks = db.prepare('SELECT inventory_item_id, qty_per_sale FROM menu_inventory_links WHERE menu_item_id = ?');

  for (const line of lines) {
    if (!line.itemId) continue;
    const links = getLinks.all(line.itemId);
    for (const link of links) {
      const item = db.prepare('SELECT * FROM inventory_items WHERE id = ?').get(link.inventory_item_id);
      if (!item) continue;
      const qtyOut = +(Number(line.quantity) * Number(link.qty_per_sale)).toFixed(4);
      const newQty = Math.max(0, +(Number(item.current_qty) - qtyOut).toFixed(4));
      const cogs = +(qtyOut * Number(item.avg_cost || 0)).toFixed(2);
      const lineNetRev = Math.max(0, +(Number(line.quantity) * Number(line.unitPrice) - Number(line.discountAmount || 0)).toFixed(2));

      db.prepare(
        `UPDATE inventory_items
         SET current_qty = @newQty,
             total_sold_qty = total_sold_qty + @qtyOut,
             total_sold_revenue = total_sold_revenue + @lineNetRev,
             total_cogs = total_cogs + @cogs
         WHERE id = @id`
      ).run({ id: item.id, newQty, qtyOut, lineNetRev, cogs });

      db.prepare(
        `INSERT INTO inventory_movements
          (inventory_item_id, movement_type, qty_change, qty_after, unit_cost, total_value, ref_type, ref_id, notes)
         VALUES
          (@invId, 'sale', @negQty, @newQty, @avgCost, @cogs, 'order', @orderId, @notes)`
      ).run({
        invId: item.id,
        negQty: -qtyOut,
        newQty,
        avgCost: item.avg_cost || 0,
        cogs,
        orderId,
        notes: `Sale Order #${orderId}`,
      });
    }
  }
}

function reverseInventoryForVoidOrder(orderId, orderItems) {
  const db = getDb();
  const getLinks = db.prepare('SELECT inventory_item_id, qty_per_sale FROM menu_inventory_links WHERE menu_item_id = ?');

  for (const line of orderItems) {
    if (!line.item_id) continue;
    const links = getLinks.all(line.item_id);
    for (const link of links) {
      const item = db.prepare('SELECT * FROM inventory_items WHERE id = ?').get(link.inventory_item_id);
      if (!item) continue;
      const qtyIn = +(Number(line.quantity) * Number(link.qty_per_sale)).toFixed(4);
      const newQty = +(Number(item.current_qty) + qtyIn).toFixed(4);
      const cogs = +(qtyIn * Number(item.avg_cost || 0)).toFixed(2);
      const lineNetRev = Math.max(0, +(Number(line.total_price) - Number(line.discount_amount || 0)).toFixed(2));

      db.prepare(
        `UPDATE inventory_items
         SET current_qty = @newQty,
             total_sold_qty = MAX(0, total_sold_qty - @qtyIn),
             total_sold_revenue = MAX(0, total_sold_revenue - @lineNetRev),
             total_cogs = MAX(0, total_cogs - @cogs)
         WHERE id = @id`
      ).run({ id: item.id, newQty, qtyIn, lineNetRev, cogs });

      db.prepare(
        `INSERT INTO inventory_movements
          (inventory_item_id, movement_type, qty_change, qty_after, unit_cost, total_value, ref_type, ref_id, notes)
         VALUES
          (@invId, 'sale_void', @qtyIn, @newQty, @avgCost, @cogs, 'order', @orderId, @notes)`
      ).run({
        invId: item.id,
        qtyIn,
        newQty,
        avgCost: item.avg_cost || 0,
        cogs,
        orderId,
        notes: `Void Order #${orderId}`,
      });
    }
  }
}

function setMenuInventoryLink({ menuItemId, inventoryItemId, qtyPerSale = 1 }) {
  const db = getDb();
  const qty = Number(qtyPerSale);
  if (!qty || qty <= 0) {
    db.prepare('DELETE FROM menu_inventory_links WHERE menu_item_id = ? AND inventory_item_id = ?').run(
      menuItemId,
      inventoryItemId
    );
    return { linked: false };
  }
  db.prepare(
    `INSERT INTO menu_inventory_links (menu_item_id, inventory_item_id, qty_per_sale)
     VALUES (@menuItemId, @inventoryItemId, @qty)
     ON CONFLICT(menu_item_id, inventory_item_id) DO UPDATE SET qty_per_sale = @qty`
  ).run({ menuItemId, inventoryItemId, qty });
  return { linked: true };
}

function listMenuInventoryLinks() {
  const db = getDb();
  return db
    .prepare(
      `SELECT l.menu_item_id, l.inventory_item_id, l.qty_per_sale,
              m.name AS menu_item_name, i.name AS inventory_item_name, i.unit
       FROM menu_inventory_links l
       JOIN items m ON m.id = l.menu_item_id
       JOIN inventory_items i ON i.id = l.inventory_item_id
       ORDER BY m.name ASC`
    )
    .all();
}

function listMovements({ inventoryItemId = null, startDate = null, endDate = null, limit = 200 } = {}) {
  const db = getDb();
  const clauses = [];
  const params = { limit: Math.min(Math.max(Number(limit) || 200, 1), 1000) };

  if (inventoryItemId) {
    clauses.push('m.inventory_item_id = @inventoryItemId');
    params.inventoryItemId = Number(inventoryItemId);
  }
  if (startDate) {
    clauses.push('m.created_at >= @startDate');
    params.startDate = startDate;
  }
  if (endDate) {
    clauses.push('m.created_at <= @endDate');
    params.endDate = endDate;
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT m.*, i.name AS item_name, i.category, i.unit
       FROM inventory_movements m
       JOIN inventory_items i ON i.id = m.inventory_item_id
       ${where}
       ORDER BY m.id DESC
       LIMIT @limit`
    )
    .all(params);
}

function listPurchases({ inventoryItemId = null, startDate = null, endDate = null, limit = 200 } = {}) {
  const db = getDb();
  const clauses = [];
  const params = { limit: Math.min(Math.max(Number(limit) || 200, 1), 1000) };

  if (inventoryItemId) {
    clauses.push('p.inventory_item_id = @inventoryItemId');
    params.inventoryItemId = Number(inventoryItemId);
  }
  if (startDate) {
    clauses.push('p.created_at >= @startDate');
    params.startDate = startDate;
  }
  if (endDate) {
    clauses.push('p.created_at <= @endDate');
    params.endDate = endDate;
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT p.*, i.name AS item_name, i.category, i.unit,
              s.name AS supplier_name, a.name AS account_name
       FROM inventory_purchases p
       JOIN inventory_items i ON i.id = p.inventory_item_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
       LEFT JOIN accounts a ON a.id = p.account_id
       ${where}
       ORDER BY p.id DESC
       LIMIT @limit`
    )
    .all(params);
}

function getReinvestmentSummary({ category = null, inventoryItemId = null } = {}) {
  const db = getDb();
  const clauses = ['is_active = 1'];
  const params = {};
  if (category && category !== 'All') {
    clauses.push('category = @category');
    params.category = category;
  }
  if (inventoryItemId) {
    clauses.push('id = @inventoryItemId');
    params.inventoryItemId = Number(inventoryItemId);
  }

  const items = db
    .prepare(
      `SELECT id, name, category, unit, current_qty, avg_cost, selling_price,
              total_purchased_qty, total_purchased_cost,
              total_sold_qty, total_sold_revenue, total_cogs, reinvested_amount,
              ROUND(current_qty * avg_cost, 2) AS remaining_value,
              ROUND(total_sold_revenue - total_cogs, 2) AS gross_profit,
              ROUND(total_purchased_cost - reinvested_amount, 2) AS initial_investment
       FROM inventory_items
       WHERE ${clauses.join(' AND ')}
       ORDER BY total_purchased_cost DESC, name ASC`
    )
    .all(params);

  const totals = items.reduce(
    (acc, it) => {
      acc.initialInvestment += Number(it.initial_investment) || 0;
      acc.totalPurchasedCost += Number(it.total_purchased_cost) || 0;
      acc.salesRevenue += Number(it.total_sold_revenue) || 0;
      acc.cogs += Number(it.total_cogs) || 0;
      acc.grossProfit += Number(it.gross_profit) || 0;
      acc.reinvestedAmount += Number(it.reinvested_amount) || 0;
      acc.remainingInventoryValue += Number(it.remaining_value) || 0;
      return acc;
    },
    {
      initialInvestment: 0,
      totalPurchasedCost: 0,
      salesRevenue: 0,
      cogs: 0,
      grossProfit: 0,
      reinvestedAmount: 0,
      remainingInventoryValue: 0,
    }
  );

  for (const k of Object.keys(totals)) totals[k] = +totals[k].toFixed(2);
  const accounts = db
    .prepare('SELECT id, name, type, is_petty, current_balance FROM accounts WHERE is_active = 1 ORDER BY is_default DESC, name ASC')
    .all();

  const funds = listReinvestmentFunds();
  const reservedFundsTotal = +funds.reduce((s, f) => s + Number(f.balance || 0), 0).toFixed(2);
  const reservedByAccount = {};
  funds.forEach((f) => {
    if (f.source_account_id) {
      reservedByAccount[f.source_account_id] = +((reservedByAccount[f.source_account_id] || 0) + Number(f.balance || 0)).toFixed(2);
    }
  });
  const totalCashAndBank = +accounts.filter((a) => !a.is_petty).reduce((s, a) => s + Number(a.current_balance || 0), 0).toFixed(2);
  const availableFunds = +(totalCashAndBank - reservedFundsTotal).toFixed(2);

  return { items, totals, accounts, funds, reservedFundsTotal, reservedByAccount, totalCashAndBank, availableFunds };
}

/**
 * Multi-item purchase invoice with support for Paid / Unpaid / Partially Paid,
 * optional Reinvestment Fund deduction (without duplicate cash/expense entry),
 * and idempotencyKey protection against accidental double submissions.
 */
function recordPurchaseBatch({
  supplierId = null,
  purchaseDate = null,
  invoiceNo = null,
  items = [],
  paymentStatus = 'paid', // 'paid' | 'unpaid' | 'partial'
  paidAmount = null,
  accountId = null,
  fundId = null,
  dueDate = null,
  notes = null,
  idempotencyKey = null,
}) {
  const db = getDb();
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Add at least one product to the purchase.');
  }

  const normalizedItems = items.map((row) => {
    const qty = +(Number(row.quantity) || 0).toFixed(4);
    const cost = +(Number(row.totalCost) || 0).toFixed(2);
    if (!row.inventoryItemId) throw new Error('Select a product for every row.');
    if (qty <= 0) throw new Error('Quantity must be greater than zero.');
    if (cost < 0) throw new Error('Total cost cannot be negative.');
    return {
      inventoryItemId: Number(row.inventoryItemId),
      quantity: qty,
      totalCost: cost,
      unitCost: +(cost / qty).toFixed(4),
      sellingPrice: row.sellingPrice != null && Number(row.sellingPrice) > 0 ? +(Number(row.sellingPrice)).toFixed(2) : null,
    };
  });

  const grandTotal = +normalizedItems.reduce((s, r) => s + r.totalCost, 0).toFixed(2);
  const statusNorm = ['paid', 'unpaid', 'partial'].includes(paymentStatus) ? paymentStatus : 'paid';
  let paidAmt = grandTotal;
  if (statusNorm === 'unpaid') paidAmt = 0;
  else if (statusNorm === 'partial') {
    paidAmt = +(Number(paidAmount) || 0).toFixed(2);
    if (paidAmt <= 0 || paidAmt >= grandTotal) {
      throw new Error('Partial payment must be greater than 0 and less than total purchase amount.');
    }
  }
  const remaining = +(grandTotal - paidAmt).toFixed(2);

  if (paidAmt > 0 && !accountId) throw new Error('Select a payment account.');
  if (remaining > 0.001 && !supplierId) throw new Error('Select a supplier for unpaid or partially paid purchases.');

  if (idempotencyKey) {
    const dup = db.prepare('SELECT id FROM account_transactions WHERE idempotency_key = ?').get(`purchase_batch:${idempotencyKey}`);
    if (dup) throw new Error('Duplicate purchase submission ignored.');
  }

  const pDate = purchaseDate || new Date().toISOString().slice(0, 10);
  const isReinvest = Boolean(fundId);
  const dbPayStatus = paidAmt >= grandTotal - 0.001 ? 'PAID' : paidAmt > 0 ? 'PARTIAL' : 'UNPAID';

  return db.transaction(() => {
    let fund = null;
    if (fundId) {
      if (paidAmt <= 0) {
        throw new Error('Reinvestment fund can only be used on paid or partially paid purchases.');
      }
      fund = db.prepare('SELECT * FROM reinvestment_funds WHERE id = ? AND is_active = 1').get(fundId);
      if (!fund) throw new Error('Selected reinvestment fund not found.');
      if (Number(fund.balance) < paidAmt - 0.001) {
        throw new Error(`Reinvestment fund "${fund.name}" only has Rs. ${fund.balance} reserved (need Rs. ${paidAmt}).`);
      }
    }

    const createdPurchases = [];
    for (const row of normalizedItems) {
      const item = db.prepare('SELECT * FROM inventory_items WHERE id = ?').get(row.inventoryItemId);
      if (!item) throw new Error(`Inventory item #${row.inventoryItemId} not found.`);

      const oldQty = Number(item.current_qty) || 0;
      const oldAvg = Number(item.avg_cost) || 0;
      const newQty = +(oldQty + row.quantity).toFixed(4);
      const newAvgCost = newQty > 0 ? +((oldQty * oldAvg + row.totalCost) / newQty).toFixed(4) : row.unitCost;

      db.prepare(
        `UPDATE inventory_items
         SET current_qty = @newQty,
             avg_cost = @newAvgCost,
             selling_price = COALESCE(@sellingPrice, selling_price),
             total_purchased_qty = total_purchased_qty + @qty,
             total_purchased_cost = total_purchased_cost + @cost,
             reinvested_amount = reinvested_amount + @reinvestAmt
         WHERE id = @id`
      ).run({
        id: row.inventoryItemId,
        newQty,
        newAvgCost,
        sellingPrice: row.sellingPrice,
        qty: row.quantity,
        cost: row.totalCost,
        reinvestAmt: isReinvest ? row.totalCost : 0,
      });

      const pInfo = db
        .prepare(
          `INSERT INTO inventory_purchases
            (inventory_item_id, supplier_id, quantity, total_cost, unit_cost, payment_mode, payment_status, paid_amount, account_id, fund_id, purchase_date, invoice_no, is_reinvestment, notes)
           VALUES
            (@inventoryItemId, @supplierId, @qty, @cost, @unitCost, @paymentMode, @paymentStatus, @paidAmount, @accountId, @fundId, @purchaseDate, @invoiceNo, @isReinvestment, @notes)`
        )
        .run({
          inventoryItemId: row.inventoryItemId,
          supplierId: supplierId || null,
          qty: row.quantity,
          cost: row.totalCost,
          unitCost: row.unitCost,
          paymentMode: paidAmt > 0 ? 'paid' : 'credit',
          paymentStatus: dbPayStatus,
          paidAmount: grandTotal > 0 ? +((row.totalCost / grandTotal) * paidAmt).toFixed(2) : 0,
          accountId: paidAmt > 0 ? accountId : null,
          fundId: fundId || null,
          purchaseDate: pDate,
          invoiceNo: invoiceNo ? String(invoiceNo).trim() : null,
          isReinvestment: isReinvest ? 1 : 0,
          notes: notes ? String(notes).trim() : null,
        });

      const purchaseId = pInfo.lastInsertRowid;
      createdPurchases.push(purchaseId);

      db.prepare(
        `INSERT INTO inventory_movements
          (inventory_item_id, movement_type, qty_change, qty_after, unit_cost, total_value, ref_type, ref_id, notes)
         VALUES
          (@inventoryItemId, 'purchase', @qty, @newQty, @unitCost, @cost, 'purchase', @purchaseId, @notes)`
      ).run({
        inventoryItemId: row.inventoryItemId,
        qty: row.quantity,
        newQty,
        unitCost: row.unitCost,
        cost: row.totalCost,
        purchaseId,
        notes: notes ? String(notes).trim() : invoiceNo ? `Invoice ${invoiceNo}` : `Purchase #${purchaseId}`,
      });
    }

    const firstPurchaseId = createdPurchases[0];

    if (paidAmt > 0) {
      applyAccountTransaction({
        accountId,
        txnType: 'inventory_purchase',
        amount: paidAmt,
        direction: 'out',
        refType: 'inventory_purchase',
        refId: firstPurchaseId,
        description: `Stock purchase${invoiceNo ? ` (${invoiceNo})` : ''}: ${normalizedItems.length} item(s)${dbPayStatus === 'PARTIAL' ? ` [Partial ${paidAmt}/${grandTotal}]` : ''}`,
        idempotencyKey: idempotencyKey ? `purchase_batch:${idempotencyKey}` : `purchase_batch:${firstPurchaseId}`,
      });
    }

    if (remaining > 0.001) {
      db.prepare(
        `INSERT INTO supplier_payables (supplier_id, purchase_id, total_amount, paid_amount, due_date, status, notes)
         VALUES (@supplierId, @purchaseId, @totalAmount, @paidAmount, @dueDate, @status, @notes)`
      ).run({
        supplierId,
        purchaseId: firstPurchaseId,
        totalAmount: grandTotal,
        paidAmount: paidAmt,
        dueDate: dueDate || null,
        status: paidAmt > 0 ? 'PARTIAL' : 'UNPAID',
        notes: notes ? String(notes).trim() : invoiceNo ? `Invoice ${invoiceNo}` : null,
      });
    }

    if (fund && paidAmt > 0) {
      const nextBal = Math.max(0, +(Number(fund.balance) - paidAmt).toFixed(2));
      db.prepare('UPDATE reinvestment_funds SET spent_total = spent_total + ?, balance = ? WHERE id = ?').run(
        paidAmt,
        nextBal,
        fund.id
      );
      db.prepare(
        `INSERT INTO reinvestment_fund_txns (fund_id, txn_type, amount, balance_after, ref_type, ref_id, notes)
         VALUES (?, 'spend', ?, ?, 'inventory_purchase', ?, ?)`
      ).run(fund.id, paidAmt, nextBal, firstPurchaseId, `Purchased stock${invoiceNo ? ` (${invoiceNo})` : ''}`);
    }

    logAudit({
      action: 'INVENTORY_PURCHASE_BATCH',
      entityType: 'inventory_purchase',
      entityId: firstPurchaseId,
      summary: `Recorded purchase of ${normalizedItems.length} item(s), total Rs. ${grandTotal}, paid Rs. ${paidAmt}, remaining Rs. ${remaining}`,
      details: { supplierId, invoiceNo, grandTotal, paidAmt, remaining, fundId, purchaseIds: createdPurchases },
    });

    return { purchaseIds: createdPurchases, grandTotal, paidAmount: paidAmt, remaining, status: dbPayStatus };
  })();
}

// ---------- REINVESTMENT FUNDS ----------
function listReinvestmentFunds() {
  const db = getDb();
  return db
    .prepare(
      `SELECT f.*, ii.name AS item_name
       FROM reinvestment_funds f
       LEFT JOIN inventory_items ii ON ii.id = f.inventory_item_id
       WHERE f.is_active = 1
       ORDER BY f.id DESC`
    )
    .all();
}

function createReinvestmentFund({ name, inventoryItemId = null, category = null, targetAmount = 0 }) {
  const db = getDb();
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Fund name is required.');
  const dupFund = db
    .prepare('SELECT id FROM reinvestment_funds WHERE is_active = 1 AND LOWER(TRIM(name)) = LOWER(?)')
    .get(cleanName);
  if (dupFund) throw new Error(`Budget "${cleanName}" already exists.`);
  const target = Math.max(0, +(Number(targetAmount) || 0).toFixed(2));
  const info = db
    .prepare(
      `INSERT INTO reinvestment_funds (name, inventory_item_id, category, target_amount)
       VALUES (@name, @inventoryItemId, @category, @targetAmount)`
    )
    .run({
      name: cleanName,
      inventoryItemId: inventoryItemId ? Number(inventoryItemId) : null,
      category: category ? String(category).trim() : null,
      targetAmount: target,
    });
  logAudit({
    action: 'REINVEST_FUND_CREATED',
    entityType: 'reinvestment_fund',
    entityId: info.lastInsertRowid,
    summary: `Created reinvestment fund "${cleanName}" (Target Rs. ${target})`,
  });
  return db.prepare('SELECT * FROM reinvestment_funds WHERE id = ?').get(info.lastInsertRowid);
}

function deleteReinvestmentFund(id) {
  const db = getDb();
  const fund = db.prepare('SELECT * FROM reinvestment_funds WHERE id = ? AND is_active = 1').get(id);
  if (!fund) throw new Error('Budget not found.');
  if (Number(fund.balance || 0) > 0.01) {
    throw new Error(`Take out remaining Rs. ${Number(fund.balance).toFixed(0)} before deleting "${fund.name}".`);
  }
  db.prepare('UPDATE reinvestment_funds SET is_active = 0 WHERE id = ?').run(id);
  logAudit({
    action: 'REINVEST_FUND_DELETED',
    entityType: 'reinvestment_fund',
    entityId: id,
    summary: `Deleted budget "${fund.name}"`,
  });
  return { deleted: true, id };
}

function allocateToFund({ fundId, amount, accountId = null, notes = '', idempotencyKey = null }) {
  const db = getDb();
  const amt = +(Number(amount) || 0).toFixed(2);
  if (amt <= 0) throw new Error('Allocation amount must be greater than zero.');
  return db.transaction(() => {
    if (idempotencyKey) {
      const dup = db.prepare('SELECT id FROM reinvestment_fund_txns WHERE idempotency_key = ?').get(`alloc:${idempotencyKey}`);
      if (dup) throw new Error('Duplicate allocation ignored.');
    }
    const fund = db.prepare('SELECT * FROM reinvestment_funds WHERE id = ? AND is_active = 1').get(fundId);
    if (!fund) throw new Error('Reinvestment fund not found.');

    const srcAcctId = accountId ? Number(accountId) : null;
    let srcAcct = null;
    if (srcAcctId) {
      srcAcct = db.prepare('SELECT * FROM accounts WHERE id = ? AND is_active = 1').get(srcAcctId);
      if (!srcAcct) throw new Error('Selected account not found.');
      if (srcAcct.is_petty) throw new Error('Cannot allocate budget from Petty Cash.');
      const acctReservedRow = db
        .prepare('SELECT COALESCE(SUM(balance), 0) AS r FROM reinvestment_funds WHERE is_active = 1 AND source_account_id = ?')
        .get(srcAcctId);
      const acctFree = +(Number(srcAcct.current_balance || 0) - Number(acctReservedRow?.r || 0)).toFixed(2);
      if (amt > acctFree + 0.001) {
        throw new Error(`Not enough free money in "${srcAcct.name}" (Free: Rs. ${Math.max(0, acctFree)}).`);
      }
    }

    const cashRow = db
      .prepare('SELECT COALESCE(SUM(current_balance), 0) AS total_cash FROM accounts WHERE is_active = 1 AND is_petty = 0')
      .get();
    const reservedRow = db
      .prepare('SELECT COALESCE(SUM(balance), 0) AS total_reserved FROM reinvestment_funds WHERE is_active = 1')
      .get();
    const availableFunds = +(Number(cashRow?.total_cash || 0) - Number(reservedRow?.total_reserved || 0)).toFixed(2);
    if (amt > availableFunds + 0.001) {
      throw new Error(`Cannot allocate Rs. ${amt}. Available unreserved Cash & Bank is Rs. ${Math.max(0, availableFunds)}.`);
    }

    const nextBal = +(Number(fund.balance) + amt).toFixed(2);
    db.prepare('UPDATE reinvestment_funds SET allocated_total = allocated_total + ?, balance = ?, source_account_id = COALESCE(?, source_account_id) WHERE id = ?').run(
      amt,
      nextBal,
      srcAcctId,
      fundId
    );
    db.prepare(
      `INSERT INTO reinvestment_fund_txns (fund_id, txn_type, amount, balance_after, account_id, notes, idempotency_key)
       VALUES (?, 'allocate', ?, ?, ?, ?, ?)`
    ).run(
      fundId,
      amt,
      nextBal,
      srcAcctId,
      notes ? String(notes).trim() : srcAcct ? `Set aside from ${srcAcct.name}` : 'Allocated to reinvestment fund',
      idempotencyKey ? `alloc:${idempotencyKey}` : null
    );
    logAudit({
      action: 'REINVEST_ALLOCATED',
      entityType: 'reinvestment_fund',
      entityId: fundId,
      summary: `Allocated Rs. ${amt} to "${fund.name}"${srcAcct ? ` from ${srcAcct.name}` : ''} (Reserved: Rs. ${nextBal})`,
    });
    return db.prepare('SELECT * FROM reinvestment_funds WHERE id = ?').get(fundId);
  })();
}

function transferBetweenFunds({ fromFundId, toFundId, amount, notes = '', idempotencyKey = null }) {
  const db = getDb();
  const amt = +(Number(amount) || 0).toFixed(2);
  if (amt <= 0) throw new Error('Transfer amount must be greater than zero.');
  if (Number(fromFundId) === Number(toFundId)) throw new Error('Source and destination funds must be different.');
  return db.transaction(() => {
    if (idempotencyKey) {
      const dup = db.prepare('SELECT id FROM reinvestment_fund_txns WHERE idempotency_key = ?').get(`xfer:${idempotencyKey}`);
      if (dup) throw new Error('Duplicate fund transfer ignored.');
    }
    const src = db.prepare('SELECT * FROM reinvestment_funds WHERE id = ? AND is_active = 1').get(fromFundId);
    const dst = db.prepare('SELECT * FROM reinvestment_funds WHERE id = ? AND is_active = 1').get(toFundId);
    if (!src || !dst) throw new Error('Fund not found.');
    if (Number(src.balance) < amt - 0.001) throw new Error(`Insufficient balance in "${src.name}".`);
    const srcNext = Math.max(0, +(Number(src.balance) - amt).toFixed(2));
    const dstNext = +(Number(dst.balance) + amt).toFixed(2);
    db.prepare('UPDATE reinvestment_funds SET allocated_total = MAX(0, allocated_total - ?), balance = ? WHERE id = ?').run(amt, srcNext, fromFundId);
    db.prepare('UPDATE reinvestment_funds SET allocated_total = allocated_total + ?, balance = ? WHERE id = ?').run(amt, dstNext, toFundId);
    db.prepare(
      `INSERT INTO reinvestment_fund_txns (fund_id, txn_type, amount, balance_after, related_fund_id, notes, idempotency_key)
       VALUES (?, 'transfer_out', ?, ?, ?, ?, ?)`
    ).run(fromFundId, amt, srcNext, toFundId, notes || `Transferred to ${dst.name}`, idempotencyKey ? `xfer:${idempotencyKey}` : null);
    db.prepare(
      `INSERT INTO reinvestment_fund_txns (fund_id, txn_type, amount, balance_after, related_fund_id, notes)
       VALUES (?, 'transfer_in', ?, ?, ?, ?)`
    ).run(toFundId, amt, dstNext, fromFundId, notes || `Transferred from ${src.name}`);
    logAudit({
      action: 'REINVEST_TRANSFER',
      entityType: 'reinvestment_fund',
      entityId: fromFundId,
      summary: `Transferred Rs. ${amt} from "${src.name}" to "${dst.name}"`,
    });
    return { from: srcNext, to: dstNext };
  })();
}

function releaseFromFund({ fundId, amount, notes = '', idempotencyKey = null }) {
  const db = getDb();
  const amt = +(Number(amount) || 0).toFixed(2);
  if (amt <= 0) throw new Error('Release amount must be greater than zero.');
  return db.transaction(() => {
    if (idempotencyKey) {
      const dup = db.prepare('SELECT id FROM reinvestment_fund_txns WHERE idempotency_key = ?').get(`rel:${idempotencyKey}`);
      if (dup) throw new Error('Duplicate release ignored.');
    }
    const fund = db.prepare('SELECT * FROM reinvestment_funds WHERE id = ? AND is_active = 1').get(fundId);
    if (!fund) throw new Error('Fund not found.');
    if (Number(fund.balance) < amt - 0.001) throw new Error(`Cannot release more than reserved balance (Rs. ${fund.balance}).`);
    const nextBal = Math.max(0, +(Number(fund.balance) - amt).toFixed(2));
    db.prepare('UPDATE reinvestment_funds SET released_total = released_total + ?, balance = ? WHERE id = ?').run(amt, nextBal, fundId);
    db.prepare(
      `INSERT INTO reinvestment_fund_txns (fund_id, txn_type, amount, balance_after, notes, idempotency_key)
       VALUES (?, 'release', ?, ?, ?, ?)`
    ).run(fundId, amt, nextBal, notes || 'Released back to available funds', idempotencyKey ? `rel:${idempotencyKey}` : null);
    logAudit({
      action: 'REINVEST_RELEASED',
      entityType: 'reinvestment_fund',
      entityId: fundId,
      summary: `Released Rs. ${amt} from "${fund.name}" back to available funds`,
    });
    return db.prepare('SELECT * FROM reinvestment_funds WHERE id = ?').get(fundId);
  })();
}

function listFundTxns({ fundId = null, limit = 100 } = {}) {
  const db = getDb();
  const params = { limit: Math.min(Math.max(Number(limit) || 100, 1), 500) };
  const where = fundId ? 'WHERE t.fund_id = @fundId' : '';
  if (fundId) params.fundId = Number(fundId);
  return db
    .prepare(
      `SELECT t.*, f.name AS fund_name, rf.name AS related_fund_name
       FROM reinvestment_fund_txns t
       JOIN reinvestment_funds f ON f.id = t.fund_id
       LEFT JOIN reinvestment_funds rf ON rf.id = t.related_fund_id
       ${where}
       ORDER BY t.id DESC
       LIMIT @limit`
    )
    .all(params);
}

module.exports = {
  listInventoryItems,
  listInventoryCategories,
  addInventoryCategory,
  renameInventoryCategory,
  deleteInventoryCategory,
  getInventoryItem,
  createInventoryItem,
  updateInventoryItem,
  deleteInventoryItem,
  recordPurchase,
  recordPurchaseBatch,
  adjustStock,
  deductInventoryForOrder,
  reverseInventoryForVoidOrder,
  setMenuInventoryLink,
  listMenuInventoryLinks,
  listMovements,
  listPurchases,
  getReinvestmentSummary,
  listReinvestmentFunds,
  createReinvestmentFund,
  deleteReinvestmentFund,
  allocateToFund,
  transferBetweenFunds,
  releaseFromFund,
  listFundTxns,
};
