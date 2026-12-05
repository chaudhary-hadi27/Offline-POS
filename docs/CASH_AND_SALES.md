# Cash & Sales refactor (Admin Hub removed)

**Removed:** Admin Hub, Accounts, Inventory, Expenses & Payables, Suppliers, Analytics & Reports pages, their repositories, IPC channels, and the dock pin / drag logic.

**Added:** one simple **Cash & Sales** page - sales by menu category, cash box (opening / closing / difference), petty cash, time filters, Excel save + import, full-page History, and a "missing order" fix for cash differences.

**Dock:** fixed list, large icon with the page name under every icon. SmartKode AI opens from the Dashboard only.

**Data safety:** no table is dropped. Old accounts / expenses / stock tables stay in the database untouched. The old petty-cash balance is carried over once as the new opening balance.

**Behaviour changes to know**
- Stock is no longer deducted when an order is sold.
- SmartKode AI profit = sales minus petty-cash spending (plus any old expense history).
- Hidden Records shows History only (its Reports tab used the removed Analytics page).
- Voice assistant keeps "record expense" (goes to petty cash) and "create order"; purchases, stock items and staff pay were removed.
- New Order's "paid by" picker still works with the existing accounts; adding / renaming payment accounts is no longer possible from the UI.

**Licence catalogue (`electron/license/tiers.js`, not in the public repo):** remove pages `accounts`, `inventory`, `expenses`, `analytics`; add page `business` (Pro tier); remove the old `account:*` (except `account:list`), `inventory:*`, `reinvest:*`, `expense:*`, `supplier:*`, `payable:*`, `report:*`, `analytics:get-summary` channel rules; add `biz:*` channels (Pro tier).

**Tests:** `npm run db:test:business` (database rules) and `node --experimental-default-type=module --import ./qa/register-json.mjs qa/business-smoke.mjs` (page, needs `npm i --no-save jsdom@24`).

## Round 2 (sizes, notifications, categories, scenarios)
- **Sizes:** default UI size is now **Large** (existing installs get it once). Change it in Settings > Appearance or the top-bar sliders icon (Small / Medium / Large). Every page follows it.
- **Language switch removed.** One fixed style: simple English + short Roman Urdu hints.
- **Notifications:** bell in the top bar + one fixed row under it for the most important task. Cross hides the row; the task stays in the bell until done. The list is computed fresh (past day not counted, opening cash not confirmed, day ending soon, cash changed after counting, petty cash low).
- **Cash & Sales:** filters in the header; categories start empty (Add Category / Select All; 3-dot menu > Remove hides it from this page only).
- **Forgotten close:** the next day suggests an *estimated* opening (last counted cash + sales - expenses of the missed days). Counting the missed day later makes it exact.
- **Tests:** `npm run db:test:scenarios` (14 real-life scenarios).

## Round 3 (items view, accounts, notes, simpler wording)
- **Wording:** Roman Urdu removed from Cash & Sales, popups and notifications. Plain English only.
- **Cash & Sales:** Manage Categories (add from menu with Select All, or one by one; Remove only hides it here - no rename / delete). The page shows **items** of the added categories: sold + amount, max 5 rows, 3-dot menu to Hide, View All for the rest (with Unhide). Cash Box shows Opening, Closing and a big **Difference** (Rs 0 when matched or not counted yet). Tap **Total Sales** to see every order with cash received, change returned and note counts.
- **Accounts page (new, own dock item):** add / rename / make default / remove accounts (Cash in Hand, JazzCash, EasyPaisa, Bank) and see what came in through each. Remove only hides an account. Cash accounts count in the Cash Box; wallet and bank do not.
- **Complete Order popup:** change item quantities, note the cash the customer gave and the change returned (note by note, or "don't return"), and pick the number of receipts (default from Settings). Enter = exact payment. The cash that stays in the box is `received - returned` (or the bill when nothing was typed).
- **Licence catalogue:** re-add page `accounts` (Pro) and channels `account:create`, `account:rename`, `account:set-default`, `account:archive`, `biz:items`, `biz:sales`, `biz:accounts`.
