'use strict';

const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

// MUST run before whatsapp-web.js / puppeteer are required below.
// Puppeteer downloads its own Chromium browser at `npm install` time into
// a *cache folder outside node_modules* (normally the developer's own
// user-profile folder, e.g. C:\Users\<dev>\.cache\puppeteer). That cache
// is never part of the installed .exe, which is why WhatsApp connects
// fine on the developer's machine but fails with "Connection failed" on
// every machine that only ever ran the installer - Chromium simply isn't
// there to launch. In the PACKAGED app only, point Puppeteer at the copy
// of Chrome bundled into the installer (see scripts/download-chrome.js +
// package.json "extraResources") instead of that per-user cache folder.
// In dev, leave Puppeteer's normal per-user cache alone so `npm start`
// keeps working unchanged on whatever OS the developer is on.
if (app.isPackaged) {
  process.env.PUPPETEER_CACHE_DIR = path.join(process.resourcesPath, 'puppeteer-cache');
}

const CH = require('./ipc-channels');
const { initDatabase, getDb, closeDatabase } = require('./database/db');
const { createBackupManager } = require('./backup/backupService');
const whatsappTiming = require('./whatsapp/timing');
const { seedMenuIfEmpty, backfillMissingUrduNames } = require('./database/seedItems');

// Repositories - the ONLY place in the app that touches SQL.
const shiftsRepo = require('./database/repositories/shifts');
const itemsRepo = require('./database/repositories/items');
const seedGallery = require('./database/seedGallery');
const customGallery = require('./images/customGallery');
const ordersRepo = require('./database/repositories/orders');
const customersRepo = require('./database/repositories/customers');
const securityRepo = require('./database/repositories/security');
const settingsRepo = require('./database/repositories/settings');
const analyticsRepo = require('./database/repositories/analytics');
const whatsappMarketingRepo = require('./database/repositories/whatsappMarketing');
const accountsRepo = require('./database/repositories/accounts');
const inventoryRepo = require('./database/repositories/inventory');
const expensesRepo = require('./database/repositories/expenses');
const suppliersRepo = require('./database/repositories/suppliers');
const reportsRepo = require('./database/repositories/reports');
const auditRepo = require('./database/repositories/audit');
const smartkodeAiRepo = require('./database/repositories/smartkodeAi');
const aiService = require('./ai/aiService');
const { printReceipt, buildReceiptHtmlForOrder } = require('./print/printReceipt');
const { invalidatePaperWidthCache } = require('./print/printerCapabilities');
const { getOrCreateMachineId } = require('./security/machineId');
const { generateChallenge, verifyMasterKey } = require('./security/masterKeyRecovery');
const { saveItemImage, saveTemplateImage, getItemImageDataUrl, deleteItemImage } = require('./images/imageStore');
const whatsappService = require('./whatsapp/whatsappService');

const isDev = !app.isPackaged;

// Single instance lock: a POS app spawning twice would mean two
// processes writing to the same SQLite file. Refuse the second launch
// and focus the existing window instead.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow = null;
let machineId = null;
let userDataDir = null;
let backupManager = null;

// The window/taskbar icon while the app is running. Drop your logo at
// build/icon.png (see build/README.md) - this picks it up automatically,
// with no code changes needed. Falls back to Electron's default icon if
// the file isn't there yet, so this never breaks the dev build.
const windowIconPath = path.join(__dirname, '..', 'build', 'icon.png');

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#FFFFFF', // avoids a flash of black before first paint
    autoHideMenuBar: true,
    ...(fs.existsSync(windowIconPath) ? { icon: windowIconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, // renderer and preload run in separate JS worlds
      nodeIntegration: false, // renderer NEVER gets require()/Node access
      sandbox: false, // preload needs require('electron'); renderer itself stays sandboxed by contextIsolation
      webSecurity: true,
      spellcheck: false,
    },
  });

  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  // Typing safety net. On Windows, Electron can leave the page unable to take keyboard input (every text box,
  // including Search) after a NATIVE alert/confirm/prompt. The app uses its own dialogs (src/shell/confirmDialog.js),
  // and these two guards make sure that one slipping in again can never freeze typing:
  //  1. native dialogs are replaced by harmless stand-ins (logged, answered "no"),
  //  2. whenever the window gets focus back, keyboard focus is handed to the page again.
  mainWindow.webContents.on('dom-ready', () => {
    mainWindow.webContents
      .executeJavaScript(
        `(() => { const warn = (n) => console.error('[pos] native ' + n + '() is blocked: use confirmAction() from src/shell/confirmDialog.js');
          window.alert = () => warn('alert'); window.confirm = () => { warn('confirm'); return false; }; window.prompt = () => { warn('prompt'); return null; }; })();`
      )
      .catch(() => {});
  });
  mainWindow.on('focus', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.focus();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/**
 * Wraps every IPC handler in one consistent envelope so the renderer
 * never has to guess whether it's dealing with a rejected promise, a
 * thrown Error, or a raw value: it always gets { success, data } or
 * { success: false, error }.
 */
function safeHandle(channel, handler) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      const data = await handler(...args);
      return { success: true, data };
    } catch (err) {
      // Log full detail on the main-process side (visible in dev
      // tools / terminal), but only ever send the message string to
      // the renderer - never a raw stack trace or SQL text.
      console.error(`[IPC:${channel}]`, err);
      return { success: false, error: err.message || 'Unknown error' };
    }
  });
}

function registerIpcHandlers() {
  // ---------- Shifts ----------
  safeHandle(CH.SHIFT_OPEN, (payload) => shiftsRepo.openShift(payload));
  safeHandle(CH.SHIFT_CLOSE, (shiftId, payload) => shiftsRepo.closeShift(shiftId, payload));
  safeHandle(CH.SHIFT_AUTO_CLOSE, (shiftId) => shiftsRepo.autoCloseShift(shiftId));
  safeHandle(CH.SHIFT_GET_OPEN, () => shiftsRepo.getOpenShift());
  safeHandle(CH.SHIFT_LIST, (opts) => shiftsRepo.listShifts(opts));
  safeHandle(CH.SHIFT_GET_SALES_TOTAL, (shiftId) => shiftsRepo.getShiftSalesTotal(shiftId));

  // ---------- Items ----------
  safeHandle(CH.ITEM_LIST, (opts) => itemsRepo.listItems(opts));
  safeHandle(CH.ITEM_LIST_CATEGORIES, () => itemsRepo.listCategories());
  safeHandle(CH.ITEM_CREATE, ({ imageDataUrl, ...payload }) => {
    const item = itemsRepo.createItem(payload);
    if (!imageDataUrl) return item;
    // Image filename is keyed by item id, so the item must exist first.
    const imagePath = saveItemImage(userDataDir, item.id, imageDataUrl);
    return itemsRepo.setImage(item.id, imagePath);
  });
  safeHandle(CH.ITEM_UPDATE, (id, { imageDataUrl, removeImage, ...payload }) => {
    itemsRepo.updateItem(id, payload);
    if (imageDataUrl) {
      const imagePath = saveItemImage(userDataDir, id, imageDataUrl);
      return itemsRepo.setImage(id, imagePath);
    }
    if (removeImage) {
      const existing = itemsRepo.getItemById(id);
      deleteItemImage(userDataDir, existing?.image_path);
      return itemsRepo.setImage(id, null);
    }
    return itemsRepo.getItemById(id);
  });
  safeHandle(CH.ITEM_SET_AVAILABILITY, (id, isAvailable) => itemsRepo.setAvailability(id, isAvailable));
  safeHandle(CH.ITEM_DELETE, (id) => {
    const existing = itemsRepo.getItemById(id);
    itemsRepo.deleteItem(id);
    deleteItemImage(userDataDir, existing?.image_path);
    return true;
  });
  safeHandle(CH.ITEM_REORDER, (orderedIds) => itemsRepo.reorderItems(orderedIds));
  safeHandle(CH.ITEM_UPLOAD_IMAGE, (id, dataUrl) => {
    const imagePath = saveItemImage(userDataDir, id, dataUrl);
    return itemsRepo.setImage(id, imagePath);
  });
  safeHandle(CH.ITEM_GET_IMAGE, (relativePath) => getItemImageDataUrl(userDataDir, relativePath));
  safeHandle(CH.ITEM_RENAME_CATEGORY, (oldName, newName) => itemsRepo.renameCategory(oldName, newName));
  safeHandle(CH.ITEM_DELETE_CATEGORY, (categoryName, options) => itemsRepo.deleteCategory(categoryName, options));
  safeHandle(CH.SEED_GALLERY_LIST, () => seedGallery.listGallery());
  safeHandle(CH.SEED_GALLERY_GET_IMAGE, (category, filename) => seedGallery.getGalleryImageDataUrl(category, filename));
  safeHandle(CH.CUSTOM_GALLERY_LIST, () => customGallery.listImages(userDataDir));
  safeHandle(CH.CUSTOM_GALLERY_CATEGORIES, () => customGallery.listCategories(userDataDir));
  safeHandle(CH.CUSTOM_GALLERY_ADD, (name, category, dataUrl) => customGallery.addImage(userDataDir, name, category, dataUrl));
  safeHandle(CH.CUSTOM_GALLERY_GET_IMAGE, (filename) => customGallery.getImageDataUrl(userDataDir, filename));
  safeHandle(CH.CUSTOM_GALLERY_DELETE, (filename) => {
    customGallery.deleteImage(userDataDir, filename);
    return true;
  });

  // ---------- Orders ----------
  safeHandle(CH.ORDER_CREATE, (payload) => ordersRepo.createOrder(payload));
  safeHandle(CH.ORDER_GET, (orderId) => ordersRepo.getOrderWithItems(orderId));
  safeHandle(CH.ORDER_LIST_RECENT, (opts) => ordersRepo.listRecentOrders(opts));
  safeHandle(CH.ORDER_LIST_BY_RANGE, (opts) => ordersRepo.listOrdersByDateRange(opts));
  safeHandle(CH.ORDER_LIST_BY_CUSTOMER, (customerId, opts) => ordersRepo.listOrdersByCustomer(customerId, opts));
  safeHandle(CH.ORDER_VOID, (orderId) => ordersRepo.voidOrder(orderId));
  safeHandle(CH.ORDER_DANGER_COUNT, (opts) => ordersRepo.countOrdersInRange(opts));
  safeHandle(CH.ORDER_DANGER_DELETE, (opts) => ordersRepo.deleteOrdersInRange(opts));
  safeHandle(CH.ORDER_LIST_DELETED, (opts) => ordersRepo.listDeletedOrders(opts));
  safeHandle(CH.ORDER_HARD_DELETE, (orderIds) => ordersRepo.permanentlyDeleteOrders(orderIds));

  // ---------- Customers (secured - renderer-side route guard still required) ----------
  safeHandle(CH.CUSTOMER_LIST, (opts) => customersRepo.listCustomers(opts));
  safeHandle(CH.CUSTOMER_UPSERT, (payload) => customersRepo.upsertCustomer(payload));
  safeHandle(CH.CUSTOMER_UPDATE, (customerId, payload) => customersRepo.updateCustomer(customerId, payload));
  safeHandle(CH.CUSTOMER_DELETE, (customerId) => customersRepo.deleteCustomer(customerId));
  safeHandle(CH.CUSTOMER_ADD_ADDRESS, (customerId, payload) => customersRepo.addAddress(customerId, payload));
  safeHandle(CH.CUSTOMER_GET, (customerId) => customersRepo.getCustomerWithAddresses(customerId));
  safeHandle(CH.CUSTOMER_GET_STATS, (customerId) => customersRepo.getCustomerStats(customerId));
  safeHandle(CH.CUSTOMER_LIST_DUPLICATES, () => customersRepo.findDuplicateCustomerGroups());

  // ---------- Security gatekeeper ----------
  safeHandle(CH.SECURITY_IS_CONFIGURED, () => securityRepo.isLockConfigured());
  safeHandle(CH.SECURITY_SET_LOCK, (payload) => {
    const config = securityRepo.setLock(payload);
    // never leak hashes/salts back to the renderer
    const { credential_hash, credential_salt, security_answer_hash, security_answer_salt, ...safe } = config;
    return safe;
  });
  safeHandle(CH.SECURITY_CLEAR_LOCK, () => securityRepo.clearLock());
  safeHandle(CH.SECURITY_VERIFY, (candidate) => securityRepo.verifyCredential(candidate));
  safeHandle(CH.SECURITY_GET_QUESTION, () => securityRepo.getSecurityQuestion());
  safeHandle(CH.SECURITY_VERIFY_ANSWER, (candidate) => securityRepo.verifySecurityAnswer(candidate));
  safeHandle(CH.SECURITY_GET_LOCK_TYPE, () => securityRepo.getLockType());
  safeHandle(CH.SECURITY_GET_RECOVERY_CHALLENGE, () => generateChallenge(machineId).challenge);
  safeHandle(CH.SECURITY_VERIFY_MASTER_KEY, (candidateKey) => {
    const ok = verifyMasterKey(machineId, candidateKey);
    if (ok) securityRepo.clearLock(); // force a fresh lock to be set right after recovery
    return ok;
  });

  // ---------- Settings ----------
  safeHandle(CH.SETTINGS_GET_ALL, () => settingsRepo.getAllSettings());
  safeHandle(CH.SETTINGS_SET, (entries) => {
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new Error('Invalid settings.');
    // WhatsApp sending speed: safe limits and risk confirmation are enforced HERE,
    // not just on the screen (see whatsapp/timing.js).
    if (whatsappTiming.touchesTimingKeys(entries)) {
      entries = whatsappTiming.validateTimingEntries(entries, settingsRepo.getAllSettings());
    }
    const result = settingsRepo.setSettings(entries);
    // Settings (including which printer is selected) just changed - drop
    // any cached auto-detected paper width so the next print re-detects
    // rather than reusing a width that belonged to a previously-selected
    // printer. This runs at most once per Settings save, not per print,
    // so the small PowerShell cost on the next print is a non-issue.
    invalidatePaperWidthCache();
    return result;
  });

  // ---------- Printer ----------
  safeHandle(CH.PRINTER_PRINT_RECEIPT, (orderId, opts) => printReceipt(orderId, opts));
  safeHandle(CH.PRINTER_GET_RECEIPT_HTML, (orderId) => buildReceiptHtmlForOrder(orderId));
  safeHandle(CH.PRINTER_LIST_PRINTERS, async () => {
    if (!mainWindow) return [];
    // Real Electron API: asks Windows (or whatever OS) for every
    // printer it currently has installed, by name - this is what lets
    // Settings offer a picker instead of the admin typing an exact
    // printer name from memory.
    const printers = await mainWindow.webContents.getPrintersAsync();
    return printers.map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!p.isDefault }));
  });

  // ---------- Analytics ----------
  safeHandle(CH.ANALYTICS_GET_SUMMARY, (range) => analyticsRepo.getSummary(range));
  safeHandle(CH.ANALYTICS_GET_DELETED_SUMMARY, (range) => analyticsRepo.getDeletedSummary(range));

  // ---------- WhatsApp Bulk Deal Sender ----------
  // initClient()/logout() are idempotent from the renderer's point of
  // view - the Connect button can be clicked repeatedly without side
  // effects, and the real progress always arrives via the push-only
  // 'whatsapp:event' channel rather than the invoke's return value.
  safeHandle(CH.WHATSAPP_INIT, () => whatsappService.initClient(userDataDir));
  safeHandle(CH.WHATSAPP_GET_STATUS, () => whatsappService.getStatus());
  safeHandle(CH.WHATSAPP_GET_LOGS, () => whatsappService.getLogs());
  safeHandle(CH.WHATSAPP_LOGOUT, () => whatsappService.logout());
  safeHandle(CH.WHATSAPP_GET_CAMPAIGN_STATE, () => whatsappService.getCampaignState());
  safeHandle(CH.WHATSAPP_START_CAMPAIGN, (payload) => whatsappService.startCampaign(payload));
  safeHandle(CH.WHATSAPP_RESUME_CAMPAIGN, () => whatsappService.resumeCampaign());
  safeHandle(CH.WHATSAPP_RETRY_FAILED, () => whatsappService.retryFailedCampaign());
  safeHandle(CH.WHATSAPP_STOP_CAMPAIGN, () => whatsappService.stopCampaign());
  safeHandle(CH.WHATSAPP_NEW_CAMPAIGN, () => whatsappService.newCampaign());
  safeHandle(CH.WHATSAPP_RESOLVE_UNCERTAIN, (action) => whatsappService.resolveUncertain(String(action)));

  // ---------- WhatsApp Deal Sender: saved templates ----------
  // Mirrors the ITEM_CREATE / ITEM_UPDATE image-handling pattern above:
  // the DB row is created/updated first, then the (optional) image is
  // written to disk keyed by the now-known row id.
  safeHandle(CH.WHATSAPP_TEMPLATE_LIST, () => whatsappMarketingRepo.listTemplates());
  safeHandle(CH.WHATSAPP_TEMPLATE_CREATE, ({ imageDataUrl, ...payload }) => {
    const template = whatsappMarketingRepo.createTemplate(payload);
    if (!imageDataUrl) return template;
    const imagePath = saveTemplateImage(userDataDir, template.id, imageDataUrl);
    return whatsappMarketingRepo.setTemplateImage(template.id, imagePath);
  });
  safeHandle(CH.WHATSAPP_TEMPLATE_UPDATE, (id, { imageDataUrl, removeImage, ...payload }) => {
    whatsappMarketingRepo.updateTemplate(id, payload);
    if (imageDataUrl) {
      const imagePath = saveTemplateImage(userDataDir, id, imageDataUrl);
      return whatsappMarketingRepo.setTemplateImage(id, imagePath);
    }
    if (removeImage) {
      const existing = whatsappMarketingRepo.getTemplateById(id);
      deleteItemImage(userDataDir, existing?.image_path);
      return whatsappMarketingRepo.setTemplateImage(id, null);
    }
    return whatsappMarketingRepo.getTemplateById(id);
  });
  safeHandle(CH.WHATSAPP_TEMPLATE_DELETE, (id) => {
    const existing = whatsappMarketingRepo.getTemplateById(id);
    whatsappMarketingRepo.deleteTemplate(id);
    deleteItemImage(userDataDir, existing?.image_path);
    return true;
  });

  // ---------- Backup / restore ----------
  safeHandle(CH.BACKUP_GET_STATUS, () => backupManager.getStatus());
  safeHandle(CH.BACKUP_RUN_NOW, () => backupManager.runNow());
  safeHandle(CH.BACKUP_PICK_EXTERNAL, async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose a folder on a USB drive or another disk',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return backupManager.getStatus();
    return backupManager.setExternalDir(res.filePaths[0]);
  });
  safeHandle(CH.BACKUP_CLEAR_EXTERNAL, () => backupManager.clearExternalDir());
  safeHandle(CH.BACKUP_LIST, (locationId) => backupManager.list(locationId));
  safeHandle(CH.BACKUP_RESTORE, async (locationId, fileName) => {
    const result = await backupManager.restore(locationId, fileName);
    // The database file was swapped underneath the running app, so the
    // only safe next step is a clean restart (it re-runs migrations too).
    setTimeout(() => {
      app.relaunch();
      app.exit(0);
    }, 1200);
    return result;
  });

  // Generic relative-path -> data URL resolver (works for both
  // item-images/ and deal-images/ since it just joins userDataDir).
  safeHandle(CH.WHATSAPP_IMAGE_GET, (relativePath) => getItemImageDataUrl(userDataDir, relativePath));

  // Accounts & Petty Cash
  safeHandle(CH.ACCOUNT_LIST, (opts) => accountsRepo.listAccounts(opts));
  safeHandle(CH.ACCOUNT_CREATE, (payload) => accountsRepo.createAccount(payload));
  safeHandle(CH.ACCOUNT_RENAME, (payload) => accountsRepo.renameAccount(payload));
  safeHandle(CH.ACCOUNT_DELETE, (payload) => accountsRepo.deleteAccount(payload));
  safeHandle(CH.ACCOUNT_CASH_IN, (payload) => accountsRepo.recordCashIn(payload));
  safeHandle(CH.ACCOUNT_CASH_OUT, (payload) => accountsRepo.recordCashOut(payload));
  safeHandle(CH.ACCOUNT_TRANSFER, (payload) => accountsRepo.transferBetweenAccounts(payload));
  safeHandle(CH.ACCOUNT_LIST_TXNS, (filters) => accountsRepo.listAccountTransactions(filters));
  safeHandle(CH.ACCOUNT_RECONCILE, (payload) => accountsRepo.recordCashReconciliation(payload));
  safeHandle(CH.ACCOUNT_LIST_RECONCILIATIONS, (filters) => accountsRepo.listCashReconciliations(filters));

  // Inventory & Reinvestment
  safeHandle(CH.INVENTORY_LIST, (filters) => inventoryRepo.listInventoryItems(filters));
  safeHandle(CH.INVENTORY_LIST_CATEGORIES, () => inventoryRepo.listInventoryCategories());
  safeHandle(CH.INVENTORY_ADD_CATEGORY, (name) => inventoryRepo.addInventoryCategory(name));
  safeHandle(CH.INVENTORY_RENAME_CATEGORY, (oldName, newName) => inventoryRepo.renameInventoryCategory(oldName, newName));
  safeHandle(CH.INVENTORY_DELETE_CATEGORY, (categoryName, options) => inventoryRepo.deleteInventoryCategory(categoryName, options));
  safeHandle(CH.INVENTORY_CREATE, (payload) => inventoryRepo.createInventoryItem(payload));
  safeHandle(CH.INVENTORY_UPDATE, (id, payload) => inventoryRepo.updateInventoryItem(id, payload));
  safeHandle(CH.INVENTORY_DELETE, (id) => inventoryRepo.deleteInventoryItem(id));
  safeHandle(CH.INVENTORY_PURCHASE, (payload) => inventoryRepo.recordPurchase(payload));
  safeHandle(CH.INVENTORY_PURCHASE_BATCH, (payload) => inventoryRepo.recordPurchaseBatch(payload));
  safeHandle(CH.INVENTORY_ADJUST, (payload) => inventoryRepo.adjustStock(payload));
  safeHandle(CH.INVENTORY_LIST_MOVEMENTS, (filters) => inventoryRepo.listMovements(filters));
  safeHandle(CH.INVENTORY_LIST_PURCHASES, (filters) => inventoryRepo.listPurchases(filters));
  safeHandle(CH.INVENTORY_REINVESTMENT, (filters) => inventoryRepo.getReinvestmentSummary(filters));
  safeHandle(CH.INVENTORY_SET_MENU_LINK, (payload) => inventoryRepo.setMenuInventoryLink(payload));
  safeHandle(CH.INVENTORY_LIST_MENU_LINKS, () => inventoryRepo.listMenuInventoryLinks());
  safeHandle(CH.REINVEST_LIST_FUNDS, () => inventoryRepo.listReinvestmentFunds());
  safeHandle(CH.REINVEST_CREATE_FUND, (payload) => inventoryRepo.createReinvestmentFund(payload));
  safeHandle(CH.REINVEST_DELETE_FUND, (id) => inventoryRepo.deleteReinvestmentFund(id));
  safeHandle(CH.REINVEST_ALLOCATE, (payload) => inventoryRepo.allocateToFund(payload));
  safeHandle(CH.REINVEST_TRANSFER, (payload) => inventoryRepo.transferBetweenFunds(payload));
  safeHandle(CH.REINVEST_RELEASE, (payload) => inventoryRepo.releaseFromFund(payload));
  safeHandle(CH.REINVEST_LIST_TXNS, (filters) => inventoryRepo.listFundTxns(filters));

  // Expenses
  safeHandle(CH.EXPENSE_RECORD, (payload) => expensesRepo.recordExpense(payload));
  safeHandle(CH.EXPENSE_REVERSE, (expenseId) => expensesRepo.reverseExpense(expenseId));
  safeHandle(CH.EXPENSE_PAY_CREDIT, (payload) => expensesRepo.payCreditExpense(payload));
  safeHandle(CH.EXPENSE_LIST, (filters) => expensesRepo.listExpenses(filters));
  safeHandle(CH.EXPENSE_LIST_CATEGORIES, () => expensesRepo.listExpenseCategories());
  safeHandle(CH.EXPENSE_STAFF_LIST, (payMonth) => expensesRepo.listStaff(payMonth));
  safeHandle(CH.EXPENSE_STAFF_CREATE, (payload) => expensesRepo.createStaff(payload));
  safeHandle(CH.EXPENSE_STAFF_DELETE, (id) => expensesRepo.deleteStaff(id));
  safeHandle(CH.EXPENSE_STAFF_DEDUCT, (payload) => expensesRepo.addStaffDeduction(payload));
  safeHandle(CH.EXPENSE_STAFF_PAY, (payload) => expensesRepo.payStaffSalary(payload));
  safeHandle(CH.EXPENSE_ADD_CATEGORY, (name) => expensesRepo.addExpenseCategory(name));
  safeHandle(CH.EXPENSE_RENAME_CATEGORY, (oldName, newName) => expensesRepo.renameExpenseCategory(oldName, newName));
  safeHandle(CH.EXPENSE_DELETE_CATEGORY, (categoryName, options) => expensesRepo.deleteExpenseCategory(categoryName, options));

  // Suppliers & Payables
  safeHandle(CH.SUPPLIER_LIST, () => suppliersRepo.listSuppliers());
  safeHandle(CH.SUPPLIER_CREATE, (payload) => suppliersRepo.createSupplier(payload));
  safeHandle(CH.SUPPLIER_DELETE, (id, options) => suppliersRepo.deleteSupplier(id, options));
  safeHandle(CH.SUPPLIER_LEDGER, (supplierId) => suppliersRepo.getSupplierLedger(supplierId));
  safeHandle(CH.SUPPLIER_ADVANCE, (payload) => suppliersRepo.recordSupplierAdvance(payload));
  safeHandle(CH.SUPPLIER_RETURN, (payload) => suppliersRepo.returnToSupplier(payload));
  safeHandle(CH.PAYABLE_LIST, (filters) => suppliersRepo.listPayables(filters));
  safeHandle(CH.PAYABLE_PAY, (payload) => suppliersRepo.paySupplierPayable(payload));
  safeHandle(CH.PAYABLE_LIST_PAYMENTS, (filters) => suppliersRepo.listSupplierPayments(filters));

  // Financial Reports & Audit
  safeHandle(CH.REPORT_PNL, (range) => reportsRepo.getProfitAndLoss(range));
  safeHandle(CH.REPORT_ALERTS_LEAKAGE, (range) => reportsRepo.getAlertsAndLeakage(range));
  safeHandle(CH.AUDIT_LIST, (filters) => auditRepo.listAuditLogs(filters));

  // SmartKode AI & Business Intelligence
  safeHandle(CH.AI_DASHBOARD, (params) => smartkodeAiRepo.getAiDashboard(params));
  safeHandle(CH.AI_PREDICT, (params) => smartkodeAiRepo.runPrediction(params));
  safeHandle(CH.AI_GOALS_LIST, () => smartkodeAiRepo.listGoals());
  safeHandle(CH.AI_GOALS_SAVE, (goal) => smartkodeAiRepo.saveGoal(goal));
  safeHandle(CH.AI_GOALS_DELETE, (id) => smartkodeAiRepo.deleteGoal(id));
  safeHandle(CH.AI_GET_SETTINGS, () => aiService.getProviderSettings());
  safeHandle(CH.AI_SAVE_SETTINGS, (payload) => aiService.saveProviderSettings(payload));
  safeHandle(CH.AI_TEST_PROVIDER, (provider) => aiService.testProviderConnectivity(provider));
  safeHandle(CH.AI_ASK, (payload) => aiService.askAssistant(payload));
  safeHandle(CH.AI_VOICE_PARSE, ({ audioBytes, mimeType, textOverride }) => aiService.parseVoiceCommand({ audioBytes, mimeType, textOverride }));
  safeHandle(CH.AI_VOICE_EXECUTE, ({ intent, fields }) => aiService.executeVoiceAction({ intent, fields }));
}

app.whenReady().then(async () => {
  userDataDir = app.getPath('userData');
  initDatabase(userDataDir);
  seedMenuIfEmpty(itemsRepo);
  backfillMissingUrduNames(itemsRepo);
  machineId = getOrCreateMachineId(userDataDir);

  // Automatic offline backup: runs shortly after the POS starts (when
  // the last good backup is older than 12h) and re-checks hourly. See
  // electron/backup/backupService.js for the design.
  let defaultBackupParent;
  try {
    defaultBackupParent = app.getPath('documents');
  } catch {
    defaultBackupParent = userDataDir;
  }
  backupManager = createBackupManager({
    getDb,
    userDataDir,
    defaultLocalDir: defaultBackupParent,
    appVersion: app.getVersion(),
    closeDb: closeDatabase,
    reopenDb: () => initDatabase(userDataDir),
    log: (msg, err) => console.error(msg, err || ''),
  });
  backupManager.start();

  registerIpcHandlers();
  createWindow();

  // Every WhatsApp status/progress event is pushed to whichever window
  // is currently open. If the window is ever recreated (macOS-style
  // activate flow) this still points at the live instance because it
  // re-reads `mainWindow` on every call rather than capturing it once.
  // The sender gets the RAW saved settings and resolves them itself (whatsapp/timing.js) before every wait.
  whatsappService.setTimingProvider(() => settingsRepo.getAllSettings());

  whatsappService.setEventSink((payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(CH.WHATSAPP_EVENT, payload);
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('window-all-closed', () => {
  // Windows/Linux: quit fully. (macOS convention of staying resident
  // doesn't matter here since this ships as a Windows .exe.)
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (backupManager) backupManager.stop();
  closeDatabase();
  whatsappService.stopCampaign();
  whatsappService.flushCampaignState();
});
