'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const CH = require('./ipc-channels');

// webUtils.getPathForFile is the modern (Electron 32+), non-deprecated
// way to resolve a File object picked in an <input type="file"> to a
// real absolute filesystem path. This app currently targets an older
// Electron, where that path is still available directly on the File
// object as `.path` - so we prefer webUtils when present and fall back
// to `.path` otherwise, meaning this keeps working across an Electron
// upgrade without any renderer-side changes.
let webUtils = null;
try {
  ({ webUtils } = require('electron'));
} catch (err) {
  webUtils = null;
}

/**
 * Every call goes through this single choke point. It unwraps the
 * { success, data } / { success:false, error } envelope from main.js
 * so renderer code can write plain:
 *
 *   try {
 *     const item = await window.pos.items.create({...});
 *   } catch (err) {
 *     showToast(err.message);
 *   }
 *
 * instead of manually checking `.success` after every single call.
 */
async function invoke(channel, ...args) {
  const response = await ipcRenderer.invoke(channel, ...args);
  if (!response || response.success !== true) {
    throw new Error((response && response.error) || `IPC call to "${channel}" failed.`);
  }
  return response.data;
}

// The ENTIRE surface the renderer can ever reach. There is no way
// for renderer code to call ipcRenderer.invoke() directly - it does
// not have ipcRenderer at all, only whatever we explicitly attach
// here via contextBridge. nodeIntegration is off, so there is also
// no require()/process/fs available in the renderer.
contextBridge.exposeInMainWorld('pos', {
  shifts: {
    open: (payload) => invoke(CH.SHIFT_OPEN, payload),
    close: (shiftId, payload) => invoke(CH.SHIFT_CLOSE, shiftId, payload),
    autoClose: (shiftId) => invoke(CH.SHIFT_AUTO_CLOSE, shiftId),
    getOpen: () => invoke(CH.SHIFT_GET_OPEN),
    list: (opts) => invoke(CH.SHIFT_LIST, opts),
    getSalesTotal: (shiftId) => invoke(CH.SHIFT_GET_SALES_TOTAL, shiftId),
  },

  items: {
    list: (opts) => invoke(CH.ITEM_LIST, opts),
    listCategories: () => invoke(CH.ITEM_LIST_CATEGORIES),
    create: (payload) => invoke(CH.ITEM_CREATE, payload),
    update: (id, payload) => invoke(CH.ITEM_UPDATE, id, payload),
    setAvailability: (id, isAvailable) => invoke(CH.ITEM_SET_AVAILABILITY, id, isAvailable),
    remove: (id) => invoke(CH.ITEM_DELETE, id),
    reorder: (orderedIds) => invoke(CH.ITEM_REORDER, orderedIds),
    uploadImage: (id, dataUrl) => invoke(CH.ITEM_UPLOAD_IMAGE, id, dataUrl),
    getImage: (relativePath) => invoke(CH.ITEM_GET_IMAGE, relativePath),
    renameCategory: (oldName, newName) => invoke(CH.ITEM_RENAME_CATEGORY, oldName, newName),
    deleteCategory: (categoryName, options) => invoke(CH.ITEM_DELETE_CATEGORY, categoryName, options),
  },
  seedGallery: {
    list: () => invoke(CH.SEED_GALLERY_LIST),
    getImage: (category, filename) => invoke(CH.SEED_GALLERY_GET_IMAGE, category, filename),
  },
  customGallery: {
    list: () => invoke(CH.CUSTOM_GALLERY_LIST),
    categories: () => invoke(CH.CUSTOM_GALLERY_CATEGORIES),
    add: (name, category, dataUrl) => invoke(CH.CUSTOM_GALLERY_ADD, name, category, dataUrl),
    getImage: (filename) => invoke(CH.CUSTOM_GALLERY_GET_IMAGE, filename),
    remove: (filename) => invoke(CH.CUSTOM_GALLERY_DELETE, filename),
  },

  orders: {
    create: (payload) => invoke(CH.ORDER_CREATE, payload),
    get: (orderId) => invoke(CH.ORDER_GET, orderId),
    listRecent: (opts) => invoke(CH.ORDER_LIST_RECENT, opts),
    listByRange: (opts) => invoke(CH.ORDER_LIST_BY_RANGE, opts),
    listByCustomer: (customerId, opts) => invoke(CH.ORDER_LIST_BY_CUSTOMER, customerId, opts),
    void: (orderId) => invoke(CH.ORDER_VOID, orderId),
    dangerCount: (opts) => invoke(CH.ORDER_DANGER_COUNT, opts),
    dangerDelete: (opts) => invoke(CH.ORDER_DANGER_DELETE, opts),
    listDeleted: (opts) => invoke(CH.ORDER_LIST_DELETED, opts),
    hardDelete: (orderIds) => invoke(CH.ORDER_HARD_DELETE, orderIds),
  },

  customers: {
    list: (opts) => invoke(CH.CUSTOMER_LIST, opts),
    upsert: (payload) => invoke(CH.CUSTOMER_UPSERT, payload),
    update: (customerId, payload) => invoke(CH.CUSTOMER_UPDATE, customerId, payload),
    remove: (customerId) => invoke(CH.CUSTOMER_DELETE, customerId),
    addAddress: (customerId, payload) => invoke(CH.CUSTOMER_ADD_ADDRESS, customerId, payload),
    get: (customerId) => invoke(CH.CUSTOMER_GET, customerId),
    getStats: (customerId) => invoke(CH.CUSTOMER_GET_STATS, customerId),
    listDuplicates: () => invoke(CH.CUSTOMER_LIST_DUPLICATES),
  },

  security: {
    isConfigured: () => invoke(CH.SECURITY_IS_CONFIGURED),
    setLock: (payload) => invoke(CH.SECURITY_SET_LOCK, payload),
    clearLock: () => invoke(CH.SECURITY_CLEAR_LOCK),
    verify: (candidate) => invoke(CH.SECURITY_VERIFY, candidate),
    getQuestion: () => invoke(CH.SECURITY_GET_QUESTION),
    verifyAnswer: (candidate) => invoke(CH.SECURITY_VERIFY_ANSWER, candidate),
    getLockType: () => invoke(CH.SECURITY_GET_LOCK_TYPE),
    getRecoveryChallenge: () => invoke(CH.SECURITY_GET_RECOVERY_CHALLENGE),
    verifyMasterKey: (candidateKey) => invoke(CH.SECURITY_VERIFY_MASTER_KEY, candidateKey),
  },

  settings: {
    getAll: () => invoke(CH.SETTINGS_GET_ALL),
    set: (entries) => invoke(CH.SETTINGS_SET, entries),
  },

  printer: {
    printReceipt: (orderId, opts) => invoke(CH.PRINTER_PRINT_RECEIPT, orderId, opts),
    getReceiptHtml: (orderId) => invoke(CH.PRINTER_GET_RECEIPT_HTML, orderId),
    listPrinters: () => invoke(CH.PRINTER_LIST_PRINTERS),
  },

  analytics: {
    getSummary: (range) => invoke(CH.ANALYTICS_GET_SUMMARY, range),
    getDeletedSummary: (range) => invoke(CH.ANALYTICS_GET_DELETED_SUMMARY, range),
  },

  files: {
    // Resolves a browser File object (e.g. from <input type="file">)
    // to an absolute path on disk, for handing off to Node/Electron
    // APIs that need a real filesystem path (like MessageMedia.fromFilePath).
    getPathForFile: (file) => {
      if (webUtils && typeof webUtils.getPathForFile === 'function') {
        return webUtils.getPathForFile(file);
      }
      return file && file.path ? file.path : null;
    },
  },

  backup: {
    getStatus: () => invoke(CH.BACKUP_GET_STATUS),
    runNow: () => invoke(CH.BACKUP_RUN_NOW),
    pickExternalFolder: () => invoke(CH.BACKUP_PICK_EXTERNAL),
    clearExternalFolder: () => invoke(CH.BACKUP_CLEAR_EXTERNAL),
    list: (locationId) => invoke(CH.BACKUP_LIST, locationId),
    restore: (locationId, fileName) => invoke(CH.BACKUP_RESTORE, locationId, fileName),
  },

  whatsapp: {
    init: () => invoke(CH.WHATSAPP_INIT),
    getStatus: () => invoke(CH.WHATSAPP_GET_STATUS),
    getLogs: () => invoke(CH.WHATSAPP_GET_LOGS),
    logout: () => invoke(CH.WHATSAPP_LOGOUT),
    getCampaignState: () => invoke(CH.WHATSAPP_GET_CAMPAIGN_STATE),
    startCampaign: (payload) => invoke(CH.WHATSAPP_START_CAMPAIGN, payload),
    resumeCampaign: () => invoke(CH.WHATSAPP_RESUME_CAMPAIGN),
    retryFailed: () => invoke(CH.WHATSAPP_RETRY_FAILED),
    stopCampaign: () => invoke(CH.WHATSAPP_STOP_CAMPAIGN),
    newCampaign: () => invoke(CH.WHATSAPP_NEW_CAMPAIGN),
    resolveUncertain: (action) => invoke(CH.WHATSAPP_RESOLVE_UNCERTAIN, action),
    // Push-only channel from main -> renderer. Returns an unsubscribe
    // function so a module can cleanly detach when it unmounts.
    onEvent: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on(CH.WHATSAPP_EVENT, listener);
      return () => ipcRenderer.removeListener(CH.WHATSAPP_EVENT, listener);
    },
    templates: {
      list: () => invoke(CH.WHATSAPP_TEMPLATE_LIST),
      create: (payload) => invoke(CH.WHATSAPP_TEMPLATE_CREATE, payload),
      update: (id, payload) => invoke(CH.WHATSAPP_TEMPLATE_UPDATE, id, payload),
      remove: (id) => invoke(CH.WHATSAPP_TEMPLATE_DELETE, id),
    },
    getImage: (relativePath) => invoke(CH.WHATSAPP_IMAGE_GET, relativePath),
  },

  accounts: {
    list: (opts) => invoke(CH.ACCOUNT_LIST, opts),
    create: (payload) => invoke(CH.ACCOUNT_CREATE, payload),
    rename: (payload) => invoke(CH.ACCOUNT_RENAME, payload),
    delete: (payload) => invoke(CH.ACCOUNT_DELETE, payload),
    cashIn: (payload) => invoke(CH.ACCOUNT_CASH_IN, payload),
    cashOut: (payload) => invoke(CH.ACCOUNT_CASH_OUT, payload),
    transfer: (payload) => invoke(CH.ACCOUNT_TRANSFER, payload),
    listTransactions: (filters) => invoke(CH.ACCOUNT_LIST_TXNS, filters),
    reconcile: (payload) => invoke(CH.ACCOUNT_RECONCILE, payload),
    listReconciliations: (filters) => invoke(CH.ACCOUNT_LIST_RECONCILIATIONS, filters),
  },

  inventory: {
    list: (filters) => invoke(CH.INVENTORY_LIST, filters),
    listCategories: () => invoke(CH.INVENTORY_LIST_CATEGORIES),
    addCategory: (name) => invoke(CH.INVENTORY_ADD_CATEGORY, name),
    renameCategory: (oldName, newName) => invoke(CH.INVENTORY_RENAME_CATEGORY, oldName, newName),
    deleteCategory: (categoryName, options) => invoke(CH.INVENTORY_DELETE_CATEGORY, categoryName, options),
    create: (payload) => invoke(CH.INVENTORY_CREATE, payload),
    update: (id, payload) => invoke(CH.INVENTORY_UPDATE, id, payload),
    deleteItem: (id) => invoke(CH.INVENTORY_DELETE, id),
    purchase: (payload) => invoke(CH.INVENTORY_PURCHASE, payload),
    purchaseBatch: (payload) => invoke(CH.INVENTORY_PURCHASE_BATCH, payload),
    adjust: (payload) => invoke(CH.INVENTORY_ADJUST, payload),
    listMovements: (filters) => invoke(CH.INVENTORY_LIST_MOVEMENTS, filters),
    listPurchases: (filters) => invoke(CH.INVENTORY_LIST_PURCHASES, filters),
    reinvestmentSummary: (filters) => invoke(CH.INVENTORY_REINVESTMENT, filters),
    setMenuLink: (payload) => invoke(CH.INVENTORY_SET_MENU_LINK, payload),
    listMenuLinks: () => invoke(CH.INVENTORY_LIST_MENU_LINKS),
    listFunds: () => invoke(CH.REINVEST_LIST_FUNDS),
    createFund: (payload) => invoke(CH.REINVEST_CREATE_FUND, payload),
    deleteFund: (id) => invoke(CH.REINVEST_DELETE_FUND, id),
    allocateFund: (payload) => invoke(CH.REINVEST_ALLOCATE, payload),
    transferFunds: (payload) => invoke(CH.REINVEST_TRANSFER, payload),
    releaseFund: (payload) => invoke(CH.REINVEST_RELEASE, payload),
    listFundTxns: (filters) => invoke(CH.REINVEST_LIST_TXNS, filters),
  },

  expenses: {
    record: (payload) => invoke(CH.EXPENSE_RECORD, payload),
    reverse: (expenseId) => invoke(CH.EXPENSE_REVERSE, expenseId),
    payCredit: (payload) => invoke(CH.EXPENSE_PAY_CREDIT, payload),
    list: (filters) => invoke(CH.EXPENSE_LIST, filters),
    listCategories: () => invoke(CH.EXPENSE_LIST_CATEGORIES),
    listStaff: (payMonth) => invoke(CH.EXPENSE_STAFF_LIST, payMonth),
    createStaff: (payload) => invoke(CH.EXPENSE_STAFF_CREATE, payload),
    deleteStaff: (id) => invoke(CH.EXPENSE_STAFF_DELETE, id),
    deductStaff: (payload) => invoke(CH.EXPENSE_STAFF_DEDUCT, payload),
    payStaffSalary: (payload) => invoke(CH.EXPENSE_STAFF_PAY, payload),
    addCategory: (name) => invoke(CH.EXPENSE_ADD_CATEGORY, name),
    renameCategory: (oldName, newName) => invoke(CH.EXPENSE_RENAME_CATEGORY, oldName, newName),
    deleteCategory: (categoryName, options) => invoke(CH.EXPENSE_DELETE_CATEGORY, categoryName, options),
  },

  suppliers: {
    list: () => invoke(CH.SUPPLIER_LIST),
    create: (payload) => invoke(CH.SUPPLIER_CREATE, payload),
    delete: (id, options) => invoke(CH.SUPPLIER_DELETE, id, options),
    getLedger: (supplierId) => invoke(CH.SUPPLIER_LEDGER, supplierId),
    recordAdvance: (payload) => invoke(CH.SUPPLIER_ADVANCE, payload),
    returnStock: (payload) => invoke(CH.SUPPLIER_RETURN, payload),
  },

  payables: {
    list: (filters) => invoke(CH.PAYABLE_LIST, filters),
    pay: (payload) => invoke(CH.PAYABLE_PAY, payload),
    listPayments: (filters) => invoke(CH.PAYABLE_LIST_PAYMENTS, filters),
  },

  reports: {
    getProfitAndLoss: (range) => invoke(CH.REPORT_PNL, range),
    getAlertsAndLeakage: (range) => invoke(CH.REPORT_ALERTS_LEAKAGE, range),
  },

  audit: {
    list: (filters) => invoke(CH.AUDIT_LIST, filters),
  },

  smartkodeAi: {
    getDashboard: (params) => invoke(CH.AI_DASHBOARD, params),
    runPrediction: (params) => invoke(CH.AI_PREDICT, params),
    listGoals: () => invoke(CH.AI_GOALS_LIST),
    saveGoal: (goal) => invoke(CH.AI_GOALS_SAVE, goal),
    deleteGoal: (id) => invoke(CH.AI_GOALS_DELETE, id),
    getSettings: () => invoke(CH.AI_GET_SETTINGS),
    saveSettings: (payload) => invoke(CH.AI_SAVE_SETTINGS, payload),
    testProvider: (provider) => invoke(CH.AI_TEST_PROVIDER, provider),
    ask: (payload) => invoke(CH.AI_ASK, payload),
    voiceParse: ({ audioBytes, mimeType, textOverride }) => invoke(CH.AI_VOICE_PARSE, { audioBytes, mimeType, textOverride }),
    voiceExecute: ({ intent, fields }) => invoke(CH.AI_VOICE_EXECUTE, { intent, fields }),
  },
});
