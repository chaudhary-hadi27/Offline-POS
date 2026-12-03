'use strict';

const { getDb } = require('../db');
const { applyAccountTransaction, getDefaultAccount } = require('./accounts');
const { logAudit } = require('./audit');

const DEFAULT_EXPENSE_CATEGORIES = [
  'Rent',
  'Electricity',
  'Gas',
  'Internet',
  'Salaries',
  'Fuel',
  'Repairs',
  'Marketing',
  'Cleaning',
  'Miscellaneous',
];

const EXP_CATS_KEY = 'expense_categories_list';

function loadPersistedExpenseCategories(db) {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(EXP_CATS_KEY);
  if (row && row.value) {
    try {
      const parsed = JSON.parse(row.value);
      if (Array.isArray(parsed)) return parsed.map((c) => String(c || '').trim()).filter(Boolean);
    } catch (_) {
      // fall through to seed
    }
  }
  const existing = db.prepare('SELECT DISTINCT category FROM expenses ORDER BY category ASC').all().map((r) => r.category);
  const seeded = Array.from(new Set([...DEFAULT_EXPENSE_CATEGORIES, ...existing]));
  savePersistedExpenseCategories(db, seeded);
  return seeded;
}

function savePersistedExpenseCategories(db, list) {
  const clean = Array.from(new Set(list.map((c) => String(c || '').trim()).filter(Boolean)));
  db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    EXP_CATS_KEY,
    JSON.stringify(clean)
  );
  return clean;
}

function recordExpense({
  category,
  amount,
  description = '',
  expenseDate,
  accountId,
  reference = null,
  notes = null,
  paymentMode = 'paid',
  paidAmount = null,
  idempotencyKey = null,
}) {
  const db = getDb();
  const cleanCat = String(category || '').trim();
  if (!cleanCat) throw new Error('Expense category is required.');
  const amt = +(Number(amount) || 0).toFixed(2);
  if (amt <= 0) throw new Error('Expense amount must be greater than zero.');
  const mode = paymentMode === 'credit' ? 'credit' : paymentMode === 'partial' ? 'partial' : 'paid';
  const resolvedAcctId = accountId || getDefaultAccount()?.id;
  if (!resolvedAcctId) throw new Error('Payment account is required.');
  const dateStr = expenseDate || new Date().toISOString().slice(0, 10);

  if (idempotencyKey) {
    const dup = db.prepare('SELECT id FROM expenses WHERE idempotency_key = ?').get(idempotencyKey);
    if (dup) throw new Error('Duplicate expense submission ignored.');
  }

  let paidAmt = amt;
  let payStatus = 'PAID';
  if (mode === 'credit') {
    paidAmt = 0;
    payStatus = 'UNPAID';
  } else if (mode === 'partial') {
    paidAmt = +(Number(paidAmount) || 0).toFixed(2);
    if (paidAmt <= 0 || paidAmt >= amt) {
      throw new Error('Partial payment amount must be greater than 0 and less than the total bill amount.');
    }
    payStatus = 'PARTIAL';
  }

  return db.transaction(() => {
    const existingCats = loadPersistedExpenseCategories(db);
    if (!existingCats.includes(cleanCat)) {
      savePersistedExpenseCategories(db, [...existingCats, cleanCat]);
    }

    const info = db
      .prepare(
        `INSERT INTO expenses (category, amount, description, expense_date, account_id, reference, notes, payment_mode, payment_status, paid_amount, idempotency_key, status)
         VALUES (@category, @amount, @description, @expenseDate, @accountId, @reference, @notes, @paymentMode, @paymentStatus, @paidAmount, @idempotencyKey, 'ACTIVE')`
      )
      .run({
        category: cleanCat,
        amount: amt,
        description: description ? String(description).trim() : null,
        expenseDate: dateStr,
        accountId: resolvedAcctId,
        reference: reference ? String(reference).trim() : null,
        notes: notes ? String(notes).trim() : null,
        paymentMode: mode === 'partial' ? 'credit' : mode,
        paymentStatus: payStatus,
        paidAmount: paidAmt,
        idempotencyKey: idempotencyKey || null,
      });

    const expenseId = info.lastInsertRowid;

    if (paidAmt > 0) {
      applyAccountTransaction({
        accountId: resolvedAcctId,
        txnType: 'expense',
        amount: paidAmt,
        direction: 'out',
        refType: 'expense',
        refId: expenseId,
        description: `Expense (${cleanCat}): ${description || cleanCat}${payStatus === 'PARTIAL' ? ` (Partial ${paidAmt}/${amt})` : ''}`,
        idempotencyKey: `expense:${expenseId}`,
      });
    }

    logAudit({
      action: 'EXPENSE_RECORDED',
      entityType: 'expense',
      entityId: expenseId,
      summary: `Expense Rs. ${amt} [${cleanCat}] (${payStatus}, paid Rs. ${paidAmt})${description ? ` — ${description}` : ''}`,
      details: { category: cleanCat, amount: amt, paidAmount: paidAmt, payStatus, expenseDate: dateStr, accountId: resolvedAcctId, reference, notes },
    });

    return db
      .prepare(
        `SELECT e.*, a.name AS account_name, a.type AS account_type
         FROM expenses e JOIN accounts a ON a.id = e.account_id
         WHERE e.id = ?`
      )
      .get(expenseId);
  })();
}

function reverseExpense(expenseId) {
  const db = getDb();
  return db.transaction(() => {
    const exp = db.prepare('SELECT * FROM expenses WHERE id = ?').get(expenseId);
    if (!exp) throw new Error('Expense not found.');
    if (exp.status === 'REVERSED') throw new Error('Expense is already reversed.');

    db.prepare("UPDATE expenses SET status = 'REVERSED' WHERE id = ?").run(expenseId);

    const paidTxns = db
      .prepare(
        `SELECT account_id, SUM(amount) AS paid_sum
         FROM account_transactions
         WHERE ((ref_type = 'expense' AND ref_id = ?) OR (ref_type = 'expense_payment' AND ref_id = ?))
           AND direction = 'out'
         GROUP BY account_id`
      )
      .all(expenseId, expenseId);

    if (paidTxns.length > 0) {
      paidTxns.forEach((row) => {
        const refAmt = +(Number(row.paid_sum) || 0).toFixed(2);
        if (refAmt > 0) {
          applyAccountTransaction({
            accountId: row.account_id,
            txnType: 'cash_in',
            amount: refAmt,
            direction: 'in',
            refType: 'expense_reversal',
            refId: expenseId,
            description: `Reversal of Expense #${expenseId} (${exp.category})`,
            idempotencyKey: `expense_rev:${expenseId}:${row.account_id}`,
          });
        }
      });
    } else {
      const refundAmt = exp.payment_mode === 'credit' ? +(Number(exp.paid_amount) || 0).toFixed(2) : Number(exp.amount);
      if (refundAmt > 0) {
        applyAccountTransaction({
          accountId: exp.account_id,
          txnType: 'cash_in',
          amount: refundAmt,
          direction: 'in',
          refType: 'expense_reversal',
          refId: expenseId,
          description: `Reversal of Expense #${expenseId} (${exp.category})`,
          idempotencyKey: `expense_rev:${expenseId}`,
        });
      }
    }

    logAudit({
      action: 'EXPENSE_REVERSED',
      entityType: 'expense',
      entityId: expenseId,
      summary: `Reversed Expense #${expenseId} (${exp.category}, Rs. ${exp.amount})`,
      details: { expenseId, amount: exp.amount, accountId: exp.account_id },
    });

    return db
      .prepare(
        `SELECT e.*, a.name AS account_name, a.type AS account_type
         FROM expenses e JOIN accounts a ON a.id = e.account_id
         WHERE e.id = ?`
      )
      .get(expenseId);
  })();
}

function listExpenses({ startDate = null, endDate = null, category = null, accountId = null, search = null, includeReversed = false } = {}) {
  const db = getDb();
  const clauses = [];
  const params = {};

  if (!includeReversed) clauses.push("e.status = 'ACTIVE'");
  if (startDate) {
    clauses.push('e.expense_date >= @startDate');
    params.startDate = startDate;
  }
  if (endDate) {
    clauses.push('e.expense_date <= @endDate');
    params.endDate = endDate;
  }
  if (category && category !== 'All') {
    clauses.push('e.category = @category');
    params.category = category;
  }
  if (accountId) {
    clauses.push('e.account_id = @accountId');
    params.accountId = Number(accountId);
  }
  if (search && String(search).trim()) {
    clauses.push('(e.category LIKE @search OR e.description LIKE @search OR e.reference LIKE @search)');
    params.search = `%${String(search).trim()}%`;
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT e.*, a.name AS account_name, a.type AS account_type
       FROM expenses e
       JOIN accounts a ON a.id = e.account_id
       ${where}
       ORDER BY e.expense_date DESC, e.id DESC`
    )
    .all(params);
}

function listExpenseCategories() {
  const db = getDb();
  const persisted = loadPersistedExpenseCategories(db);
  const rows = db.prepare('SELECT DISTINCT category FROM expenses ORDER BY category ASC').all().map((r) => r.category);
  return Array.from(new Set([...persisted, ...rows])).sort((a, b) => a.localeCompare(b));
}

function addExpenseCategory(name) {
  const db = getDb();
  const clean = String(name || '').trim();
  if (!clean) throw new Error('Category name cannot be empty.');
  const persisted = loadPersistedExpenseCategories(db);
  if (!persisted.includes(clean)) {
    savePersistedExpenseCategories(db, [...persisted, clean]);
  }
  return { category: clean };
}

function payCreditExpense({ expenseId, accountId, amount, notes = '', idempotencyKey = null }) {
  const db = getDb();
  const amt = +(Number(amount) || 0).toFixed(2);
  if (amt <= 0) throw new Error('Payment amount must be greater than zero.');
  if (!accountId) throw new Error('Payment account is required.');

  return db.transaction(() => {
    if (idempotencyKey) {
      const dup = db.prepare('SELECT id FROM account_transactions WHERE idempotency_key = ?').get(`expense_pay:${idempotencyKey}`);
      if (dup) throw new Error('Duplicate payment submission ignored.');
    }
    const exp = db.prepare('SELECT * FROM expenses WHERE id = ?').get(expenseId);
    if (!exp || exp.status === 'REVERSED') throw new Error('Expense not found.');
    const remaining = +(Number(exp.amount) - Number(exp.paid_amount || 0)).toFixed(2);
    if (remaining <= 0) throw new Error('This expense is already fully paid.');
    if (amt > remaining + 0.001) throw new Error(`Amount exceeds remaining balance (Rs. ${remaining}).`);

    const newPaid = +(Number(exp.paid_amount || 0) + amt).toFixed(2);
    const nextStatus = newPaid >= Number(exp.amount) - 0.001 ? 'PAID' : 'PARTIAL';

    db.prepare('UPDATE expenses SET paid_amount = ?, payment_status = ?, account_id = ? WHERE id = ?').run(
      newPaid,
      nextStatus,
      accountId,
      expenseId
    );

    applyAccountTransaction({
      accountId,
      txnType: 'expense',
      amount: amt,
      direction: 'out',
      refType: 'expense_payment',
      refId: expenseId,
      description: `Paid credit expense #${expenseId} (${exp.category})${notes ? ` — ${notes}` : ''}`,
      idempotencyKey: idempotencyKey ? `expense_pay:${idempotencyKey}` : null,
    });

    logAudit({
      action: 'CREDIT_EXPENSE_PAID',
      entityType: 'expense',
      entityId: expenseId,
      summary: `Paid Rs. ${amt} toward credit expense #${expenseId} (${exp.category})`,
      details: { expenseId, accountId, amount: amt, status: nextStatus, notes },
    });

    return db.prepare('SELECT * FROM expenses WHERE id = ?').get(expenseId);
  })();
}

function renameExpenseCategory(oldName, newName) {
  const db = getDb();
  const from = String(oldName || '').trim();
  const to = String(newName || '').trim();
  if (!from || !to) throw new Error('Category name cannot be empty.');
  return db.transaction(() => {
    const info = db.prepare('UPDATE expenses SET category = ? WHERE category = ?').run(to, from);
    const persisted = loadPersistedExpenseCategories(db);
    const next = persisted.map((c) => (c === from ? to : c));
    if (!next.includes(to)) next.push(to);
    savePersistedExpenseCategories(db, next);
    return { renamed: info.changes, category: to };
  })();
}

function deleteExpenseCategory(categoryName, { mode = 'move', moveTo = 'Miscellaneous' } = {}) {
  const db = getDb();
  const from = String(categoryName || '').trim();
  if (!from) throw new Error('Category not found.');
  const target = mode === 'move' ? String(moveTo || 'Miscellaneous').trim() : 'Miscellaneous';
  return db.transaction(() => {
    const info = db.prepare('UPDATE expenses SET category = ? WHERE category = ?').run(target, from);
    const persisted = loadPersistedExpenseCategories(db);
    const next = persisted.filter((c) => c !== from);
    if (info.changes > 0 && !next.includes(target)) next.push(target);
    savePersistedExpenseCategories(db, next);
    return { updated: info.changes, movedTo: target };
  })();
}

function listStaff(payMonth = null) {
  const db = getDb();
  const now = new Date();
  const month = payMonth || now.toISOString().slice(0, 7);
  const todayStr = now.toISOString().slice(0, 10);
  const rows = db
    .prepare(
      `SELECT s.*,
              COALESCE((SELECT SUM(p.amount) FROM staff_salary_payments p WHERE p.staff_id = s.id AND p.pay_month = @month), 0) AS paid_this_month,
              COALESCE((SELECT SUM(p.amount) FROM staff_salary_payments p WHERE p.staff_id = s.id AND p.pay_month = @month AND p.pay_type = 'advance'), 0) AS advance_this_month,
              COALESCE((SELECT SUM(p.amount) FROM staff_salary_payments p WHERE p.staff_id = s.id AND date(p.created_at) = @todayStr), 0) AS paid_today,
              COALESCE((SELECT SUM(d.amount) FROM staff_deductions d WHERE d.staff_id = s.id AND d.pay_month = @month), 0) AS deduction_this_month,
              COALESCE((SELECT SUM(d.amount) FROM staff_deductions d WHERE d.staff_id = s.id AND date(d.created_at) = @todayStr), 0) AS deduction_today
       FROM staff_members s
       WHERE s.is_active = 1
       ORDER BY s.name ASC`
    )
    .all({ month, todayStr });
  const currentMonth = now.toISOString().slice(0, 7);
  const currentDay = now.getDate();

  return rows.map((r) => {
    const payCycle = r.pay_cycle === 'daily' ? 'daily' : 'monthly';
    const rate = Number(r.monthly_salary || 0);
    const paidToday = Number(r.paid_today || 0);
    const paidMonth = Number(r.paid_this_month || 0);
    const deduction = payCycle === 'daily' ? Number(r.deduction_today || 0) : Number(r.deduction_this_month || 0);
    const effectiveRate = Math.max(0, +(rate - deduction).toFixed(2));
    const relevantPaid = payCycle === 'daily' ? paidToday : paidMonth;
    const remainingToday = Math.max(0, +(effectiveRate - paidToday).toFixed(2));
    const remainingMonth = Math.max(0, +(effectiveRate - relevantPaid).toFixed(2));
    const creditBalance = Math.max(0, +(relevantPaid - effectiveRate).toFixed(2));
    const dueDay = Math.min(28, Math.max(1, Number(r.salary_due_day || 1)));
    const isPastMonth = month < currentMonth;
    const isDueNow = month === currentMonth && currentDay >= dueDay;
    const isDue = payCycle === 'daily'
      ? remainingToday > 0
      : (remainingMonth > 0 && (isPastMonth || isDueNow));
    const daysOverdue = payCycle === 'daily'
      ? 0
      : (isDue ? (isPastMonth ? currentDay + (28 - dueDay) : Math.max(0, currentDay - dueDay)) : 0);
    const payStatus = creditBalance > 0
      ? 'advance'
      : remainingMonth <= 0
        ? 'paid'
        : relevantPaid > 0
          ? 'partial'
          : 'unpaid';
    return {
      ...r,
      pay_cycle: payCycle,
      paid_today: paidToday,
      deduction_this_month: deduction,
      effective_salary: effectiveRate,
      remaining_today: remainingToday,
      credit_balance: creditBalance,
      pay_status: payStatus,
      salary_due_day: dueDay,
      remaining_this_month: remainingMonth,
      is_due: isDue,
      days_overdue: daysOverdue,
    };
  });
}

function createStaff({ name, role = '', phone = '', monthlySalary = 0, payCycle = 'monthly', salaryDueDay = 1 }) {
  const db = getDb();
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Staff name is required.');
  const dup = db
    .prepare('SELECT id FROM staff_members WHERE is_active = 1 AND LOWER(TRIM(name)) = LOWER(?)')
    .get(cleanName);
  if (dup) throw new Error(`Staff member "${cleanName}" already exists.`);
  const salary = Math.max(0, +(Number(monthlySalary) || 0).toFixed(2));
  const cycle = payCycle === 'daily' ? 'daily' : 'monthly';
  const dueDay = Math.min(28, Math.max(1, Math.round(Number(salaryDueDay) || 1)));
  const info = db
    .prepare('INSERT INTO staff_members (name, role, phone, monthly_salary, pay_cycle, salary_due_day) VALUES (?, ?, ?, ?, ?, ?)')
    .run(cleanName, role ? String(role).trim() : null, phone ? String(phone).trim() : null, salary, cycle, dueDay);
  logAudit({
    action: 'STAFF_CREATED',
    entityType: 'staff',
    entityId: info.lastInsertRowid,
    summary: `Added staff "${cleanName}" (${cycle === 'daily' ? `Daily Rs. ${salary}` : `Monthly Rs. ${salary}, Due Day ${dueDay}`})`,
  });
  return db.prepare('SELECT * FROM staff_members WHERE id = ?').get(info.lastInsertRowid);
}

function deleteStaff(id) {
  const db = getDb();
  const st = db.prepare('SELECT * FROM staff_members WHERE id = ? AND is_active = 1').get(id);
  if (!st) throw new Error('Staff member not found.');
  db.prepare('UPDATE staff_members SET is_active = 0 WHERE id = ?').run(id);
  logAudit({
    action: 'STAFF_DELETED',
    entityType: 'staff',
    entityId: id,
    summary: `Removed staff "${st.name}"`,
  });
  return { deleted: true, id };
}

function addStaffDeduction({ staffId, amount, reason = '', payMonth = null }) {
  const db = getDb();
  const amt = +(Number(amount) || 0).toFixed(2);
  if (amt <= 0) throw new Error('Cutting amount must be greater than zero.');
  const month = payMonth || new Date().toISOString().slice(0, 7);
  const st = db.prepare('SELECT * FROM staff_members WHERE id = ? AND is_active = 1').get(staffId);
  if (!st) throw new Error('Staff member not found.');
  db.prepare('INSERT INTO staff_deductions (staff_id, amount, reason, pay_month) VALUES (?, ?, ?, ?)')
    .run(st.id, amt, reason ? String(reason).trim() : null, month);
  logAudit({
    action: 'STAFF_DEDUCTION',
    entityType: 'staff',
    entityId: st.id,
    summary: `Salary cutting Rs. ${amt} for "${st.name}" (${month})${reason ? `: ${reason}` : ''}`,
  });
  return listStaff(month).find((s) => s.id === st.id);
}

function payStaffSalary({ staffId, payType = 'salary', amount = null, payMonth = null, accountId, notes = '', idempotencyKey = null }) {
  const db = getDb();
  const month = payMonth || new Date().toISOString().slice(0, 7);
  const rawType = String(payType || 'salary').toLowerCase();
  const typeNorm = rawType === 'advance' ? 'advance' : 'salary';

  return db.transaction(() => {
    const staffRow = listStaff(month).find((s) => Number(s.id) === Number(staffId));
    if (!staffRow) throw new Error('Staff member not found.');

    const amt = rawType === 'full'
      ? Number(staffRow.remaining_this_month || 0)
      : +(Number(amount) || 0).toFixed(2);

    if (rawType === 'full' && amt <= 0) {
      throw new Error(`${staffRow.name}'s salary for ${month} is already fully paid.`);
    }
    if (amt <= 0) throw new Error('Amount must be greater than zero.');

    const label = rawType === 'advance'
      ? 'Advance'
      : rawType === 'partial'
        ? 'Partial Salary'
        : rawType === 'full'
          ? 'Full Salary'
          : 'Salary';

    const exp = recordExpense({
      category: 'Salaries',
      amount: amt,
      description: `${staffRow.name} — ${label} (${month})${notes ? `: ${notes}` : ''}`,
      expenseDate: new Date().toISOString().slice(0, 10),
      accountId,
      reference: `STAFF-${staffRow.id}-${month}`,
      paymentMode: 'paid',
      idempotencyKey,
    });

    db.prepare(
      `INSERT INTO staff_salary_payments (staff_id, expense_id, pay_type, amount, pay_month, account_id, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(staffRow.id, exp.id, typeNorm, amt, month, exp.account_id, notes ? String(notes).trim() : null);

    return { expense: exp, staff: listStaff(month).find((s) => s.id === staffRow.id) };
  })();
}

module.exports = {
  DEFAULT_EXPENSE_CATEGORIES,
  recordExpense,
  reverseExpense,
  payCreditExpense,
  listExpenses,
  listExpenseCategories,
  addExpenseCategory,
  renameExpenseCategory,
  deleteExpenseCategory,
  listStaff,
  createStaff,
  deleteStaff,
  addStaffDeduction,
  payStaffSalary,
};
