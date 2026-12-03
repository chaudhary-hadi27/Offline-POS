'use strict';

const { getDb } = require('../db');
const { applyAccountTransaction } = require('./accounts');
const { logAudit } = require('./audit');

function listSuppliers() {
  const db = getDb();
  return db
    .prepare(
      `SELECT s.*,
              COALESCE((SELECT SUM(total_amount - paid_amount) FROM supplier_payables sp WHERE sp.supplier_id = s.id AND sp.status != 'PAID'), 0) AS outstanding_balance
       FROM suppliers s
       WHERE s.is_active = 1
       ORDER BY s.name ASC`
    )
    .all();
}

function createSupplier({ name, phone = null, notes = null }) {
  const db = getDb();
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Supplier name is required.');
  const dupSup = db.prepare('SELECT id FROM suppliers WHERE is_active = 1 AND LOWER(TRIM(name)) = LOWER(?)').get(cleanName);
  if (dupSup) throw new Error(`Supplier "${cleanName}" already exists.`);

  const info = db
    .prepare('INSERT INTO suppliers (name, phone, notes) VALUES (@name, @phone, @notes)')
    .run({
      name: cleanName,
      phone: phone ? String(phone).trim() : null,
      notes: notes ? String(notes).trim() : null,
    });

  logAudit({
    action: 'SUPPLIER_CREATED',
    entityType: 'supplier',
    entityId: info.lastInsertRowid,
    summary: `Added supplier "${cleanName}"`,
  });

  return db.prepare('SELECT *, 0 AS outstanding_balance FROM suppliers WHERE id = ?').get(info.lastInsertRowid);
}

function listPayables({ supplierId = null, status = null } = {}) {
  const db = getDb();
  const clauses = [];
  const params = {};

  if (supplierId) {
    clauses.push('sp.supplier_id = @supplierId');
    params.supplierId = Number(supplierId);
  }
  if (status && status !== 'ALL') {
    if (status === 'OPEN') clauses.push("sp.status IN ('UNPAID', 'PARTIAL')");
    else {
      clauses.push('sp.status = @status');
      params.status = status;
    }
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT sp.*,
              s.name AS supplier_name,
              s.phone AS supplier_phone,
              ROUND(sp.total_amount - sp.paid_amount, 2) AS remaining_amount,
              ii.name AS item_name,
              ip.quantity AS purchase_qty
       FROM supplier_payables sp
       JOIN suppliers s ON s.id = sp.supplier_id
       LEFT JOIN inventory_purchases ip ON ip.id = sp.purchase_id
       LEFT JOIN inventory_items ii ON ii.id = ip.inventory_item_id
       ${where}
       ORDER BY CASE WHEN sp.status = 'PAID' THEN 1 ELSE 0 END ASC, sp.id DESC`
    )
    .all(params);
}

/**
 * Pay part or all of a supplier payable from a selected cash/bank/wallet account.
 * Reduces payable balance and selected account balance WITHOUT recording an expense.
 */
function paySupplierPayable({ payableId, accountId, amount, notes = null }) {
  const db = getDb();
  const amt = +(Number(amount) || 0).toFixed(2);
  if (amt <= 0) throw new Error('Payment amount must be greater than zero.');
  if (!accountId) throw new Error('Select a payment account.');

  return db.transaction(() => {
    const payable = db.prepare('SELECT * FROM supplier_payables WHERE id = ?').get(payableId);
    if (!payable) throw new Error('Payable record not found.');
    const remaining = +(Number(payable.total_amount) - Number(payable.paid_amount)).toFixed(2);
    if (remaining <= 0) throw new Error('This payable is already fully paid.');
    if (amt > remaining) {
      throw new Error(`Payment amount (Rs. ${amt}) exceeds remaining payable (Rs. ${remaining}).`);
    }

    const newPaid = +(Number(payable.paid_amount) + amt).toFixed(2);
    const newStatus = newPaid >= Number(payable.total_amount) ? 'PAID' : 'PARTIAL';

    db.prepare('UPDATE supplier_payables SET paid_amount = @newPaid, status = @newStatus WHERE id = @id').run({
      id: payableId,
      newPaid,
      newStatus,
    });

    const payInfo = db
      .prepare(
        `INSERT INTO supplier_payments (payable_id, supplier_id, account_id, amount, notes)
         VALUES (@payableId, @supplierId, @accountId, @amount, @notes)`
      )
      .run({
        payableId,
        supplierId: payable.supplier_id,
        accountId,
        amount: amt,
        notes: notes ? String(notes).trim() : null,
      });

    const paymentId = payInfo.lastInsertRowid;
    const supplier = db.prepare('SELECT name FROM suppliers WHERE id = ?').get(payable.supplier_id);

    applyAccountTransaction({
      accountId,
      txnType: 'supplier_payment',
      amount: amt,
      direction: 'out',
      refType: 'supplier_payment',
      refId: paymentId,
      description: `Supplier payment to ${supplier?.name || 'Supplier'} (Payable #${payableId})`,
      idempotencyKey: `supplier_payment:${paymentId}`,
    });

    logAudit({
      action: 'SUPPLIER_PAYMENT',
      entityType: 'supplier_payable',
      entityId: payableId,
      summary: `Paid Rs. ${amt} to ${supplier?.name || 'Supplier'} on Payable #${payableId} (remaining Rs. ${+(Number(payable.total_amount) - newPaid).toFixed(2)})`,
      details: { payableId, supplierId: payable.supplier_id, accountId, amount: amt, newStatus },
    });

    return {
      payment: db.prepare('SELECT * FROM supplier_payments WHERE id = ?').get(paymentId),
      payable: db.prepare('SELECT * FROM supplier_payables WHERE id = ?').get(payableId),
    };
  })();
}

function listSupplierPayments({ supplierId = null, payableId = null, limit = 200 } = {}) {
  const db = getDb();
  const clauses = [];
  const params = { limit: Math.min(Math.max(Number(limit) || 200, 1), 1000) };

  if (supplierId) {
    clauses.push('p.supplier_id = @supplierId');
    params.supplierId = Number(supplierId);
  }
  if (payableId) {
    clauses.push('p.payable_id = @payableId');
    params.payableId = Number(payableId);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT p.*, s.name AS supplier_name, a.name AS account_name
       FROM supplier_payments p
       JOIN suppliers s ON s.id = p.supplier_id
       JOIN accounts a ON a.id = p.account_id
       ${where}
       ORDER BY p.id DESC
       LIMIT @limit`
    )
    .all(params);
}

function getSupplierLedger(supplierId) {
  const db = getDb();
  const sup = db
    .prepare(
      `SELECT s.*,
              COALESCE((SELECT SUM(total_amount - paid_amount) FROM supplier_payables sp WHERE sp.supplier_id = s.id AND sp.status != 'PAID'), 0) AS outstanding_balance
       FROM suppliers s WHERE s.id = ?`
    )
    .get(supplierId);
  if (!sup) throw new Error('Supplier not found.');

  const purchases = db
    .prepare(
      `SELECT ip.*, ii.name AS item_name, ii.unit
       FROM inventory_purchases ip
       JOIN inventory_items ii ON ii.id = ip.inventory_item_id
       WHERE ip.supplier_id = ?
       ORDER BY ip.id DESC`
    )
    .all(supplierId);

  const payables = listPayables({ supplierId, status: 'ALL' });
  const payments = listSupplierPayments({ supplierId, limit: 200 });
  const returns = db
    .prepare(
      `SELECT sr.*, ii.name AS item_name, ii.unit, a.name AS account_name
       FROM supplier_returns sr
       JOIN inventory_items ii ON ii.id = sr.inventory_item_id
       LEFT JOIN accounts a ON a.id = sr.account_id
       WHERE sr.supplier_id = ?
       ORDER BY sr.id DESC`
    )
    .all(supplierId);

  const totalPurchases = +purchases.reduce((s, p) => s + Number(p.total_cost || 0), 0).toFixed(2);
  const totalPayments = +payments.reduce((s, p) => s + Number(p.amount || 0), 0).toFixed(2);
  const totalReturns = +returns.reduce((s, r) => s + Number(r.refund_amount || 0), 0).toFixed(2);

  return {
    supplier: sup,
    totalPurchases,
    totalPayments,
    totalReturns,
    outstandingBalance: +Number(sup.outstanding_balance || 0).toFixed(2),
    advanceBalance: +Number(sup.advance_balance || 0).toFixed(2),
    purchases,
    payables,
    payments,
    returns,
  };
}

function recordSupplierAdvance({ supplierId, accountId, amount, notes = '' }) {
  const db = getDb();
  const amt = +(Number(amount) || 0).toFixed(2);
  if (amt <= 0) throw new Error('Advance amount must be greater than zero.');
  if (!accountId) throw new Error('Select a payment account.');

  return db.transaction(() => {
    const sup = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(supplierId);
    if (!sup) throw new Error('Supplier not found.');

    db.prepare('UPDATE suppliers SET advance_balance = advance_balance + ? WHERE id = ?').run(amt, supplierId);

    applyAccountTransaction({
      accountId,
      txnType: 'supplier_payment',
      amount: amt,
      direction: 'out',
      refType: 'supplier_advance',
      refId: supplierId,
      description: `Advance paid to ${sup.name}${notes ? ` — ${notes}` : ''}`,
    });

    logAudit({
      action: 'SUPPLIER_ADVANCE',
      entityType: 'supplier',
      entityId: supplierId,
      summary: `Recorded Rs. ${amt} advance to ${sup.name}`,
      details: { supplierId, accountId, amount: amt, notes },
    });

    return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(supplierId);
  })();
}

function returnToSupplier({
  supplierId,
  inventoryItemId,
  quantity,
  refundAmount,
  refundMode = 'payable',
  accountId = null,
  notes = '',
}) {
  const db = getDb();
  const qty = +(Number(quantity) || 0).toFixed(4);
  const refund = +(Number(refundAmount) || 0).toFixed(2);
  if (qty <= 0) throw new Error('Return quantity must be greater than zero.');
  if (refund < 0) throw new Error('Refund amount cannot be negative.');
  if (refundMode === 'cash' && refund > 0 && !accountId) {
    throw new Error('Select an account to receive cash refund.');
  }

  return db.transaction(() => {
    const sup = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(supplierId);
    if (!sup) throw new Error('Supplier not found.');
    const item = db.prepare('SELECT * FROM inventory_items WHERE id = ?').get(inventoryItemId);
    if (!item) throw new Error('Inventory item not found.');
    if (Number(item.current_qty) < qty) {
      throw new Error(`Cannot return ${qty} ${item.unit}; only ${item.current_qty} in stock.`);
    }

    const newQty = +(Number(item.current_qty) - qty).toFixed(4);
    db.prepare('UPDATE inventory_items SET current_qty = ? WHERE id = ?').run(newQty, inventoryItemId);

    const retInfo = db
      .prepare(
        `INSERT INTO supplier_returns (supplier_id, inventory_item_id, quantity, refund_amount, refund_mode, account_id, notes)
         VALUES (@supplierId, @inventoryItemId, @qty, @refund, @refundMode, @accountId, @notes)`
      )
      .run({
        supplierId,
        inventoryItemId,
        qty,
        refund,
        refundMode,
        accountId: refundMode === 'cash' ? accountId : null,
        notes: notes ? String(notes).trim() : null,
      });
    const returnId = retInfo.lastInsertRowid;

    db.prepare(
      `INSERT INTO inventory_movements
        (inventory_item_id, movement_type, qty_change, qty_after, unit_cost, total_value, ref_type, ref_id, notes)
       VALUES (?, 'adjustment', ?, ?, ?, ?, 'supplier_return', ?, ?)`
    ).run(
      inventoryItemId,
      -qty,
      newQty,
      Number(item.avg_cost || 0),
      +(qty * Number(item.avg_cost || 0)).toFixed(2),
      returnId,
      `Returned to ${sup.name}${notes ? ` — ${notes}` : ''}`
    );

    if (refund > 0) {
      if (refundMode === 'cash') {
        applyAccountTransaction({
          accountId,
          txnType: 'cash_in',
          amount: refund,
          direction: 'in',
          refType: 'supplier_return',
          refId: returnId,
          description: `Refund from ${sup.name} for returned ${item.name}`,
          idempotencyKey: `supplier_return:${returnId}`,
        });
      } else if (refundMode === 'payable') {
        let left = refund;
        const openPayables = db
          .prepare("SELECT * FROM supplier_payables WHERE supplier_id = ? AND status != 'PAID' ORDER BY id ASC")
          .all(supplierId);
        for (const p of openPayables) {
          if (left <= 0.001) break;
          const rem = +(Number(p.total_amount) - Number(p.paid_amount)).toFixed(2);
          const applyAmt = Math.min(left, rem);
          const newPaid = +(Number(p.paid_amount) + applyAmt).toFixed(2);
          const newStatus = newPaid >= Number(p.total_amount) - 0.001 ? 'PAID' : 'PARTIAL';
          db.prepare('UPDATE supplier_payables SET paid_amount = ?, status = ? WHERE id = ?').run(newPaid, newStatus, p.id);
          left = +(left - applyAmt).toFixed(2);
        }
        if (left > 0.001) {
          db.prepare('UPDATE suppliers SET advance_balance = advance_balance + ? WHERE id = ?').run(left, supplierId);
        }
      } else if (refundMode === 'advance') {
        db.prepare('UPDATE suppliers SET advance_balance = advance_balance + ? WHERE id = ?').run(refund, supplierId);
      }
    }

    logAudit({
      action: 'SUPPLIER_RETURN',
      entityType: 'supplier',
      entityId: supplierId,
      summary: `Returned ${qty} ${item.unit} of ${item.name} to ${sup.name} (Rs. ${refund} ${refundMode})`,
      details: { supplierId, inventoryItemId, qty, refund, refundMode, notes },
    });

    return db.prepare('SELECT * FROM supplier_returns WHERE id = ?').get(returnId);
  })();
}

function deleteSupplier(id, { forceArchive = false } = {}) {
  const db = getDb();
  const sup = listSuppliers().find((s) => Number(s.id) === Number(id));
  if (!sup) throw new Error('Supplier not found.');
  if (Number(sup.outstanding_balance || 0) > 0.01 && !forceArchive) {
    throw new Error(`Pay remaining Rs. ${Number(sup.outstanding_balance).toFixed(0)} to "${sup.name}" before deleting.`);
  }
  db.prepare('UPDATE suppliers SET is_active = 0 WHERE id = ?').run(id);
  logAudit({
    action: 'SUPPLIER_DELETED',
    entityType: 'supplier',
    entityId: id,
    summary: `Archived supplier "${sup.name}"${forceArchive && Number(sup.outstanding_balance || 0) > 0 ? ` (Khata Rs. ${sup.outstanding_balance} kept in Who We Owe)` : ''}`,
  });
  return { deleted: true, id };
}

module.exports = {
  listSuppliers,
  createSupplier,
  deleteSupplier,
  listPayables,
  paySupplierPayable,
  listSupplierPayments,
  getSupplierLedger,
  recordSupplierAdvance,
  returnToSupplier,
};
