'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const { initDatabase, closeDatabase } = require('./db');
const itemsRepo = require('./repositories/items');
const ordersRepo = require('./repositories/orders');
const accountsRepo = require('./repositories/accounts');
const inventoryRepo = require('./repositories/inventory');
const expensesRepo = require('./repositories/expenses');
const suppliersRepo = require('./repositories/suppliers');
const reportsRepo = require('./repositories/reports');
const analyticsRepo = require('./repositories/analytics');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-acct-test-'));

function ok(label) {
  console.log(`  ok - ${label}`);
}

try {
  initDatabase(tmpDir);

  // 1. Default Cash in Hand account exists
  const accounts0 = accountsRepo.listAccounts();
  assert(accounts0.length === 1 && accounts0[0].name === 'Cash in Hand', 'Cash in Hand seeded');
  const cashId = accounts0[0].id;
  ok('default Cash in Hand account seeded');

  // 2. Bank & Wallet creation + transfer
  const bank = accountsRepo.createAccount({ name: 'HBL Bank', type: 'bank', openingBalance: 50000 });
  assert.strictEqual(bank.current_balance, 50000);
  accountsRepo.transferBetweenAccounts({ fromAccountId: bank.id, toAccountId: cashId, amount: 10000, description: 'Float' });
  assert.strictEqual(accountsRepo.getAccountById(bank.id).current_balance, 40000);
  assert.strictEqual(accountsRepo.getAccountById(cashId).current_balance, 10000);
  ok('bank account creation and transfer updates both balances accurately');

  // 3. Expense from Bank reduces Bank ONLY, not Cash in Hand
  const exp = expensesRepo.recordExpense({
    category: 'Fuel & Petrol',
    amount: 10000,
    description: 'Generator petrol',
    expenseDate: new Date().toISOString().slice(0, 10),
    accountId: bank.id,
  });
  assert.strictEqual(accountsRepo.getAccountById(bank.id).current_balance, 30000);
  assert.strictEqual(accountsRepo.getAccountById(cashId).current_balance, 10000);
  ok('expense from Bank reduces Bank balance without touching Cash in Hand');

  // 4. Inventory + Credit Purchase + Partial Payable Payment (without duplicate expense)
  const supplier = suppliersRepo.createSupplier({ name: 'Beverage Co', phone: '03001234567' });
  const bottles = inventoryRepo.createInventoryItem({
    name: 'Cold Drink Bottles',
    category: 'Beverages',
    unit: 'bottle',
    sellingPrice: 150,
    lowStockThreshold: 20,
  });
  const pur = inventoryRepo.recordPurchase({
    inventoryItemId: bottles.id,
    supplierId: supplier.id,
    quantity: 1000,
    totalCost: 100000,
    paymentMode: 'credit',
  });
  assert.strictEqual(pur.item.current_qty, 1000);
  assert.strictEqual(pur.item.avg_cost, 100);
  assert.strictEqual(accountsRepo.getAccountById(bank.id).current_balance, 30000);
  assert.strictEqual(accountsRepo.getAccountById(cashId).current_balance, 10000);

  const payables = suppliersRepo.listPayables({ status: 'OPEN' });
  assert.strictEqual(payables.length, 1);
  assert.strictEqual(payables[0].remaining_amount, 100000);

  suppliersRepo.paySupplierPayable({ payableId: payables[0].id, accountId: bank.id, amount: 40000 });
  assert.strictEqual(accountsRepo.getAccountById(bank.id).current_balance, -10000);
  const payablesAfter = suppliersRepo.listPayables({ status: 'ALL' });
  assert.strictEqual(payablesAfter[0].remaining_amount, 60000);
  assert.strictEqual(payablesAfter[0].status, 'PARTIAL');
  ok('credit purchase increases payable without touching cash/bank; partial payment reduces payable & bank');

  // 5. Link menu item -> inventory, sell with live discounts -> verify auto-deduct, COGS, net sales, reinvestment
  const menuItem = itemsRepo.createItem({ name: 'Cold Drink', category: 'Drinks', price: 150, isAvailable: true });
  inventoryRepo.setMenuInventoryLink({ menuItemId: menuItem.id, inventoryItemId: bottles.id, qtyPerSale: 1 });

  // Sell 100 bottles @ 150 = 15,000, with 10% item discount (1,500) -> net 13,500, plus 500 order discount -> 13,000
  const order = ordersRepo.createOrder({
    orderType: 'Takeaway',
    taxRate: 0,
    deliveryCharge: 0,
    discountType: 'flat',
    discountValue: 500,
    paymentAccountId: cashId,
    lines: [{ itemId: menuItem.id, name: 'Cold Drink', quantity: 100, unitPrice: 150, discountType: 'percent', discountValue: 10 }],
  });
  assert.strictEqual(order.subtotal, 15000);
  assert.strictEqual(order.discount_amount, 500);
  assert.strictEqual(order.total, 13000);
  assert.strictEqual(accountsRepo.getAccountById(cashId).current_balance, 23000);

  const updatedBottles = inventoryRepo.getInventoryItem(bottles.id);
  assert.strictEqual(updatedBottles.current_qty, 900);
  assert.strictEqual(updatedBottles.total_sold_qty, 100);
  assert.strictEqual(updatedBottles.total_cogs, 10000); // 100 * 100 avg_cost
  ok('order with item + order discounts deducts linked stock, computes COGS, and credits Cash in Hand');

  // 6. Profit & Loss & Analytics match real DB data (expenses = 10,000, NOT 100,000 purchase or 40,000 payable payment)
  const start = new Date(Date.now() - 86400000).toISOString();
  const end = new Date(Date.now() + 86400000).toISOString();
  const pnl = reportsRepo.getProfitAndLoss({ startDate: start, endDate: end });
  assert.strictEqual(pnl.grossSales, 15000);
  assert.strictEqual(pnl.totalDiscounts, 2000);
  assert.strictEqual(pnl.netRevenue, 13000);
  assert.strictEqual(pnl.cogs, 10000);
  assert.strictEqual(pnl.grossProfit, 3000);
  assert.strictEqual(pnl.totalExpenses, 10000);
  assert.strictEqual(pnl.netProfit, -7000);

  const summary = analyticsRepo.getSummary({ startDate: start, endDate: end });
  assert.strictEqual(summary.netSales, 13000);
  assert.strictEqual(summary.totalDiscount, 2000);
  ok('P&L and Analytics reflect discounts, COGS, and operational expenses accurately without double counting');

  // 7. Void order reverses stock & account balance; expense reversal refunds account
  ordersRepo.voidOrder(order.id);
  assert.strictEqual(accountsRepo.getAccountById(cashId).current_balance, 10000);
  assert.strictEqual(inventoryRepo.getInventoryItem(bottles.id).current_qty, 1000);
  expensesRepo.reverseExpense(exp.id);
  assert.strictEqual(accountsRepo.getAccountById(bank.id).current_balance, -10000 + 10000);
  ok('voiding order & reversing expense cleanly restore balances and inventory');

  // 8. Scenario 1 & 2: Partial supplier purchase (100 Coke @ Rs.80 = 8000, paid 5000, remaining 3000) & settlement
  const coke = inventoryRepo.createInventoryItem({ name: 'Coke Bottle', category: 'Beverages', unit: 'bottles', sellingPrice: 120 });
  const cokeSup = suppliersRepo.createSupplier({ name: 'Beverage Distributors' });
  const cashBeforeBatch = accountsRepo.getAccountById(cashId).current_balance;
  const batchRes = inventoryRepo.recordPurchaseBatch({
    supplierId: cokeSup.id,
    items: [{ inventoryItemId: coke.id, quantity: 100, totalCost: 8000 }],
    paymentStatus: 'partial',
    paidAmount: 5000,
    accountId: cashId,
    invoiceNo: 'INV-100',
    idempotencyKey: 'dup-check-1',
  });
  assert.strictEqual(batchRes.remaining, 3000);
  assert.strictEqual(inventoryRepo.getInventoryItem(coke.id).current_qty, 100);
  assert.strictEqual(accountsRepo.getAccountById(cashId).current_balance, cashBeforeBatch - 5000);
  const supLedger1 = suppliersRepo.getSupplierLedger(cokeSup.id);
  assert.strictEqual(supLedger1.outstandingBalance, 3000);
  suppliersRepo.paySupplierPayable({ payableId: supLedger1.payables[0].id, accountId: cashId, amount: 3000 });
  assert.strictEqual(accountsRepo.getAccountById(cashId).current_balance, cashBeforeBatch - 8000);
  assert.strictEqual(suppliersRepo.getSupplierLedger(cokeSup.id).outstandingBalance, 0);
  ok('partial supplier purchase + remaining payment updates stock, cash, and supplier ledger atomically');

  // 9. Scenario 7 & 8: Duplicate submission blocked & failed batch rolls back cleanly
  assert.throws(() => {
    inventoryRepo.recordPurchaseBatch({
      supplierId: cokeSup.id,
      items: [{ inventoryItemId: coke.id, quantity: 10, totalCost: 800 }],
      paymentStatus: 'paid',
      accountId: cashId,
      idempotencyKey: 'dup-check-1',
    });
  }, /Duplicate/);
  const cashBeforeFail = accountsRepo.getAccountById(cashId).current_balance;
  assert.throws(() => {
    inventoryRepo.recordPurchaseBatch({
      supplierId: cokeSup.id,
      items: [
        { inventoryItemId: coke.id, quantity: 10, totalCost: 800 },
        { inventoryItemId: 999999, quantity: 5, totalCost: 500 },
      ],
      paymentStatus: 'paid',
      accountId: cashId,
    });
  });
  assert.strictEqual(accountsRepo.getAccountById(cashId).current_balance, cashBeforeFail);
  assert.strictEqual(inventoryRepo.getInventoryItem(coke.id).current_qty, 100);
  ok('duplicate purchase blocked and failed batch transaction rolls back completely');

  // 10. Scenario 3: Petty Cash transfer & expense
  const petty = accountsRepo.createAccount({ name: 'Petty Cash', type: 'cash', isPetty: true, openingBalance: 0 });
  const cashBeforePetty = accountsRepo.getAccountById(cashId).current_balance;
  accountsRepo.transferBetweenAccounts({ fromAccountId: cashId, toAccountId: petty.id, amount: 2000, description: 'Petty top-up' });
  assert.strictEqual(accountsRepo.getAccountById(cashId).current_balance, cashBeforePetty - 2000);
  assert.strictEqual(accountsRepo.getAccountById(petty.id).current_balance, 2000);
  expensesRepo.recordExpense({ category: 'Cleaning', amount: 500, accountId: petty.id, description: 'Broom & mop' });
  assert.strictEqual(accountsRepo.getAccountById(petty.id).current_balance, 1500);
  ok('petty cash transfer preserves total cash and petty expense deducts only petty cash');

  // 11. Scenario 4: Reinvestment Fund allocation, purchase, transfer & release
  accountsRepo.recordCashIn({ accountId: cashId, amount: 25000, description: 'Cash float for reinvestment test' });
  const cokeFund = inventoryRepo.createReinvestmentFund({ name: 'Coke Fund', inventoryItemId: coke.id, targetAmount: 10000 });
  const cashBeforeFund = accountsRepo.getAccountById(cashId).current_balance;
  inventoryRepo.allocateToFund({ fundId: cokeFund.id, amount: 8000 });
  assert.strictEqual(accountsRepo.getAccountById(cashId).current_balance, cashBeforeFund);
  inventoryRepo.recordPurchaseBatch({
    items: [{ inventoryItemId: coke.id, quantity: 50, totalCost: 4000 }],
    paymentStatus: 'paid',
    accountId: cashId,
    fundId: cokeFund.id,
  });
  const fundsAfter = inventoryRepo.listReinvestmentFunds();
  const updatedCokeFund = fundsAfter.find((f) => f.id === cokeFund.id);
  assert.strictEqual(updatedCokeFund.balance, 4000);
  assert.strictEqual(updatedCokeFund.spent_total, 4000);
  inventoryRepo.releaseFromFund({ fundId: cokeFund.id, amount: 1000 });
  assert.strictEqual(inventoryRepo.listReinvestmentFunds().find((f) => f.id === cokeFund.id).balance, 3000);
  ok('reinvestment fund allocation, purchase spend, and release work without duplicate expense');

  // 12. Scenario 5: Unpaid electricity bill & partial payment
  const cashBeforeElec = accountsRepo.getAccountById(cashId).current_balance;
  const elecBill = expensesRepo.recordExpense({
    category: 'Electricity',
    amount: 10000,
    accountId: cashId,
    description: 'Monthly WAPDA',
    paymentMode: 'credit',
  });
  assert.strictEqual(accountsRepo.getAccountById(cashId).current_balance, cashBeforeElec);
  assert.strictEqual(elecBill.payment_status, 'UNPAID');
  const paidBill = expensesRepo.payCreditExpense({ expenseId: elecBill.id, accountId: cashId, amount: 4000 });
  assert.strictEqual(paidBill.payment_status, 'PARTIAL');
  assert.strictEqual(paidBill.paid_amount, 4000);
  assert.strictEqual(accountsRepo.getAccountById(cashId).current_balance, cashBeforeElec - 4000);
  ok('unpaid bill + partial payment updates cash and remaining bill without duplicate expense');

  // 13. Scenario 9: Cash Reconciliation
  accountsRepo.recordCashIn({ accountId: cashId, amount: 25000, description: 'Owner cash deposit' });
  const expectedCash = accountsRepo.getAccountById(cashId).current_balance;
  const rec = accountsRepo.recordCashReconciliation({ accountId: cashId, countedCash: expectedCash - 100, reason: 'Shortage test' });
  assert.strictEqual(rec.difference, -100);
  ok('cash reconciliation computes difference and records history');

  // 14. Category Add, Rename & Delete persistence (Expenses & Inventory)
  expensesRepo.addExpenseCategory('TempCat');
  assert(expensesRepo.listExpenseCategories().includes('TempCat'));
  expensesRepo.renameExpenseCategory('TempCat', 'RenamedCat');
  assert(expensesRepo.listExpenseCategories().includes('RenamedCat'));
  assert(!expensesRepo.listExpenseCategories().includes('TempCat'));
  expensesRepo.deleteExpenseCategory('RenamedCat', { mode: 'delete' });
  assert(!expensesRepo.listExpenseCategories().includes('RenamedCat'));

  inventoryRepo.addInventoryCategory('TempInvCat');
  assert(inventoryRepo.listInventoryCategories().includes('TempInvCat'));
  inventoryRepo.renameInventoryCategory('TempInvCat', 'RenamedInvCat');
  assert(inventoryRepo.listInventoryCategories().includes('RenamedInvCat'));
  inventoryRepo.deleteInventoryCategory('RenamedInvCat', { mode: 'delete' });
  assert(!inventoryRepo.listInventoryCategories().includes('RenamedInvCat'));
  ok('category add, rename, and delete persist cleanly across expenses and inventory');

  // 15. Petty cash excluded from reinvestment totalCashAndBank & over-allocation blocked
  const reinvestSum = inventoryRepo.getReinvestmentSummary();
  const pettyAcct = accountsRepo.listAccounts().find((a) => a.is_petty);
  const nonPettyTotal = accountsRepo.listAccounts().filter((a) => !a.is_petty).reduce((s, a) => s + Number(a.current_balance || 0), 0);
  assert(pettyAcct && pettyAcct.current_balance > 0, 'Petty cash should have non-zero balance in test');
  assert.strictEqual(reinvestSum.totalCashAndBank, +nonPettyTotal.toFixed(2));
  const auditFund = inventoryRepo.createReinvestmentFund({ name: 'Audit Fund', targetAmount: 50000 });
  assert.throws(
    () => inventoryRepo.allocateToFund({ fundId: auditFund.id, amount: reinvestSum.availableFunds + 1000 }),
    /Available unreserved Cash/
  );
  ok('petty cash excluded from reinvestment totalCashAndBank and over-allocation blocked');

  // 16. Fund invariant (allocated - spent - released == balance) & idempotency
  const fAfterAlloc = inventoryRepo.allocateToFund({ fundId: auditFund.id, amount: 1000, idempotencyKey: 'audit-alloc-1' });
  assert.strictEqual(fAfterAlloc.balance, 1000);
  assert.throws(
    () => inventoryRepo.allocateToFund({ fundId: auditFund.id, amount: 1000, idempotencyKey: 'audit-alloc-1' }),
    /Duplicate allocation/
  );
  const fAfterRel = inventoryRepo.releaseFromFund({ fundId: auditFund.id, amount: 300, idempotencyKey: 'audit-rel-1' });
  assert.strictEqual(fAfterRel.released_total, 300);
  assert.strictEqual(fAfterRel.balance, 700);
  assert.strictEqual(+(fAfterRel.allocated_total - fAfterRel.spent_total - fAfterRel.released_total).toFixed(2), fAfterRel.balance);
  ok('fund allocation/release invariant holds and duplicate submission is blocked');

  // 17. Cross-account partial expense reversal & expense idempotency
  const bankAcctId = accountsRepo.listAccounts().find((a) => a.type === 'bank').id;
  const cashBeforeCross = accountsRepo.getAccountById(cashId).current_balance;
  const bankBeforeCross = accountsRepo.getAccountById(bankAcctId).current_balance;
  const crossExp = expensesRepo.recordExpense({
    category: 'Repairs',
    amount: 1000,
    description: 'Cross-account repair',
    accountId: cashId,
    paymentMode: 'partial',
    paidAmount: 400,
    idempotencyKey: 'cross-exp-1',
  });
  assert.throws(
    () => expensesRepo.recordExpense({
      category: 'Repairs',
      amount: 1000,
      description: 'Cross-account repair',
      accountId: cashId,
      paymentMode: 'partial',
      paidAmount: 400,
      idempotencyKey: 'cross-exp-1',
    }),
    /Duplicate expense/
  );
  expensesRepo.payCreditExpense({ expenseId: crossExp.id, accountId: bankAcctId, amount: 600, idempotencyKey: 'cross-pay-1' });
  expensesRepo.reverseExpense(crossExp.id);
  assert.strictEqual(accountsRepo.getAccountById(cashId).current_balance, cashBeforeCross);
  assert.strictEqual(accountsRepo.getAccountById(bankAcctId).current_balance, bankBeforeCross);
  ok('cross-account partial expense reversal restores exact originating account balances');

  // 18. Duplicate name prevention across Product, Budget, Supplier, Account, and Staff
  assert.throws(() => accountsRepo.createAccount({ name: '  hbl bank ', type: 'bank', openingBalance: 0 }), /already exists/i);
  const dupSup = suppliersRepo.createSupplier({ name: 'Unique Cola Distributors' });
  assert.throws(() => suppliersRepo.createSupplier({ name: 'unique cola distributors' }), /already exists/i);
  const dupProd = inventoryRepo.createInventoryItem({ name: 'Unique Cola 1.5L', category: 'Drinks', unit: 'pcs', sellingPrice: 200 });
  assert.throws(() => inventoryRepo.createInventoryItem({ name: 'unique cola 1.5l', category: 'Drinks', unit: 'pcs' }), /already exists/i);
  assert.throws(() => inventoryRepo.createReinvestmentFund({ name: 'audit fund', targetAmount: 1000 }), /already exists/i);
  const staffMember = expensesRepo.createStaff({ name: 'Bilal Ahmed', role: 'Chef', monthlySalary: 30000 });
  assert.throws(() => expensesRepo.createStaff({ name: 'bilal ahmed', role: 'Chef', monthlySalary: 25000 }), /already exists/i);
  ok('duplicate names blocked case-insensitively across accounts, suppliers, products, budgets, and staff');

  // 19. New Product with Supplier on Credit + Purchase Batch updating sellingPrice
  const creditProd = inventoryRepo.createInventoryItem({
    name: 'Sprite 1.5L',
    category: 'Drinks',
    unit: 'pcs',
    sellingPrice: 180,
    openingQty: 10,
    openingCost: 1200,
    supplierId: dupSup.id,
    paymentStatus: 'unpaid',
    accountId: cashId,
  });
  const supAfterCreditProd = suppliersRepo.listSuppliers().find((s) => s.id === dupSup.id);
  assert(supAfterCreditProd && Number(supAfterCreditProd.outstanding_balance) >= 1200, 'Supplier outstanding_balance reflects opening credit purchase');
  inventoryRepo.recordPurchaseBatch({
    supplierId: dupSup.id,
    items: [{ inventoryItemId: creditProd.id, quantity: 5, totalCost: 650, sellingPrice: 210 }],
    paymentStatus: 'unpaid',
    idempotencyKey: 'selftest-pur-sell-price',
  });
  const updatedCreditProd = inventoryRepo.getInventoryItem(creditProd.id);
  assert.strictEqual(updatedCreditProd.selling_price, 210);
  ok('new product with supplier on credit and purchase sellingPrice update work accurately');

  // 20. Staff & Salaries advance/salary tracking
  const payMonth = new Date().toISOString().slice(0, 7);
  const cashBeforeStaff = accountsRepo.getAccountById(cashId).current_balance;
  expensesRepo.payStaffSalary({
    staffId: staffMember.id,
    payType: 'advance',
    amount: 5000,
    payMonth,
    accountId: cashId,
    idempotencyKey: 'staff-adv-1',
  });
  expensesRepo.payStaffSalary({
    staffId: staffMember.id,
    payType: 'salary',
    amount: 10000,
    payMonth,
    accountId: cashId,
    idempotencyKey: 'staff-sal-1',
  });
  assert.strictEqual(accountsRepo.getAccountById(cashId).current_balance, cashBeforeStaff - 15000);
  const staffRow = expensesRepo.listStaff(payMonth).find((s) => s.id === staffMember.id);
  assert.strictEqual(staffRow.advance_this_month, 5000);
  assert.strictEqual(staffRow.paid_this_month, 15000);
  assert.strictEqual(staffRow.remaining_this_month, 15000);
  ok('staff salary and advance payments deduct account and compute remaining salary accurately');

  // 21. Reports & Analytics ISO "T" date strings match SQLite "YYYY-MM-DD HH:MM:SS" orders
  ordersRepo.createOrder({
    orderType: 'Takeaway',
    taxRate: 0,
    deliveryCharge: 0,
    paymentAccountId: cashId,
    lines: [{ itemId: menuItem.id, name: 'Cold Drink', quantity: 2, unitPrice: 150 }],
  });
  const startIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const endIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const realSummary = analyticsRepo.getSummary({ startDate: startIso, endDate: endIso });
  const realPnl = reportsRepo.getProfitAndLoss({ startDate: startIso, endDate: endIso });
  assert(realSummary.orderCount > 0 && realSummary.totalSales > 0, 'analyticsRepo.getSummary returns real orders with ISO T bounds');
  assert(realPnl.netRevenue > 0, 'reportsRepo.getProfitAndLoss returns real revenue with ISO T bounds');
  ok('analyticsRepo and reportsRepo match SQLite timestamps when given ISO T bounds');

  // 22. New Product with Partial Opening Payment
  const cashBeforePartialProd = accountsRepo.getAccountById(cashId).current_balance;
  const supBeforePartialProd = Number(suppliersRepo.listSuppliers().find((s) => s.id === dupSup.id).outstanding_balance || 0);
  inventoryRepo.createInventoryItem({
    name: 'Fanta 1.5L',
    category: 'Drinks',
    unit: 'pcs',
    sellingPrice: 200,
    openingQty: 10,
    openingCost: 1500,
    supplierId: dupSup.id,
    paymentStatus: 'partial',
    paidAmount: 500,
    accountId: cashId,
  });
  assert.strictEqual(accountsRepo.getAccountById(cashId).current_balance, cashBeforePartialProd - 500);
  const supAfterPartialProd = Number(suppliersRepo.listSuppliers().find((s) => s.id === dupSup.id).outstanding_balance || 0);
  assert.strictEqual(supAfterPartialProd, supBeforePartialProd + 1000);
  ok('new product with partial opening payment deducts paidAmount and adds remaining to supplier payable');

  // 23. Staff salaryDueDay + partial & full pay modes
  const dueStaff = expensesRepo.createStaff({ name: 'Kamran Rider', role: 'Rider', monthlySalary: 20000, salaryDueDay: 1 });
  const dueRow = expensesRepo.listStaff(payMonth).find((s) => s.id === dueStaff.id);
  assert.strictEqual(dueRow.is_due, true);
  expensesRepo.payStaffSalary({ staffId: dueStaff.id, payType: 'partial', amount: 8000, payMonth, accountId: cashId, idempotencyKey: 'staff-part-1' });
  const afterPart = expensesRepo.listStaff(payMonth).find((s) => s.id === dueStaff.id);
  assert.strictEqual(afterPart.remaining_this_month, 12000);
  expensesRepo.payStaffSalary({ staffId: dueStaff.id, payType: 'full', payMonth, accountId: cashId, idempotencyKey: 'staff-full-1' });
  const afterFull = expensesRepo.listStaff(payMonth).find((s) => s.id === dueStaff.id);
  assert.strictEqual(afterFull.remaining_this_month, 0);
  assert.strictEqual(afterFull.is_due, false);
  ok('staff due-day alerts and partial/full salary payment modes work accurately');

  // 24. Theft & Leakage Alerts report
  const alerts = reportsRepo.getAlertsAndLeakage({ startDate: startIso, endDate: endIso });
  assert(Array.isArray(alerts.voidedOrders) && alerts.voidedOrders.length >= 1, 'voidedOrders captured in alerts');
  assert(Array.isArray(alerts.highDiscounts) && Array.isArray(alerts.staffDue) && Array.isArray(alerts.unpaidSuppliers));
  assert(alerts.unpaidSuppliers.some((s) => s.id === dupSup.id), 'unpaidSuppliers captured in alerts');
  ok('reportsRepo.getAlertsAndLeakage captures theft/leakage and pending dues');

  // 25. Daily-wage staff pay cycle
  const dailyStaff = expensesRepo.createStaff({ name: 'Tariq Helper', role: 'Helper', payCycle: 'daily', monthlySalary: 1200 });
  const dailyBefore = expensesRepo.listStaff(payMonth).find((s) => s.id === dailyStaff.id);
  assert.strictEqual(dailyBefore.pay_cycle, 'daily');
  assert.strictEqual(dailyBefore.is_due, true);
  assert.strictEqual(dailyBefore.remaining_today, 1200);
  expensesRepo.payStaffSalary({ staffId: dailyStaff.id, payType: 'full', payMonth, accountId: cashId, idempotencyKey: 'daily-pay-1' });
  const dailyAfter = expensesRepo.listStaff(payMonth).find((s) => s.id === dailyStaff.id);
  assert.strictEqual(dailyAfter.paid_today, 1200);
  assert.strictEqual(dailyAfter.remaining_today, 0);
  assert.strictEqual(dailyAfter.is_due, false);
  ok('daily-wage staff pay cycle tracks paid_today and remaining_today accurately');

  // 26. Safe deletes across Stock, Suppliers, Staff, and Budgets
  inventoryRepo.deleteInventoryItem(creditProd.id);
  assert(!inventoryRepo.listInventoryItems({}).some((i) => i.id === creditProd.id), 'deleted product hidden from list');
  assert.throws(() => suppliersRepo.deleteSupplier(dupSup.id), /before deleting/i);
  const clearSup = suppliersRepo.createSupplier({ name: 'Clear Supplier' });
  suppliersRepo.deleteSupplier(clearSup.id);
  assert(!suppliersRepo.listSuppliers().some((s) => s.id === clearSup.id), 'clear supplier deleted');
  expensesRepo.deleteStaff(dailyStaff.id);
  assert(!expensesRepo.listStaff(payMonth).some((s) => s.id === dailyStaff.id), 'deleted staff hidden from list');
  assert.throws(() => inventoryRepo.deleteReinvestmentFund(auditFund.id), /before deleting/i);
  inventoryRepo.releaseFromFund({ fundId: auditFund.id, amount: 700, idempotencyKey: 'audit-rel-all' });
  inventoryRepo.deleteReinvestmentFund(auditFund.id);
  assert(!inventoryRepo.listReinvestmentFunds().some((f) => f.id === auditFund.id), 'empty budget deleted');
  ok('safe deletes work across products, suppliers, staff, and budgets');

  // 27. forceArchive deletes an indebted supplier while preserving its payables
  const owedSup = suppliersRepo.createSupplier({ name: 'Owed Supplier', phone: '03009990000' });
  inventoryRepo.createInventoryItem({
    name: 'Owed Item',
    category: 'Drinks',
    unit: 'pcs',
    sellingPrice: 200,
    openingQty: 5,
    openingCost: 3000,
    supplierId: owedSup.id,
    paymentStatus: 'unpaid',
    accountId: cashId,
  });
  const owedLedger = suppliersRepo.getSupplierLedger(owedSup.id);
  assert(Number(owedLedger.outstandingBalance || 0) > 0, 'supplier has an outstanding balance');
  // Plain delete must be blocked when there's an outstanding balance
  assert.throws(() => suppliersRepo.deleteSupplier(owedSup.id), /outstanding|balance|before deleting/i);
  // forceArchive archives the supplier but keeps the payable alive
  const archived = suppliersRepo.deleteSupplier(owedSup.id, { forceArchive: true });
  assert.strictEqual(archived.deleted, true, 'forceArchive returns deleted flag');
  assert(!suppliersRepo.listSuppliers().some((s) => s.id === owedSup.id), 'archived supplier hidden from supplier list');
  const stillOwed = suppliersRepo.getSupplierLedger(owedSup.id);
  assert(Number(stillOwed.outstandingBalance || 0) > 0, 'forceArchive preserves supplier payables');
  ok('forceArchive archives indebted supplier while keeping payables intact');

  // 28. Staff salary cutting, underpayment (partial due), and overpayment (advance credit)
  const advStaff = expensesRepo.createStaff({ name: 'Salman Waiter', role: 'Waiter', monthlySalary: 20000, salaryDueDay: 1 });
  const afterCut = expensesRepo.addStaffDeduction({ staffId: advStaff.id, amount: 2000, reason: '2 days absent', payMonth });
  assert.strictEqual(afterCut.deduction_this_month, 2000);
  assert.strictEqual(afterCut.effective_salary, 18000);
  assert.strictEqual(afterCut.remaining_this_month, 18000);
  expensesRepo.payStaffSalary({ staffId: advStaff.id, payType: 'partial', amount: 10000, payMonth, accountId: cashId, idempotencyKey: 'salman-part-1' });
  const afterUnder = expensesRepo.listStaff(payMonth).find((s) => s.id === advStaff.id);
  assert.strictEqual(afterUnder.pay_status, 'partial');
  assert.strictEqual(afterUnder.remaining_this_month, 8000);
  assert.strictEqual(afterUnder.credit_balance, 0);
  expensesRepo.payStaffSalary({ staffId: advStaff.id, payType: 'advance', amount: 12000, payMonth, accountId: cashId, idempotencyKey: 'salman-over-1' });
  const afterOver = expensesRepo.listStaff(payMonth).find((s) => s.id === advStaff.id);
  assert.strictEqual(afterOver.pay_status, 'advance');
  assert.strictEqual(afterOver.remaining_this_month, 0);
  assert.strictEqual(afterOver.credit_balance, 4000);
  ok('staff cutting, underpayment (partial due), and overpayment (advance credit) compute accurately');

  // 29. Financial guards: per-account budget allocation & negative transfer/cash-out blocks
  accountsRepo.recordCashIn({ accountId: cashId, amount: 50000, description: 'Topup for financial guard test' });
  const lowAcct = accountsRepo.createAccount({ name: 'JazzCash Test', type: 'wallet', openingBalance: 1000 });
  const acctFund = inventoryRepo.createReinvestmentFund({ name: 'Wallet Budget', targetAmount: 5000 });
  assert.throws(
    () => inventoryRepo.allocateToFund({ fundId: acctFund.id, amount: 1500, accountId: lowAcct.id }),
    /Not enough free money/i
  );
  inventoryRepo.allocateToFund({ fundId: acctFund.id, amount: 600, accountId: lowAcct.id, idempotencyKey: 'acct-alloc-1' });
  assert.throws(
    () => inventoryRepo.allocateToFund({ fundId: acctFund.id, amount: 500, accountId: lowAcct.id }),
    /Not enough free money/i
  );
  assert.throws(
    () => accountsRepo.recordCashOut({ accountId: lowAcct.id, amount: 1500, description: 'Too much' }),
    /Not enough money/i
  );
  assert.throws(
    () => accountsRepo.transferBetweenAccounts({ fromAccountId: lowAcct.id, toAccountId: cashId, amount: 1500, description: 'Too much' }),
    /Not enough money/i
  );
  ok('per-account budget free-cash guard and cash-out/transfer overdraft blocks work accurately');

  console.log('\nAll 29 accounting & inventory integration checks passed.');
} finally {
  closeDatabase();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
