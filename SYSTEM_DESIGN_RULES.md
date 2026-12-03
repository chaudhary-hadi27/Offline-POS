# Restaurant POS — System Design & Scalability Rules

These rules keep the application fast, crash-free, and responsive even after years of daily restaurant orders, expenses, stock movements, and customer records.

## 1. Database & Storage Layer
- **SQLite WAL Mode + Foreign Keys**: Enabled in `electron/database/db.js` (`journal_mode = WAL`, `synchronous = NORMAL`, `temp_store = MEMORY`) so reads never block writes.
- **Indexed Queries Only**: Every high-growth table (`orders`, `account_transactions`, `inventory_movements`, `expenses`, `audit_logs`, `customers`) must have indexes on its primary filter/sort columns (`created_at DESC`, `expense_date DESC`, `phone_normalized`, `deleted_at`).
- **Bounded Queries (`LIMIT` / Cursor / Date Range)**: Backend list queries must never return unbounded millions of rows to the renderer. Use `LIMIT` (default 150–200), cursor pagination (`customers.js`), or date ranges (`orders.js`, `reports.js`).
- **Atomic Transactions & Idempotency**: Multi-table financial operations (sales, purchases, supplier payments, transfers, reconciliations) must execute inside `db.transaction(() => ...)` and use `idempotency_key` where duplicate submissions could occur.

## 2. Frontend Rendering & Lazy Loading
- **Shared Pagination (`src/modules/shared/pagination.js`)**: Every data table (`Expenses`, `Inventory`, `Accounts`, `Analytics`, `Customers`) must render only the active page slice (`paginateArray(rows, page, pageSize)`, default `50` rows) via `renderPaginationBarHtml` + `wirePaginationBar` instead of mounting thousands of DOM nodes at once.
- **Cursor / Load-More for Long Lists**: Customer directories and order history load incrementally (`limit: 20` / `24h` rolling window) with explicit pagination controls.
- **Debounced Search**: High-frequency `input` search handlers should avoid firing full-table reloads on every keystroke where possible, and keep DOM updates localized.
- **Image Caching (`src/modules/shared/imageCache.js`)**: Menu thumbnails are resized on import (`imageResize.js`) and cached in memory rather than decoding full-resolution images on every render.

## 3. Input & UX Reliability
- **Whole-Value Selection on Focus**: Numeric inputs auto-select their current value on focus (`app.js` global `focusin` handler + `numpadPopup.js`) so typing `50` replaces `0` cleanly instead of producing `050`.
- **No `window.prompt` / `window.confirm`**: Electron blocks native `prompt()`. Always use styled inline expanders (`categoryManager.js`) or shared modals (`confirmDialog.js`, `numpadPopup.js`).
- **Lifecycle Cleanup**: Every module returning a root element with `document` listeners or timers must expose `root._cleanup()` so `router.js` detaches them on route change, preventing memory leaks.
