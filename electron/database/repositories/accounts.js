'use strict';

const { getDb } = require('../db');
const { logAudit } = require('./audit');

const ACCOUNT_TYPES = ['cash', 'bank', 'wallet'];

function listAccounts({ includeInactive = false } = {}) {
  const db = getDb();
  const where = includeInactive ? '' : 'WHERE is_active = 1';
  return db
    .prepare(
      `SELECT id, name, type, opening_balance, current_balance, is_default, is_petty, is_active, created_at
       FROM accounts
       ${where}
       ORDER BY is_default DESC, is_petty ASC, type ASC, name ASC`
    )
    .all();
}

function getAccountById(id) {
  const db = getDb();
  return db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) || null;
}

function getDefaultAccount() {
  const db = getDb();
  return (
    db.prepare('SELECT * FROM accounts WHERE is_default = 1 AND is_active = 1 AND is_petty = 0 LIMIT 1').get() ||
    db.prepare("SELECT * FROM accounts WHERE type = 'cash' AND is_active = 1 AND is_petty = 0 ORDER BY id ASC LIMIT 1").get() ||
    db.prepare('SELECT * FROM accounts WHERE is_active = 1 AND is_petty = 0 ORDER BY id ASC LIMIT 1').get() ||
    null
  );
}

function createAccount({ name, type, openingBalance = 0, isPetty = false }) {
  const db = getDb();
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Account name is required.');
  const dupAcct = db
    .prepare('SELECT id FROM accounts WHERE is_active = 1 AND LOWER(TRIM(name)) = LOWER(?)')
    .get(cleanName);
  if (dupAcct) throw new Error(`Account "${cleanName}" already exists.`);
  if (!ACCOUNT_TYPES.includes(type)) throw new Error('Invalid account type.');
  const pettyFlag = type === 'cash' && isPetty ? 1 : 0;
  const opening = +(Number(openingBalance) || 0).toFixed(2);
  if (opening < 0) throw new Error('Opening balance cannot be negative.');

  const run = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO accounts (name, type, opening_balance, current_balance, is_default, is_petty)
         VALUES (@name, @type, @opening, @opening, 0, @pettyFlag)`
      )
      .run({ name: cleanName, type, opening, pettyFlag });
    const accountId = info.lastInsertRowid;

    if (opening > 0) {
      db.prepare(
        `INSERT INTO account_transactions (account_id, txn_type, amount, direction, balance_after, ref_type, ref_id, description)
         VALUES (@accountId, 'opening_adjustment', @amount, 'in', @balanceAfter, 'account', @accountId, 'Opening balance')`
      ).run({ accountId, amount: opening, balanceAfter: opening });
    }

    logAudit({
      action: 'ACCOUNT_CREATED',
      entityType: 'account',
      entityId: accountId,
      summary: `Created ${type} account "${cleanName}" with opening balance Rs. ${opening}`,
      details: { name: cleanName, type, openingBalance: opening },
    });

    return getAccountById(accountId);
  });

  return run();
}

/**
 * Atomically apply a debit ('out') or credit ('in') to an account and
 * insert an immutable account_transactions row.
 * If idempotencyKey is provided and already exists, returns the existing
 * transaction without modifying the balance (prevents duplicate deductions).
 * Must be called inside an existing transaction or standalone.
 */
function applyAccountTransaction({
  accountId,
  txnType,
  amount,
  direction,
  relatedAccountId = null,
  refType = null,
  refId = null,
  description = null,
  idempotencyKey = null,
}) {
  const db = getDb();
  const amt = +Number(amount).toFixed(2);
  if (!Number.isFinite(amt) || amt < 0) {
    throw new Error('Transaction amount must be a non-negative number.');
  }
  if (amt === 0) return null;

  if (idempotencyKey) {
    const existing = db.prepare('SELECT * FROM account_transactions WHERE idempotency_key = ?').get(idempotencyKey);
    if (existing) return existing;
  }

  const acct = db.prepare('SELECT * FROM accounts WHERE id = ? AND is_active = 1').get(accountId);
  if (!acct) throw new Error('Selected payment account not found or inactive.');

  const delta = direction === 'in' ? amt : -amt;
  const newBalance = +(Number(acct.current_balance) + delta).toFixed(2);

  db.prepare('UPDATE accounts SET current_balance = ? WHERE id = ?').run(newBalance, accountId);

  const info = db
    .prepare(
      `INSERT INTO account_transactions
        (account_id, txn_type, amount, direction, balance_after, related_account_id, ref_type, ref_id, description, idempotency_key)
       VALUES
        (@accountId, @txnType, @amount, @direction, @balanceAfter, @relatedAccountId, @refType, @refId, @description, @idempotencyKey)`
    )
    .run({
      accountId,
      txnType,
      amount: amt,
      direction,
      balanceAfter: newBalance,
      relatedAccountId,
      refType,
      refId,
      description: description ? String(description).trim() : null,
      idempotencyKey,
    });

  return db.prepare('SELECT * FROM account_transactions WHERE id = ?').get(info.lastInsertRowid);
}

function recordCashIn({ accountId, amount, description }) {
  const db = getDb();
  const amt = +Number(amount).toFixed(2);
  if (!Number.isFinite(amt) || amt <= 0) throw new Error('Amount must be greater than zero.');

  return db.transaction(() => {
    const txn = applyAccountTransaction({
      accountId,
      txnType: 'cash_in',
      amount: amt,
      direction: 'in',
      refType: 'manual',
      description: description || 'Cash received',
    });
    const acct = getAccountById(accountId);
    logAudit({
      action: 'CASH_IN',
      entityType: 'account_transaction',
      entityId: txn.id,
      summary: `Cash In Rs. ${amt} to ${acct.name}${description ? ` — ${description}` : ''}`,
      details: { accountId, amount: amt, description },
    });
    return { transaction: txn, account: acct };
  })();
}

function recordCashOut({ accountId, amount, description }) {
  const db = getDb();
  const amt = +Number(amount).toFixed(2);
  if (!Number.isFinite(amt) || amt <= 0) throw new Error('Amount must be greater than zero.');

  return db.transaction(() => {
    const preAcct = getAccountById(accountId);
    if (!preAcct) throw new Error('Account not found.');
    if (amt > Number(preAcct.current_balance || 0) + 0.001) {
      throw new Error(`Not enough money in "${preAcct.name}" (Available: Rs. ${Number(preAcct.current_balance || 0)}).`);
    }
    const txn = applyAccountTransaction({
      accountId,
      txnType: 'cash_out',
      amount: amt,
      direction: 'out',
      refType: 'manual',
      description: description || 'Cash paid',
    });
    const acct = getAccountById(accountId);
    logAudit({
      action: 'CASH_OUT',
      entityType: 'account_transaction',
      entityId: txn.id,
      summary: `Cash Out Rs. ${amt} from ${acct.name}${description ? ` — ${description}` : ''}`,
      details: { accountId, amount: amt, description },
    });
    return { transaction: txn, account: acct };
  })();
}

function transferBetweenAccounts({ fromAccountId, toAccountId, amount, description }) {
  const db = getDb();
  if (Number(fromAccountId) === Number(toAccountId)) {
    throw new Error('Source and destination accounts must be different.');
  }
  const amt = +Number(amount).toFixed(2);
  if (!Number.isFinite(amt) || amt <= 0) throw new Error('Transfer amount must be greater than zero.');

  return db.transaction(() => {
    const fromAcct = getAccountById(fromAccountId);
    const toAcct = getAccountById(toAccountId);
    if (!fromAcct || !toAcct) throw new Error('Account not found.');
    if (amt > Number(fromAcct.current_balance || 0) + 0.001) {
      throw new Error(`Not enough money in "${fromAcct.name}" (Available: Rs. ${Number(fromAcct.current_balance || 0)}).`);
    }

    const desc = description ? String(description).trim() : `Transfer: ${fromAcct.name} -> ${toAcct.name}`;
    const outTxn = applyAccountTransaction({
      accountId: fromAccountId,
      txnType: 'transfer_out',
      amount: amt,
      direction: 'out',
      relatedAccountId: toAccountId,
      refType: 'transfer',
      description: desc,
    });
    const inTxn = applyAccountTransaction({
      accountId: toAccountId,
      txnType: 'transfer_in',
      amount: amt,
      direction: 'in',
      relatedAccountId: fromAccountId,
      refType: 'transfer',
      refId: outTxn.id,
      description: desc,
    });

    logAudit({
      action: 'ACCOUNT_TRANSFER',
      entityType: 'account_transaction',
      entityId: outTxn.id,
      summary: `Transferred Rs. ${amt} from ${fromAcct.name} to ${toAcct.name}`,
      details: { fromAccountId, toAccountId, amount: amt, description: desc },
    });

    return { outTxn, inTxn };
  })();
}

function listAccountTransactions({ accountId = null, startDate = null, endDate = null, txnType = null, limit = 200 } = {}) {
  const db = getDb();
  const clauses = [];
  const params = { limit: Math.min(Math.max(Number(limit) || 200, 1), 1000) };

  if (accountId) {
    clauses.push('t.account_id = @accountId');
    params.accountId = Number(accountId);
  }
  if (startDate) {
    clauses.push('t.created_at >= @startDate');
    params.startDate = startDate;
  }
  if (endDate) {
    clauses.push('t.created_at <= @endDate');
    params.endDate = endDate;
  }
  if (txnType) {
    clauses.push('t.txn_type = @txnType');
    params.txnType = txnType;
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT t.*, a.name AS account_name, a.type AS account_type, ra.name AS related_account_name
       FROM account_transactions t
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN accounts ra ON ra.id = t.related_account_id
       ${where}
       ORDER BY t.id DESC
       LIMIT @limit`
    )
    .all(params);
}

function renameAccount({ id, name }) {
  const db = getDb();
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Account name is required.');
  const acct = getAccountById(id);
  if (!acct || !acct.is_active) throw new Error('Account not found.');
  db.prepare('UPDATE accounts SET name = ? WHERE id = ?').run(cleanName, id);
  logAudit({
    action: 'ACCOUNT_RENAMED',
    entityType: 'account',
    entityId: id,
    summary: `Renamed account "${acct.name}" to "${cleanName}"`,
    details: { oldName: acct.name, newName: cleanName },
  });
  return getAccountById(id);
}

function setDefaultAccount({ id }) {
  const db = getDb();
  const acct = getAccountById(id);
  if (!acct || !acct.is_active || acct.is_petty) throw new Error('Account not found.');
  db.transaction(() => {
    db.prepare('UPDATE accounts SET is_default = 0').run();
    db.prepare('UPDATE accounts SET is_default = 1 WHERE id = ?').run(id);
  })();
  logAudit({ action: 'ACCOUNT_DEFAULT_SET', entityType: 'account', entityId: id, summary: `Default account: "${acct.name}"`, details: {} });
  return getAccountById(id);
}

/** Hide an account from the app. Orders keep pointing to it, so nothing is ever deleted. */
function archiveAccount({ id }) {
  const db = getDb();
  const acct = getAccountById(id);
  if (!acct || !acct.is_active) throw new Error('Account not found.');
  if (acct.is_petty) throw new Error('This account is used for petty cash and cannot be removed.');
  if (acct.is_default) throw new Error('Make another account the default first, then remove this one.');
  const cashLeft = db.prepare(`SELECT COUNT(*) AS n FROM accounts WHERE is_active = 1 AND is_petty = 0 AND type = 'cash' AND id <> ?`).get(id).n;
  if (acct.type === 'cash' && cashLeft === 0) throw new Error('Keep at least one cash account.');
  db.prepare('UPDATE accounts SET is_active = 0, is_default = 0 WHERE id = ?').run(id);
  logAudit({ action: 'ACCOUNT_ARCHIVED', entityType: 'account', entityId: id, summary: `Removed account "${acct.name}"`, details: {} });
  return { ok: true };
}

function deleteAccount({ id, mode = 'transfer', transferToAccountId = null, splits = [] }) {
  const db = getDb();
  const acct = getAccountById(id);
  if (!acct || !acct.is_active) throw new Error('Account not found.');
  if (acct.is_default) throw new Error('Default Cash in Hand account cannot be deleted.');

  return db.transaction(() => {
    const bal = +(Number(acct.current_balance) || 0).toFixed(2);
    if (Math.abs(bal) > 0.001) {
      if (mode === 'transfer') {
        if (!transferToAccountId || Number(transferToAccountId) === Number(id)) {
          throw new Error('Select another account to transfer the remaining balance to.');
        }
        const target = getAccountById(transferToAccountId);
        if (!target || !target.is_active) throw new Error('Destination account not found.');
        if (bal > 0) {
          transferBetweenAccounts({
            fromAccountId: id,
            toAccountId: transferToAccountId,
            amount: bal,
            description: `Balance moved before deleting "${acct.name}"`,
          });
        } else {
          transferBetweenAccounts({
            fromAccountId: transferToAccountId,
            toAccountId: id,
            amount: Math.abs(bal),
            description: `Balance settled before deleting "${acct.name}"`,
          });
        }
      } else if (mode === 'split') {
        // Balance divided across several accounts, e.g. 3000 -> Bank + 2000 -> Wallet.
        // Must add up to the full balance so no money silently disappears.
        if (bal < 0) throw new Error('A negative balance cannot be split. Move it to one account instead.');
        const parts = (Array.isArray(splits) ? splits : [])
          .map((x) => ({ accountId: Number(x.accountId), amount: +(Number(x.amount) || 0).toFixed(2) }))
          .filter((x) => x.amount > 0);
        if (parts.length === 0) throw new Error('Enter an amount for at least one account.');
        const sum = +parts.reduce((t, x) => t + x.amount, 0).toFixed(2);
        if (Math.abs(sum - bal) > 0.01) {
          throw new Error(`Split must add up to Rs. ${bal} (currently Rs. ${sum}).`);
        }
        for (const part of parts) {
          if (part.accountId === Number(id)) throw new Error('Cannot split into the account being deleted.');
          const target = getAccountById(part.accountId);
          if (!target || !target.is_active) throw new Error('Destination account not found.');
          transferBetweenAccounts({
            fromAccountId: id,
            toAccountId: part.accountId,
            amount: part.amount,
            description: `Balance moved before deleting "${acct.name}"`,
          });
        }
      } else if (mode === 'writeoff') {
        applyAccountTransaction({
          accountId: id,
          txnType: 'opening_adjustment',
          amount: Math.abs(bal),
          direction: bal > 0 ? 'out' : 'in',
          refType: 'account_delete',
          refId: id,
          description: `Balance cleared on deleting "${acct.name}"`,
        });
      } else {
        throw new Error('Choose how to handle the remaining balance before deleting.');
      }
    }

    db.prepare('UPDATE accounts SET is_active = 0 WHERE id = ?').run(id);
    logAudit({
      action: 'ACCOUNT_DELETED',
      entityType: 'account',
      entityId: id,
      summary: `Deleted account "${acct.name}" (previous balance Rs. ${bal}, mode: ${mode})`,
      details: { name: acct.name, previousBalance: bal, mode, transferToAccountId, splits: mode === 'split' ? splits : undefined },
    });
    return { deleted: true, id };
  })();
}

function recordCashReconciliation({ accountId, countedCash, reason = '', notes = '', adjustBalance = false }) {
  const db = getDb();
  const acct = getAccountById(accountId);
  if (!acct || !acct.is_active) throw new Error('Account not found.');
  const counted = +(Number(countedCash) || 0).toFixed(2);
  if (counted < 0) throw new Error('Counted cash cannot be negative.');
  const expected = +(Number(acct.current_balance) || 0).toFixed(2);
  const diff = +(counted - expected).toFixed(2);

  return db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO cash_reconciliations (account_id, expected_cash, counted_cash, difference, reason, notes)
         VALUES (@accountId, @expected, @counted, @diff, @reason, @notes)`
      )
      .run({
        accountId: acct.id,
        expected,
        counted,
        diff,
        reason: reason ? String(reason).trim() : null,
        notes: notes ? String(notes).trim() : null,
      });

    if (adjustBalance && Math.abs(diff) > 0.001) {
      applyAccountTransaction({
        accountId: acct.id,
        txnType: 'opening_adjustment',
        amount: Math.abs(diff),
        direction: diff > 0 ? 'in' : 'out',
        refType: 'cash_reconciliation',
        refId: info.lastInsertRowid,
        description: `Cash reconciliation adjustment (${diff > 0 ? 'Excess' : 'Shortage'}${reason ? `: ${reason}` : ''})`,
      });
    }

    logAudit({
      action: 'CASH_RECONCILIATION',
      entityType: 'account',
      entityId: acct.id,
      summary: `Cash reconciliation on "${acct.name}": Expected Rs. ${expected}, Counted Rs. ${counted}, Diff Rs. ${diff}${reason ? ` (${reason})` : ''}`,
      details: { accountId: acct.id, expected, counted, diff, reason, notes, adjustBalance },
    });

    return db
      .prepare(
        `SELECT cr.*, a.name AS account_name
         FROM cash_reconciliations cr
         JOIN accounts a ON a.id = cr.account_id
         WHERE cr.id = ?`
      )
      .get(info.lastInsertRowid);
  })();
}

function listCashReconciliations({ accountId = null, limit = 50 } = {}) {
  const db = getDb();
  const params = { limit: Math.min(Math.max(Number(limit) || 50, 1), 200) };
  const where = accountId ? 'WHERE cr.account_id = @accountId' : '';
  if (accountId) params.accountId = Number(accountId);
  return db
    .prepare(
      `SELECT cr.*, a.name AS account_name
       FROM cash_reconciliations cr
       JOIN accounts a ON a.id = cr.account_id
       ${where}
       ORDER BY cr.id DESC
       LIMIT @limit`
    )
    .all(params);
}

module.exports = {
  ACCOUNT_TYPES,
  listAccounts,
  getAccountById,
  getDefaultAccount,
  createAccount,
  renameAccount,
  setDefaultAccount,
  archiveAccount,
  deleteAccount,
  applyAccountTransaction,
  recordCashIn,
  recordCashOut,
  transferBetweenAccounts,
  listAccountTransactions,
  recordCashReconciliation,
  listCashReconciliations,
};
