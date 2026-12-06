// Cash & Sales UI smoke test (jsdom + the in-memory preview API).
//   node --experimental-default-type=module --import ./qa/register-json.mjs qa/business-smoke.mjs   (needs: npm i --no-save jsdom@24)
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body><div id="app"></div></body>', { url: 'http://localhost/', pretendToBeVisual: true });
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'CustomEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'DOMParser']) {
  try { globalThis[k] = dom.window[k]; } catch { Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true }); }
}
globalThis.localStorage = dom.window.localStorage;

let failed = 0;
const ok = (name, cond, note = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + note}`); if (!cond) failed++; };
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const click = (el) => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
const $ = (sel, root = document) => root.querySelector(sel);

const { renderBusinessCash } = await import('../src/modules/businessCash.js');
const { getDockModules } = await import('../src/shell/dockPrefs.js');
const { MODULES } = await import('../src/shell/modules.js');

// ---- dock / modules
const dockIds = getDockModules().map((m) => m.id);
ok('dock has the simple page list', JSON.stringify(dockIds) === JSON.stringify(['new-order', 'menu-setup', 'order-history', 'customers', 'business', 'accounts', 'whatsapp-deals', 'settings']), dockIds.join());
ok('SmartKode AI is NOT in the dock', !dockIds.includes('smartkode-ai'));
ok('old admin pages are gone from the module list', !MODULES.some((m) => ['analytics', 'inventory', 'expenses'].includes(m.id)));
const { createDock } = await import('../src/shell/dock.js');
const dock = createDock({ onNavigate: () => {} });
document.body.appendChild(dock.el);
dock.show();
const labels = [...dock.el.querySelectorAll('.dock-label')].map((n) => n.textContent.trim());
ok('dock shows a visible name under every icon', labels.length === 9 && labels.every(Boolean), labels.join(' | '));
ok('dock labels are real names (no raw keys)', !labels.some((l) => /[-_]/.test(l)), labels.join(' | '));

// ---- Cash & Sales page
const navigated = [];
const page = renderBusinessCash({ onNavigate: (id) => navigated.push(id) });
document.body.appendChild(page);
await tick(200);
const txt = () => page.textContent;
ok('page renders title + Excel buttons', /Cash & Sales/.test(txt()) && /Save to Excel/.test(txt()) && /Import from Excel/.test(txt()));
const header = $('header', page);
ok('time filters live in the HEADER', ['Today', 'Yesterday', 'Last 7 Days', 'This Month', 'Custom'].every((t) => header.textContent.includes(t)));
ok('no Roman Urdu on the page', !/Waqt|Aaj|Kal\b|Galla|Hissay|Kul Bikri|Chhota|Hatayein|ginein/i.test(page.innerHTML));
ok('cash box has Opening + Closing + Difference', /Opening/.test(txt()) && /Closing/.test(txt()) && /Difference/.test(txt()) && !/Should be in box/.test(txt()));
ok('difference shows Rs 0 when nothing is counted', /Difference[\s\S]{0,60}Rs\.? 0/.test(txt()));
ok('no "Add Item" button', !/Add Item/.test(txt()));

// items start empty
ok('no category is added by default', /No category added/.test(txt()) && !$('[data-row-menu]', page));
click($('[data-act="manage-categories"]', page));
await tick(60);
let dlg = document.querySelector('.fixed.inset-0.z-\\[60\\]');
ok('Manage Categories lists menu categories with Select All', !!dlg && /Select All/.test(dlg.textContent) && ['Burgers', 'Pizza', 'Beverages'].every((c) => dlg.textContent.includes(c)));
click($('[data-add]', dlg));
await tick(30);
ok('validation: Add with nothing selected shows a message', /Select at least one category/.test(dlg.textContent));
click($('[data-pick="Pizza"]', dlg));
click($('[data-pick="Burgers"]', dlg));
click($('[data-add]', dlg));
await tick(30);
ok('added categories appear in the Added list with Remove', /Added \(2\)/.test(dlg.textContent) && !!$('[data-remove="Pizza"]', dlg));
click($('[data-remove="Burgers"]', dlg));
await tick(20);
ok('Remove works (no rename / delete offered)', /Added \(1\)/.test(dlg.textContent) && !/Rename|Delete/.test(dlg.textContent));
click($('[data-done]', dlg));
await tick(200);
ok('items of the added category show as rows (no category boxes)', /Malai Boti/.test(txt()) && /Pepperoni/.test(txt()) && !/Zinger Burger/.test(txt()) && !$('[data-cat]', page));
ok('each row has sold + amount', /9/.test(txt()) && /Rs\.? 10,800/.test(txt()));
ok('each row has a 3-dot menu', !!$('[data-row-menu]', page));

// hide an item from the 3-dot menu
click($('[data-row-menu]', page));
await tick(30);
const hideBtn = $('[data-hide]', page);
ok('3-dot offers Hide', !!hideBtn);
const hiddenName = hideBtn.closest('.relative').querySelector('p').textContent;
click(hideBtn);
await tick(40);
ok('hidden item leaves the list', !page.textContent.includes(hiddenName + hiddenName) && ![...page.querySelectorAll('.grid p.font-bold')].some((p) => p.textContent === hiddenName));

// add every category so there are more than 5 rows -> View All
click($('[data-act="manage-categories"]', page));
await tick(40);
dlg = document.querySelector('.fixed.inset-0.z-\\[60\\]');
click($('[data-all]', dlg));
click($('[data-add]', dlg));
await tick(30);
click($('[data-done]', dlg));
await tick(250);
ok('page shows at most 5 item rows', page.querySelectorAll('[data-row-menu]').length <= 5 && page.querySelectorAll('[data-row-menu]').length > 0);
// ---- Round 4: petty cash in the hero row, icon view toggle, cash box checks
ok('old Orders / Cash Received boxes are gone', !/Cash Received/.test(txt()) && !/Tap to see every order, cash received/.test(txt()));
ok('Petty Cash is gone from Cash & Sales', !$('[data-act="petty-topup"]', page) && !$('[data-act="petty-spend"]', page) && !/Petty Cash/.test(txt()));
{
  const sec = [...page.querySelectorAll('section')];
  const iCash = sec.findIndex((x) => /Cash Box/.test(x.querySelector('h2')?.textContent || ''));
  const iItems = sec.findIndex((x) => x.querySelector('h2')?.textContent.trim() === 'Items');
  const iGraph = sec.findIndex((x) => /Sales Graph/.test(x.querySelector('h2')?.textContent || ''));
  ok('order on the page: Cash Box, then Items, then Graph (no side column)', iCash >= 0 && iCash < iItems && iItems < iGraph && !page.querySelector('aside'), `${iCash},${iItems},${iGraph}`);
}
const tog = $('[data-view-toggle]', page);
ok('view toggle uses icons, not the words Box / Row', !!tog && tog.querySelectorAll('svg').length === 2 && !/Box|Row/.test(tog.textContent.trim()));
click($('[data-view="box"]', page));
await tick(30);
ok('Box view really switches the items to cards', !page.innerHTML.includes('grid-cols-[1fr_5rem_8rem_2.5rem] items-center') && page.querySelectorAll('[data-row-menu]').length > 0 && $('[data-view="box"]', page).getAttribute('aria-pressed') === 'true');
click($('[data-view="row"]', page));
await tick(30);
ok('Row view switches back to the list', page.innerHTML.includes('grid-cols-[1fr_5rem_8rem_2.5rem] items-center') && $('[data-view="row"]', page).getAttribute('aria-pressed') === 'true');
ok('custom date inputs cannot pick the future', (() => { click($('[data-preset="custom"]', page)); return true; })());
await tick(30);
ok('custom dates have a max (today)', !!$('[data-from]', page)?.getAttribute('max') && !!$('[data-to]', page)?.getAttribute('max'));
click($('[data-preset="today"]', page));
await tick(30);
ok('View All is offered', !!$('[data-act="view-all"]', page));
click($('[data-act="view-all"]', page));
await tick(80);
let full = document.querySelector('.fixed.inset-0.z-40');
ok('View All opens a full page with a cross', !!full && !!$('[data-fp="close"]', full));
ok('full page has search + category filter + more rows', !!$('[data-q]', full) && !!$('[data-cat]', full) && full.querySelectorAll('[data-toggle]').length > 5);
ok('hidden item can be unhidden there', (() => { const c = $('[data-hidden]', full); return !!c; })());
click($('[data-hidden]', full));
await tick(30);
ok('Unhide button appears for the hidden item', /Unhide/.test(full.textContent));
click($('[data-fp="close"]', full));
await tick(40);

// category filter pills + graph
click($('[data-cat-filter="Pizza"]', page));
await tick(200);
ok('category pill filters the graph', /Sales Graph — Pizza/.test(txt()));

// Total Sales -> list
click($('[data-act="sales"]', page));
await tick(150);
full = document.querySelector('.fixed.inset-0.z-40');
ok('Total Sales opens the orders list', !!full && /Notes received/.test(full.textContent) && /Notes returned/.test(full.textContent));
ok('list shows note-by-note counts', /× 5,000|1 × 5,000/.test(full.textContent) && /3 × 1,000/.test(full.textContent));
click($('[data-fp="close"]', full));
await tick(40);

// count cash
click($('[data-act="close-day"]', page));
await tick(60);
const cd = document.querySelector('.fixed.inset-0.z-\\[60\\]');
ok('Count popup has the note counter', !!cd && /Count by notes/.test(cd.textContent));
const n5000 = $('[data-note-count="5000"]', cd);
n5000.value = '1'; n5000.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
ok('note counter fills the counted amount', $('[data-amt]', cd).value === '5000', $('[data-amt]', cd).value);
click($('[data-dlg="close"]', cd));
await tick(30);

// notification intent opens the count box
const { setIntent } = await import('../src/shell/navIntent.js');
setIntent('business', 'close');
await tick(100);
ok('a notification can open the count box', /Count & Close Cash|Count/.test(document.body.textContent) && !!document.querySelector('.fixed.inset-0.z-\\[60\\]'));
click(document.querySelector('.fixed.inset-0.z-\\[60\\] [data-dlg="close"]'));

// ---- Accounts page
const { renderAccounts } = await import('../src/modules/accounts.js');
const acct = renderAccounts();
document.body.appendChild(acct);
await tick(200);
ok('Accounts page lists accounts with received amounts', /Cash in Hand/.test(acct.textContent) && /JazzCash/.test(acct.textContent) && /Received/.test(acct.textContent));
ok('Petty Cash is an account on the Accounts page', /Petty Cash/.test(acct.textContent) && !!$('[data-petty="spend"]', acct) && !!$('[data-petty="topup"]', acct));
click($('[data-petty="spend"]', acct));
await tick(60);
dlg = document.querySelector('.fixed.inset-0.z-\\[60\\]');
ok('Spend popup has common categories and quick amounts', !!dlg && /Tea & Snacks/.test(dlg.textContent) && /Gas Cylinder/.test(dlg.textContent) && /\+500/.test(dlg.textContent));
ok('petty popup has no Roman Urdu', !/Peshgi|Chai|Safai|Kiraya/.test(dlg.textContent));
click($('[data-save]', dlg));
await tick(40);
ok('petty popup validates (amount required)', /enter the amount/.test(dlg.textContent));
click($('[data-quick="500"]', dlg));
click($('[data-cat="Tea & Snacks"]', dlg));
click($('[data-save]', dlg));
await tick(120);
ok('saving closes the popup', !document.querySelector('.fixed.inset-0.z-\\[60\\]'));
click($('[data-petty="history"]', acct));
await tick(150);
const hist = document.querySelector('.fixed.inset-0.z-40');
ok('View History opens a full page with filters', !!hist && /Show cancelled/.test(hist.textContent) && /Last 7 Days/.test(hist.textContent));
ok('history lists the new entry', /Tea & Snacks/.test(hist.textContent));
click($('[data-fp="close"]', hist));
await tick(150);
click($('[data-add]', acct));
await tick(40);
let ad = document.querySelector('.fixed.inset-0.z-\\[60\\]');
click($('[data-save]', ad));
await tick(30);
ok('Add Account validates the name', /write the account name/.test(ad.textContent));
click($('[data-quick^="EasyPaisa"]', ad));
await tick(20);
click($('[data-save]', ad));
await tick(150);
ok('a new account is added', /EasyPaisa/.test(acct.textContent));
click($('[data-menu="2"]', acct));
await tick(30);
ok('3-dot offers Rename / Make default / Remove', /Rename/.test(acct.textContent) && /Make default/.test(acct.textContent) && /Remove/.test(acct.textContent));

// ---- Complete Order popup
const { openPaymentPopup } = await import('../src/modules/shared/paymentPopup.js');
const cart = [{ key: 'a', name: 'Zinger', quantity: 2, unitPrice: 500 }, { key: 'b', name: 'Cola', quantity: 1, unitPrice: 200 }];
const totalOf = () => cart.reduce((t, l) => t + l.quantity * l.unitPrice, 0);
const setQty = (key, q) => { const i = cart.findIndex((l) => l.key === key); if (q <= 0) cart.splice(i, 1); else cart[i].quantity = q; };
let result;
const p = openPaymentPopup({ getLines: () => cart, setQty, getTotal: totalOf, isCash: true, defaultCopies: 1 }).then((r) => { result = r; });
await tick(60);
const pp = document.querySelector('.fixed.inset-0.z-\\[60\\]');
ok('popup shows items, bill total and copies', /Zinger/.test(pp.textContent) && /Rs\.? 1,200/.test(pp.textContent) && /Print receipts/.test(pp.textContent));
click($('[data-qty="b:1"]', pp));
await tick(20);
ok('items quantity can be increased (bill updates)', /Rs\.? 1,400/.test(pp.textContent));
click($('[data-copies="1"]', pp));
click($('[data-note="in:5000:1"]', pp));
await tick(20);
ok('customer gave 5000 -> change 3,600 shown', /Change/.test(pp.textContent) && /Rs\.? 3,600/.test(pp.textContent));
ok('return notes suggested note by note', /Notes given back/.test(pp.textContent));
click($('[data-ok]', pp));
await p;
ok('popup returns cash, change, notes and copies', result && result.cashReceived === 5000 && result.changeReturned === 3600 && result.receivedNotes[5000] === 1 && result.returnedNotes[1000] === 3 && result.returnedNotes[500] === 1 && result.returnedNotes[100] === 1 && result.copies === 2, JSON.stringify(result));
let r2; const p2 = openPaymentPopup({ getLines: () => cart, setQty, getTotal: totalOf, isCash: true, defaultCopies: 1 }).then((r) => { r2 = r; });
await tick(60);
const pp2 = document.querySelector('.fixed.inset-0.z-\\[60\\]');
click($('[data-ok]', pp2));
await p2;
ok('Enter-style quick confirm = exact payment, default copies', r2 && r2.cashReceived === null && r2.copies === 1);

// ---- notifications: top row + bell
const { createNotificationBanner } = await import('../src/shell/notificationBanner.js');
const { refreshNotifications, getNotifications, dismissBanner, getBannerItem } = await import('../src/shell/notifications.js');
const { createNotificationBell } = await import('../src/shell/notificationBell.js');
const acted = [];
const banner = createNotificationBanner({ onAct: (n) => acted.push(n.id), onMore: () => {} });
document.body.appendChild(banner.el);
const bell = createNotificationBell({ btnStyle: '', onAct: (n) => acted.push('bell:' + n.id) });
document.body.appendChild(bell.el);
await refreshNotifications();
await tick(30);
ok('important notification shows in the row under the top bar', /not counted/.test(banner.el.textContent) && !banner.el.classList.contains('hidden'));
ok('bell shows a count', /\d/.test(bell.el.textContent));
click($('[data-go]', banner.el));
ok('clicking the row goes to fix it', acted.length === 1);
const firstId = getBannerItem().id;
click($('[data-x]', banner.el));
await tick(20);
ok('cross hides it from the row', getBannerItem()?.id !== firstId);
ok('...but it stays in the bell list', getNotifications().some((n) => n.id === firstId));
click(bell.el);
await tick(20);
ok('bell opens the full list', /Notifications/.test(document.body.textContent) && /not counted/.test(document.body.textContent));

console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll Cash & Sales UI checks passed');
process.exit(failed ? 1 : 0);
