# CHANGES - trusted online date for the license calendar (branch `feat/license-online-time`)

Base: `fix/license-evidence-cap` @ 6afe994 (evidence-cap fix included)  ->  this commit 86d7adf (zip = that commit, nothing uncommitted).
Not pushed, not merged to `main`.

## What it does (plain words)
When the PC is online, the POS asks 3 big websites (google.com, cloudflare.com, microsoft.com) what day it is, using only
the date in their normal HTTPS answer (a bare HEAD request, no customer data). If at least 2 of them agree within 2 minutes,
that real date becomes the POS calendar (T) - it may move forward OR backward. This heals a calendar that is 7 days ahead
(after a wrong PC clock) or stuck far in the future (e.g. 2030), without a repair code. Offline, or if the answers are not
trustworthy, nothing changes and the POS behaves exactly as before.

Rules implemented: parallel HEAD with 5 s timeout per site (Node `https`, no new dependency; TLS certificates are verified);
>= 2 agreeing sources (median used), else ignored silently; ignored if older than `APP_MIN_DATE` (this build, 2026-11-22) or
older than a license issue date already seen; first check ~10 s after start, then every 6 h, timers unref'd and cleared on
shutdown, also running while the POS is locked/expired; status shows `lastOnlineSyncAt` and `onlineSyncState`
("never" | "ok" | "failed"); the License screen shows one read-only line ("Date verified online: ..." / "Not verified yet").

## Files changed
| File | Change |
|---|---|
| `electron/license/onlineTime.js` | NEW. Host list, `APP_MIN_DATE`, the real https fetch, and the 2-of-3 agreement rule. |
| `electron/license/licenseManager.js` | Injectable `fetchHttpDate` option; `syncOnlineTime()`; `startOnlineSync()`; `stop()` also clears the sync timers; optional saved field `ol`; two new status fields; header comment updated. |
| `electron/main.js` | +1 line: `licenseManager.startOnlineSync()` after `start()`. (`stop()` was already called on quit.) |
| `src/modules/settings.js` | +1 line: read-only "Date verified online" text on the License screen. |
| `qa/license-qa.js` | New group O01-O10 + a default-off fetch hook in the `world()` helper (QA never touches the network). No existing test was edited. |

Not touched: IPC channel list, preload, tiers.js, licenseFormat.js, activation/repair logic, `applyEvidence`, MAX_GAP,
grace/lock behaviour, DB schema, WhatsApp code, dependencies.

Storage: the saved calendar record gets ONE optional field `ol` (time of the last good online check). Records without it
still load; older app versions ignore it and keep reading the same file.

## Test results (base branch vs this branch)
| Suite | Before | After |
|---|---|---|
| `node electron/license/__selftest_license__.js` | 36 / 36 | 36 / 36 |
| `node qa/license-qa.js` | 180 pass, 0 fail, 12 limits | **207 pass, 0 fail, 13 limits** (+27 new checks, +1 measured limit O10) |
| `node electron/license/__redteam_license__.js` | 13 blocked, 4 loopholes, 3 limits, 1 accepted | identical (every line identical) |
| `node qa/whatsapp-license-qa.js` / `whatsapp-timing-qa.js` | pass / pass | pass / pass |
| `node qa/release-check-qa.js` | fails (existing) | fails identically |

New tests O01-O10: T 7 days ahead; T stuck in 2030 (expired -> active); 2-of-3 agree / median / exactly 120 s accepted;
1 source, 121 s apart, all disagree, all fail/throw ignored without error; asks exactly the 3 https hosts once with the 5 s
timeout; date older than the build / older than a license ignored (+ control); 40 days offline; PC clock +1 year with wrong-dated
orders and backups (T real, warning shown, license active); restart after a sync; saved-record format and old-record loading;
timer works while locked; stop() cancels / discards an in-flight check; timers do not keep the process alive.
Checked against deliberately broken code (sync disabled, accept 1 source, no 120 s window, no iat rule, no APP_MIN_DATE rule,
no saving, no shutdown guard, no unref): each is caught by at least one new test.
The real https code was also exercised against local TLS servers (Date parsed, missing Date, hang -> null at the timeout, refused,
untrusted certificate rejected). The three real hosts could not be reached from the build sandbox: please confirm on one shop PC.

## Known limitations
1. **Orders stamped while the PC clock was wrong can undo a +7-day heal (QA O10).** `applyEvidence` is unchanged by design: an
   order/backup up to 10 days ahead of T still raises T. If the shop sold during the wrong-clock week, the newest order carries
   that date and re-raises T on the next minute refresh, until a newer order exists or that date passes. A heal is complete when no
   such order exists (O01, O02 and the 2030 case, where the dates are too far ahead to count). Suggested follow-up (needs approval):
   also cap evidence at the last online-verified time + 10 days.
2. A forged Date header would need a broken TLS connection (e.g. a PC with an attacker's root certificate in the middle). In that
   case T could be moved BACK as far as the newest license issue date. This is inherent to "online time may move T backward".
3. Offline behaviour is unchanged: the evidence cap limits (10-day rollback protection) still apply while offline.
4. A second (paused) license that was frozen while T was wrong keeps its frozen value until it is resumed.
5. PCs behind a proxy / firewall that blocks the 3 hosts simply never verify ("Not verified yet"); nothing breaks.
6. `APP_MIN_DATE` must be bumped at every release. `docs/LICENSING_GUIDE.md` was not updated (still describes the pre-sync clock).

## How to run
Extract into an empty folder, `npm install`, then `npm run db:test:license`, `npm run qa:license`, `npm run license:redteam`.
(No `package-lock.json` in the zip: it is git-ignored in this project.)

## Roll back
- With git: `git revert 86d7adf`, or `git checkout fix/license-evidence-cap` / `main`.
- Without git: restore the previous zip, or apply the diff below in reverse from the project root
  (save it as `change.diff`, then `patch -R -p1 < change.diff`; delete `electron/license/onlineTime.js` if it remains).
- Customers: the saved record's extra field `ol` is ignored by older builds; no data migration either way.

## Appendix - full diff fix/license-evidence-cap..feat/license-online-time
~~~~diff
diff --git a/electron/license/licenseManager.js b/electron/license/licenseManager.js
index 70b5d75..4714876 100644
--- a/electron/license/licenseManager.js
+++ b/electron/license/licenseManager.js
@@ -30,6 +30,14 @@
  * the vendor's real "now", so T is never allowed to be behind it. Each new
  * license (or repair code) therefore re-calibrates T.
  *
+ * ONLINE DATE (the one case where T may move BACKWARD): when the internet is reachable the POS
+ * asks 3 big HTTPS sites for the date (onlineTime.js). If at least 2 agree within 2 minutes that
+ * date is the real one and becomes T, forward or backward, which heals a calendar that is a week
+ * ahead (MAX_GAP) or stuck in the future. It is ignored when older than this build or older than a
+ * license already seen. Offline, or not sure = nothing changes, so offline use is exactly as above.
+ * It runs every 6 hours and also while the POS is locked. The time of the last good check is saved
+ * in an optional field ("ol") that older builds ignore.
+ *
  * T is remembered in 3 places (two files + the Windows registry). Those copies are
  * plain data an administrator can edit, so they are NOT the only proof of time:
  * the newest order and the last backup time in the database are used as a
@@ -66,6 +74,7 @@
 
 const crypto = require('crypto');
 const { cleanKeyText, normalizeHardwareId, verifySigned, LICENSE_PREFIX, REPAIR_PREFIX } = require('./licenseFormat');
+const onlineTime = require('./onlineTime');
 
 const DAY = 24 * 60 * 60 * 1000;
 const MAX_GAP = 7 * DAY; // most "switched-off time" believed from the PC clock per event
@@ -82,6 +91,8 @@ const PERSIST_STEP_MS = 15 * 60 * 1000; // how far T must advance before it is r
 const WARN_BEFORE_DAYS = 7;
 const HW_RETRY_MS = 3 * 60 * 1000; // how often to retry reading the OS machine id after a failed read
 const MAX_PAUSED_MS = 3 * 365 * DAY; // sanity cap on the total paused time of one license (tamper guard)
+const ONLINE_FIRST_SYNC_MS = 10 * 1000; // first online date check this long after start-up
+const ONLINE_SYNC_EVERY_MS = 6 * 60 * 60 * 1000; // then this often
 const SLOTS = ['premium', 'pro']; // a PC holds at most one license per tier; this is the order they are preferred in
 const keyId = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
 
@@ -121,6 +132,12 @@ function createLicenseManager(o) {
   let persistedT = 0;
   let cached = null;
   let timer = null;
+  let lastOnlineSyncAt = null; // the verified online date (epoch ms) at the last good sync
+  let onlineSyncState = null; // result of the last attempt: 'ok' | 'failed' (null = none yet in this run)
+  let syncing = false;
+  let syncGen = 0; // bumped by stop(): a check still waiting for the network is then discarded
+  let syncFirst = null;
+  let syncTimer = null;
   let savedText = null; // the licence text found on disk (kept so it can be re-checked)
   let lastHwRetry = 0;
 
@@ -160,6 +177,7 @@ function createLicenseManager(o) {
       }
       if (!rec || typeof rec !== 'object') continue;
       if (Number.isFinite(rec.lastRepair) && rec.lastRepair >= 0) lastRepair = Math.max(lastRepair, rec.lastRepair);
+      if (sane(rec.ol) && (!lastOnlineSyncAt || rec.ol > lastOnlineSyncAt)) lastOnlineSyncAt = rec.ol; // optional (new builds only)
       if (sane(rec.T) && (!best || rec.T > best.T)) best = { T: rec.T, S: sane(rec.S) ? rec.S : null };
       const w = rec.w;
       if (w && typeof w === 'object' && Number.isFinite(w.wv) && (!walletMeta || w.wv > walletMeta.wv)) walletMeta = w;
@@ -203,6 +221,7 @@ function createLicenseManager(o) {
       if (e) s[name] = { i: e.id, o: e.off, p: e.pausedAt };
     }
     const rec = { T, S: sLast, lastRepair, w: { wv, a: activeSlot, s, f: floors } };
+    if (lastOnlineSyncAt) rec.ol = lastOnlineSyncAt; // optional: older builds simply ignore it
     dirty = false;
     await Promise.all(stores.map((st) => st.write(rec)));
   }
@@ -399,6 +418,8 @@ function createLicenseManager(o) {
       trustedNow: new Date(T).toISOString(),
       systemNow: new Date(sys).toISOString(),
       clockWarning: null,
+      lastOnlineSyncAt: lastOnlineSyncAt ? new Date(lastOnlineSyncAt).toISOString() : null,
+      onlineSyncState: onlineSyncState || (lastOnlineSyncAt ? 'ok' : 'never'),
       plan: null,
       planLabel: null,
       customer: null,
@@ -694,17 +715,74 @@ function createLicenseManager(o) {
     return tiers.tierSatisfies(getTier(), need);
   }
 
+  // ---------- trusted online date ----------
+  /**
+   * Ask the internet what day it really is. When at least 2 sources agree (see onlineTime.js) and the
+   * date is believable (not older than this build, not older than a license already seen), that date
+   * becomes T: it may move forward OR backward. Offline / unsure = nothing happens. Never throws.
+   * Works whatever the license state (also when the POS is locked).
+   */
+  async function syncOnlineTime() {
+    if (syncing) return;
+    syncing = true;
+    const gen = syncGen;
+    try {
+      const net = await onlineTime.resolveOnlineTime(o.fetchHttpDate);
+      if (gen !== syncGen) return; // stop() was called while waiting
+      const newestIat = Math.max(0, ...SLOTS.map((n) => (slots[n] && Number.isFinite(slots[n].payload.iat) ? slots[n].payload.iat * 1000 : 0)));
+      if (net === null || net < onlineTime.APP_MIN_DATE || net < newestIat) {
+        onlineSyncState = 'failed';
+        return;
+      }
+      T = net;
+      sLast = now(); // fresh anchors, as after loading the calendar
+      monoLast = mono();
+      lastOnlineSyncAt = net;
+      onlineSyncState = 'ok';
+      calibrateFromLicense();
+      fallbackIfEnded();
+      await persistClock();
+      cached = buildStatus();
+      log('[license] date verified online');
+    } catch (err) {
+      onlineSyncState = 'failed';
+      log('[license] online date check failed', err);
+    } finally {
+      syncing = false;
+    }
+  }
+
+  /** First check shortly after start-up, then every 6 hours. The timers never keep the app alive. */
+  function startOnlineSync(firstMs = ONLINE_FIRST_SYNC_MS, everyMs = ONLINE_SYNC_EVERY_MS) {
+    stopOnlineSync();
+    const run = () => syncOnlineTime().catch((err) => log('[license] online sync failed', err));
+    syncFirst = setTimeout(() => {
+      run();
+      syncTimer = setInterval(run, everyMs);
+      syncTimer.unref?.();
+    }, firstMs);
+    syncFirst.unref?.();
+  }
+  function stopOnlineSync() {
+    syncGen += 1;
+    if (syncFirst) clearTimeout(syncFirst);
+    if (syncTimer) clearInterval(syncTimer);
+    syncFirst = null;
+    syncTimer = null;
+  }
+
   function start(everyMs = 60 * 1000) {
-    stop();
+    if (timer) clearInterval(timer);
     timer = setInterval(() => refresh().catch((err) => log('[license] refresh failed', err)), everyMs);
     timer.unref?.();
   }
   function stop() {
     if (timer) clearInterval(timer);
     timer = null;
+    stopOnlineSync();
   }
 
-  return { init, activate, useLicense, getStatus: refresh, isLocked, getTier, hasTier, start, stop, flush: persistClock };
+  return { init, activate, useLicense, getStatus: refresh, isLocked, getTier, hasTier, start, stop, flush: persistClock, syncOnlineTime, startOnlineSync };
 }
 
 /** Kept for compatibility: channels that work without a licence (the Free tier). See tiers.js. */
diff --git a/electron/license/onlineTime.js b/electron/license/onlineTime.js
new file mode 100644
index 0000000..9dad948
--- /dev/null
+++ b/electron/license/onlineTime.js
@@ -0,0 +1,79 @@
+'use strict';
+
+/**
+ * Trusted ONLINE date for the license calendar (T).
+ *
+ * The date comes from the HTTP "Date" header of a few big, well-run HTTPS sites (TLS-verified by
+ * Node, so a PC with a wrong clock cannot fake it without breaking TLS). A result is believed only
+ * when at least 2 sources return a date and those dates agree within AGREE_MS; the median is used.
+ * One source, disagreement or no answer = null (the caller then does nothing). Nothing is sent to
+ * these sites except a bare HEAD request: no cookies, no body, no customer data.
+ */
+const https = require('https');
+
+// Sources. Change here only.
+const ONLINE_TIME_URLS = ['https://www.google.com', 'https://www.cloudflare.com', 'https://www.microsoft.com'];
+const SOURCE_TIMEOUT_MS = 5000; // per source; the sources are asked in parallel
+const AGREE_MS = 120 * 1000; // two sources must agree within this
+// This build's release date: an online date older than this is nonsense. Bump it at every release.
+const APP_MIN_DATE = Date.UTC(2026, 10, 22);
+
+/** HEAD <url>, return the server's Date header (epoch ms) or null. Never throws, never hangs. */
+function fetchHttpDate(url, timeoutMs = SOURCE_TIMEOUT_MS) {
+  return new Promise((resolve) => {
+    let req = null;
+    let timer = null;
+    const finish = (v) => {
+      clearTimeout(timer);
+      resolve(v);
+    };
+    try {
+      timer = setTimeout(() => {
+        if (req) req.destroy();
+        finish(null);
+      }, timeoutMs);
+      timer.unref?.();
+      req = https.request(url, { method: 'HEAD', agent: false, timeout: timeoutMs }, (res) => {
+        const t = Date.parse(res.headers.date || '');
+        res.resume();
+        finish(Number.isFinite(t) ? t : null);
+      });
+      req.on('timeout', () => {
+        req.destroy();
+        finish(null);
+      });
+      req.on('error', () => finish(null));
+      req.end();
+    } catch {
+      finish(null);
+    }
+  });
+}
+
+/**
+ * Ask every source in parallel and return the agreed time (epoch ms) or null.
+ * `fetchOne(url, timeoutMs)` is injectable so tests never touch the network.
+ */
+async function resolveOnlineTime(fetchOne = fetchHttpDate, urls = ONLINE_TIME_URLS) {
+  const got = await Promise.all(
+    urls.map(async (u) => {
+      try {
+        const v = await fetchOne(u, SOURCE_TIMEOUT_MS);
+        return Number.isFinite(v) ? v : null;
+      } catch {
+        return null;
+      }
+    }),
+  );
+  const ok = got.filter((v) => v !== null).sort((a, b) => a - b);
+  let best = [];
+  for (const start of ok) {
+    const group = ok.filter((v) => v >= start && v - start <= AGREE_MS);
+    if (group.length > best.length) best = group;
+  }
+  if (best.length < 2) return null;
+  const mid = Math.floor(best.length / 2);
+  return best.length % 2 ? best[mid] : Math.round((best[mid - 1] + best[mid]) / 2);
+}
+
+module.exports = { ONLINE_TIME_URLS, SOURCE_TIMEOUT_MS, AGREE_MS, APP_MIN_DATE, fetchHttpDate, resolveOnlineTime };
diff --git a/electron/main.js b/electron/main.js
index 4c9c4e4..4f4206d 100644
--- a/electron/main.js
+++ b/electron/main.js
@@ -402,6 +402,7 @@ app.whenReady().then(async () => {
   });
   await licenseManager.init();
   licenseManager.start();
+  licenseManager.startOnlineSync(); // verified online date: first check ~10s from now, then every 6h (also while locked)
 
   // Automatic offline backup: runs shortly after the POS starts (when
   // the last good backup is older than 12h) and re-checks hourly. See
diff --git a/qa/license-qa.js b/qa/license-qa.js
index 6c2ada4..00502c2 100644
--- a/qa/license-qa.js
+++ b/qa/license-qa.js
@@ -91,6 +91,7 @@ function world(o = {}) {
     keys: o.keys || PUB,
     minEpoch: o.minEpoch || 1,
     devBypass: !!o.devBypass,
+    fetchHttpDate: o.fetchHttpDate ?? (async () => null), // online date source: never the real network in QA
     m: null,
   };
   w.run = (ms) => {
@@ -124,6 +125,7 @@ function world(o = {}) {
       getLatestOrderMs: async () => w.orders,
       getBackupMs: async () => w.backup,
       devBypass: w.devBypass,
+      fetchHttpDate: (u, t) => w.fetchHttpDate(u, t),
       log: () => {},
     });
     await w.m.init();
@@ -1510,9 +1512,233 @@ async function groupRecovery() {
   check('R13', 'a successful recovery clears the old lock so a new one must be set', /verifyMasterKey\(machineId, candidateKey\)[\s\S]{0,120}clearLock\(\)/.test(mainSrc), 'high');
 }
 
+
+// ---------------------------------------------------------------- O. trusted online date
+async function groupOnline() {
+  const onl = R('electron/license/onlineTime');
+  const { spawnSync } = require('child_process');
+  const REAL0 = Date.UTC(2027, 0, 15, 12, 0, 0); // "today" for these tests (after the build's APP_MIN_DATE)
+  const key = () => issue().key;
+  const tOf = async (w) => Date.parse((await w.m.getStatus()).trustedNow);
+  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
+  const near = (a, b, ms = 60 * 1000) => Math.abs(a - b) <= ms;
+  // Fake internet. vals = one behaviour per host: a number (its Date header), null (down / timeout), 'throw', or a function.
+  const serve = (w, vals) => {
+    w.calls = [];
+    w.fetchHttpDate = async (url, timeoutMs) => {
+      w.calls.push({ url, timeoutMs });
+      const v = vals[onl.ONLINE_TIME_URLS.indexOf(url)];
+      if (v === 'throw') throw new Error('network down');
+      return typeof v === 'function' ? v() : v;
+    };
+  };
+  const real3 = (w, off = 0) => [w.sys + off, w.sys + off + 2000, w.sys + off - 1000]; // 3 sources that agree
+  const newWorld = async () => {
+    const w = world({ sys: REAL0 });
+    await w.boot();
+    await w.m.activate(key());
+    return w;
+  };
+  // T 7 days ahead of the real date: the PC clock was typed a month forward (MAX_GAP step) and fixed again
+  const sevenAhead = async () => {
+    const w = await newWorld();
+    w.sys += 30 * DAY;
+    await w.m.getStatus();
+    w.sys -= 30 * DAY;
+    await w.m.getStatus();
+    return w;
+  };
+  // T stuck in 2030 (a calendar poisoned before the evidence cap), saved in every copy
+  const stuck2030 = async () => {
+    const w = await newWorld();
+    await w.shutdown();
+    const y = Date.UTC(2030, 5, 1);
+    w.stores.forEach((s) => (s.v = JSON.stringify({ ...JSON.parse(s.v), T: y, S: y })));
+    await w.boot();
+    return w;
+  };
+
+  // O01 (a) T is 7 days ahead of the real date; a valid online result puts it right
+  {
+    const w = await sevenAhead();
+    const before = await w.m.getStatus();
+    const ahead = Date.parse(before.trustedNow) - w.sys;
+    serve(w, real3(w));
+    await w.m.syncOnlineTime();
+    const after = await w.m.getStatus();
+    check('O01', `T 7 days ahead of the real date (${days(ahead)}d): a valid online result makes T the real date`, near(ahead, 7 * DAY, 2 * HOUR) && near(Date.parse(after.trustedNow), w.sys), 'critical', `before +${days(ahead)}d, after ${after.trustedNow}`);
+    check('O01b', 'and the 7 days come back to the customer', after.daysLeft === before.daysLeft + 7 && after.onlineSyncState === 'ok' && after.lastOnlineSyncAt != null, 'high', `${before.daysLeft} -> ${after.daysLeft}, ${after.onlineSyncState}`);
+  }
+
+  // O02 (b) T stuck in the year 2030: expired because of it; one online result and the license is back
+  {
+    const w = await stuck2030();
+    const before = await w.m.getStatus();
+    serve(w, real3(w));
+    await w.m.syncOnlineTime();
+    const after = await w.m.getStatus();
+    check('O02', `T stuck in 2030 (${before.state}): the online date makes T real and the license active again`, before.state === 'expired' && before.locked && near(Date.parse(after.trustedNow), w.sys) && after.state === 'active' && !after.locked && after.daysLeft >= 290, 'critical', `${before.state} -> ${after.state}, T=${after.trustedNow}, ${after.daysLeft}d`);
+  }
+
+  // O03 (c) which answers are believed
+  const believed = async (label, vals, expectAccepted) => {
+    const w = await sevenAhead();
+    const t0 = await tOf(w);
+    serve(w, typeof vals === 'function' ? vals(w) : vals);
+    let threw = false;
+    try {
+      await w.m.syncOnlineTime();
+    } catch {
+      threw = true;
+    }
+    const t1 = await tOf(w);
+    const ok = expectAccepted ? near(t1, w.sys) : t1 === t0;
+    check('O03', `${label}: ${expectAccepted ? 'accepted (T = real date)' : 'ignored (T unchanged, no error)'}`, !threw && ok, 'critical', `threw=${threw} T moved ${days(t1 - t0)}d`);
+  };
+  await believed('2 of 3 sources agree, 1 is an hour off', (w) => [w.sys, w.sys + 1500, w.sys + HOUR], true);
+  await believed('the median is used (3 sources within a few seconds)', (w) => [w.sys - 1000, w.sys, w.sys + 1000], true);
+  await believed('2 sources exactly 120 s apart', (w) => [w.sys, w.sys + 120000, null], true);
+  await believed('only 1 source works', (w) => [w.sys, null, null], false);
+  await believed('only 1 source works, the others throw', (w) => [w.sys, 'throw', 'throw'], false);
+  await believed('2 sources 121 s apart (disagree)', (w) => [w.sys, w.sys + 121000, null], false);
+  await believed('3 sources all more than 120 s apart', (w) => [w.sys, w.sys + 5 * 60000, w.sys + 10 * 60000], false);
+  await believed('all sources fail or time out', [null, 'throw', null], false);
+  {
+    const w = await sevenAhead();
+    serve(w, real3(w));
+    await w.m.syncOnlineTime();
+    const urls = w.calls.map((c) => c.url).sort().join();
+    check('O03x', 'asks exactly the 3 listed HTTPS hosts once each, with the 5 s timeout', urls === [...onl.ONLINE_TIME_URLS].sort().join() && w.calls.every((c) => c.timeoutMs === 5000 && c.url.startsWith('https://')), 'high', urls);
+    const w2 = await sevenAhead();
+    serve(w2, [null, null, null]);
+    await w2.m.syncOnlineTime();
+    const st = await w2.m.getStatus();
+    check('O03y', 'a failed check only shows state "failed": nothing else about the license changes', st.onlineSyncState === 'failed' && st.lastOnlineSyncAt === null && st.state === 'active', 'medium', JSON.stringify([st.onlineSyncState, st.lastOnlineSyncAt, st.state]));
+  }
+
+  // O04 (d) implausible dates
+  {
+    const w = await sevenAhead();
+    const t0 = await tOf(w);
+    const old = Date.UTC(2026, 10, 15); // after the QA license was issued (Nov 10), before this build was released
+    serve(w, [old, old + 1000, old + 2000]);
+    await w.m.syncOnlineTime();
+    check('O04', 'an online date older than this build (APP_MIN_DATE) is ignored', (await tOf(w)) === t0, 'critical', `T moved ${days((await tOf(w)) - t0)}d`);
+
+    const v = world({ sys: REAL0 });
+    await v.boot();
+    await v.m.activate(issue({ now: Date.UTC(2027, 0, 10, 12) }).key); // license issued 5 days before "today"
+    const u0 = await tOf(v);
+    serve(v, [Date.UTC(2027, 0, 5, 12), Date.UTC(2027, 0, 5, 12, 0, 1), Date.UTC(2027, 0, 5, 12, 0, 2)]); // after the build, before the license
+    await v.m.syncOnlineTime();
+    check('O04b', 'an online date older than a license already seen (its issue date) is ignored', (await tOf(v)) === u0, 'critical', `T moved ${days((await tOf(v)) - u0)}d`);
+    serve(v, real3(v));
+    await v.m.syncOnlineTime();
+    check('O04c', 'control: a believable date in the same situation is accepted', near(await tOf(v), v.sys), 'high');
+  }
+
+  // O05 (e) POS off / offline for 40 days: T only believed 7 of them; the online date gives back the rest
+  {
+    const w = await newWorld();
+    await w.shutdown();
+    w.sleep(40 * DAY);
+    await w.boot();
+    const before = await w.m.getStatus();
+    const lag = w.sys - Date.parse(before.trustedNow);
+    serve(w, real3(w));
+    await w.m.syncOnlineTime();
+    const after = await w.m.getStatus();
+    check('O05', `after 40 days offline T lags by ${days(lag)} days; the online date makes it jump to the real time`, near(lag, 33 * DAY, 2 * HOUR) && near(Date.parse(after.trustedNow), w.sys) && after.daysLeft === before.daysLeft - 33, 'critical', `lag ${days(lag)}d, days left ${before.daysLeft} -> ${after.daysLeft}`);
+  }
+
+  // O06 (f) PC clock typed +1 year: orders/backups carry the wrong date, T becomes real, warning shown, license active
+  {
+    const w = await newWorld();
+    const real = () => w.sys - 365 * DAY; // the true date while the PC clock is a year ahead
+    w.sys += 365 * DAY;
+    w.orders = w.sys;
+    w.backup = w.sys;
+    await w.m.getStatus();
+    serve(w, [real, () => real() + 1500, () => real() - 1000]);
+    await w.m.syncOnlineTime();
+    await w.step(10 * 60 * 1000, 60 * 1000); // the minute timer keeps running, orders keep the wrong date
+    const s = await w.m.getStatus();
+    check('O06', 'PC clock +1 year: T is the real date and stays there while refresh runs', near(Date.parse(s.trustedNow), real(), 15 * 60 * 1000), 'critical', `T=${s.trustedNow} real=${new Date(real()).toISOString()}`);
+    check('O06b', 'the clock warning is shown (it points at the PC date) and the license is active', !!s.clockWarning && s.state === 'active' && !s.locked && s.daysLeft >= 290, 'high', `${s.state} ${s.daysLeft}d warning=${!!s.clockWarning}`);
+  }
+
+  // O07 (g) restart after a sync (new manager, same stores)
+  {
+    const w = await sevenAhead();
+    serve(w, real3(w));
+    await w.m.syncOnlineTime();
+    const callsBefore = w.calls.length;
+    await w.shutdown();
+    await w.boot();
+    const s = await w.m.getStatus();
+    check('O07', 'after a sync and a restart, T is still the real date', near(Date.parse(s.trustedNow), w.sys), 'critical', `T=${s.trustedNow}`);
+    check('O07b', 'the time of the last online check survives the restart; the restart itself asks nothing', s.lastOnlineSyncAt != null && s.onlineSyncState === 'ok' && w.calls.length === callsBefore, 'medium', `${s.lastOnlineSyncAt} ${s.onlineSyncState}`);
+    const rec = JSON.parse(w.stores[0].v);
+    check('O07c', 'storage format: the old fields are unchanged, "ol" is the only addition', ['T', 'S', 'lastRepair', 'w', 'ol'].every((k) => k in rec) && Object.keys(rec).length === 5, 'high', Object.keys(rec).join());
+    w.stores.forEach((st) => { const r = JSON.parse(st.v); delete r.ol; st.v = JSON.stringify(r); });
+    await w.boot();
+    const old = await w.m.getStatus();
+    check('O07d', 'an older saved record (no "ol") still loads: state "never", license unaffected', old.onlineSyncState === 'never' && old.lastOnlineSyncAt === null && old.state === 'active', 'high', `${old.onlineSyncState} ${old.state}`);
+  }
+
+  // O08 (h) the timer works while the POS is locked, and stop() really stops it
+  {
+    const w = await stuck2030();
+    serve(w, real3(w));
+    const lockedBefore = w.m.isLocked();
+    w.m.startOnlineSync(5, 3600000);
+    for (let i = 0; i < 150 && w.m.isLocked(); i += 1) await sleepMs(10);
+    w.m.stop();
+    const s = await w.m.getStatus();
+    check('O08', 'the timer syncs while the POS is locked: it unlocks itself once the date is verified', lockedBefore === true && !w.m.isLocked() && s.state === 'active' && near(Date.parse(s.trustedNow), w.sys), 'critical', `lockedBefore=${lockedBefore} state=${s.state}`);
+
+    const x = await sevenAhead();
+    serve(x, real3(x));
+    x.m.startOnlineSync(30, 3600000);
+    x.m.stop(); // before the first check fires
+    await sleepMs(120);
+    check('O08b', 'stop() cancels a check that has not started yet', x.calls.length === 0, 'high', `${x.calls.length} calls`);
+
+    const y = await sevenAhead();
+    const t0 = await tOf(y);
+    serve(y, [async () => { await sleepMs(40); return y.sys; }, async () => { await sleepMs(40); return y.sys; }, null]);
+    const pending = y.m.syncOnlineTime();
+    y.m.stop(); // shutting down while the answer is still on its way
+    await pending;
+    check('O08c', 'a check still waiting for the network when the POS shuts down is discarded', (await tOf(y)) === t0, 'high', `T moved ${days((await tOf(y)) - t0)}d`);
+  }
+
+  // O09 the timers never keep the app alive (unref'd)
+  {
+    const code = `const { createLicenseManager } = require(${JSON.stringify(path.join(ROOT, 'electron/license/licenseManager'))}); createLicenseManager({}).startOnlineSync(60000, 60000);`;
+    const t0 = Date.now();
+    const r = spawnSync(process.execPath, ['-e', code], { timeout: 8000 });
+    check('O09', 'the online-sync timers do not keep the process alive', r.status === 0 && !r.error && Date.now() - t0 < 6000, 'high', `status=${r.status} ${r.error || ''} ${String(r.stderr || '').slice(0, 120)}`);
+  }
+
+  // O10 measured: an ORDER stamped while the PC clock was wrong can still raise T again (applyEvidence is unchanged on purpose)
+  {
+    const w = await newWorld();
+    w.sys += 7 * DAY; // clock typed 7 days forward ...
+    w.orders = w.sys; // ... and the shop sells: that order carries the wrong date
+    await w.m.getStatus();
+    w.sys -= 7 * DAY; // clock fixed again
+    const ahead = (await tOf(w)) - w.sys;
+    serve(w, real3(w));
+    await w.m.syncOnlineTime();
+    const right = (await tOf(w)) - w.sys; // refresh() has applied the order evidence again
+    limit('O10', `T ${days(ahead)}d ahead, online date verified, but an order stamped during the wrong-clock week is still the newest: T is ${days(right)}d ahead again after the next refresh`, 'order evidence (<= 10 days ahead of T) is kept as it is on purpose; it re-raises T until a newer order exists or that date has passed');
+  }
+}
+
 // ---------------------------------------------------------------- run
 (async () => {
-  for (const g of [groupCrypto, groupExpiry, groupClock, groupHardware, groupGate, groupVendor, groupTiers, groupWallet, groupRecovery]) {
+  for (const g of [groupCrypto, groupExpiry, groupClock, groupHardware, groupGate, groupVendor, groupTiers, groupWallet, groupRecovery, groupOnline]) {
     try {
       await g();
     } catch (e) {
diff --git a/src/modules/settings.js b/src/modules/settings.js
index dfe5ee3..f750d16 100644
--- a/src/modules/settings.js
+++ b/src/modules/settings.js
@@ -255,6 +255,7 @@ export function renderSettings() {
       ${renderWalletList(status)}
       ${renderIncludedPages(status)}
       ${status.clockWarning ? `<p class="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">${esc(status.clockWarning)}</p>` : ''}
+      <p class="mb-5 text-xs text-ink-muted">${status.lastOnlineSyncAt ? `Date verified online: ${esc(new Date(status.lastOnlineSyncAt).toLocaleString())}` : 'Not verified yet'}</p>
 
       <div class="mb-5">
         <span class="mb-1.5 block text-sm font-medium text-ink-secondary">This PC's Hardware ID</span>
~~~~
