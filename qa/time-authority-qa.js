#!/usr/bin/env node
'use strict';

/**
 * Time authority QA (Phase A): scenario table + seeded fuzz + mutation check.
 *
 *   node qa/time-authority-qa.js                 scenarios + fuzz (2000 x 200) + mutation check
 *   node qa/time-authority-qa.js --seed=123      another fuzz seed
 *   node qa/time-authority-qa.js --no-mutation   skip the mutation check
 *   node qa/time-authority-qa.js --verbose       also list the passing checks
 *
 * Runs the REAL engine (electron/license/timeAuthority.js) against a simulated PC: real time R,
 * a controllable PC clock, a monotonic timer, a stored record. Nothing touches the real clock,
 * disk, registry or network. Same report style as qa/license-qa.js (PASS / FAIL / LIMIT).
 */

const fs = require('fs');
const path = require('path');

const ENGINE_PATH = path.join(__dirname, '..', 'electron/license/timeAuthority.js');
const ENGINE_SRC = fs.readFileSync(ENGINE_PATH, 'utf8');
const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const R0 = Date.UTC(2027, 0, 15, 12, 0, 0); // "real now" of most scenarios
const days = (ms) => Math.round((ms / DAY) * 100) / 100;

/** Load the engine from source text (the real file, or a deliberately broken copy for the mutation check). */
function loadEngine(src) {
  const m = { exports: {} };
  new Function('module', 'exports', 'require', src)(m, m.exports, require);
  return m.exports;
}

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

function mulberry32(a) {
  return function rnd() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- the simulated PC
/**
 * A PC with: real time R, a PC clock (R + offset, or frozen), a monotonic timer that restarts at every boot and
 * does not advance while "hidden" (sleep that the timer does not count), and the record the shell would store.
 */
function makeWorld(E, o = {}) {
  const w = {
    R: o.R0 === undefined ? R0 : o.R0,
    off: 0,
    frozen: null,
    monoOrigin: 5e6,
    bootR: 0,
    hidden: 0,
    bootCount: 0,
    rec: undefined, // last PERSIST record (undefined = none yet: the state's own loaded record is used)
    cfg: o.cfg,
    freeze: !!o.freeze,
    state: E.createState({ persisted: o.persisted }),
    view: null,
    actions: [],
    lastRes: null,
  };
  w.bootR = w.R;
  w.sys = () => (w.frozen !== null ? w.frozen : w.R + w.off);
  w.mono = () => w.monoOrigin + (w.R - w.bootR) - w.hidden;
  w.send = (ev) => {
    if (w.freeze) deepFreeze(ev);
    const res = E.step(w.state, ev, w.cfg);
    if (w.freeze) deepFreeze(res);
    w.state = res.state;
    w.view = res.view;
    w.actions = res.actions;
    w.lastRes = res;
    for (const a of res.actions) if (a.type === 'PERSIST') w.rec = a.record;
    return res;
  };
  w.boot = () => {
    w.bootCount += 1;
    w.monoOrigin = 1e6 + w.bootCount * 7777777;
    w.bootR = w.R;
    w.hidden = 0;
    const ev = { type: 'BOOT', sys: w.sys(), mono: w.mono() };
    if (w.rec !== undefined) ev.persisted = w.rec;
    return w.send(ev);
  };
  w.tick = (expMs) => w.send({ type: 'TICK', sys: w.sys(), mono: w.mono(), ...(expMs === undefined ? {} : { expMs }) });
  w.advance = (dt) => {
    w.R += dt;
  };
  /** Run `dt` of real time with a TICK every `every` ms (like the shell's minute timer). */
  w.run = (dt, every = MIN, expMs) => {
    let left = dt;
    while (left > 0) {
      const d = Math.min(every, left);
      w.R += d;
      left -= d;
      w.tick(expMs);
    }
  };
  w.setOffset = (off) => {
    w.off = off;
    w.frozen = null;
  };
  w.setClockAbs = (sys) => {
    w.off = sys - w.R;
    w.frozen = null;
  };
  w.freezeClock = () => {
    w.frozen = w.sys();
  };
  w.powerCycle = (dt) => {
    w.R += dt;
    return w.boot();
  };
  w.sleep = (dt, monoCounts) => {
    w.R += dt;
    if (!monoCounts) w.hidden += dt;
    return w.send({ type: 'RESUME', sys: w.sys(), mono: w.mono() });
  };
  w.syncRaw = (net) => w.send({ type: 'SYNC_OK', net, sys: w.sys(), mono: w.mono() });
  w.syncOk = (noise = 0) => w.syncRaw(w.R + noise);
  w.syncFail = () => w.send({ type: 'SYNC_FAIL' });
  w.licenseSeen = (iat) => w.send({ type: 'LICENSE_SEEN', iat });
  w.evidence = (v) => w.send({ type: 'EVIDENCE', v });
  return w;
}

const recOf = (o = {}) => ({
  v: 1,
  N: o.N === undefined ? R0 : o.N,
  B: o.B === undefined ? (o.N === undefined ? R0 : o.N) : o.B,
  lastSys: o.lastSys === undefined ? R0 : o.lastSys,
  lastVerifiedN: o.lastVerifiedN === undefined ? R0 : o.lastVerifiedN,
  pendingUnexplainedMs: o.pending || 0,
  floors: { iat: o.iat || 0 },
});

// ---------------------------------------------------------------- the suite
function runSuite(E, opts = {}) {
  const results = [];
  const add = (kind, sev, id, title, note = '') => results.push({ kind, sev, id, title, note });
  const pass = (id, title) => add('PASS', '', id, title);
  const limit = (id, title, note) => add('LIMIT', '', id, title, note);
  const check = (id, title, cond, sev, note) => (cond ? pass(id, title) : add('FAIL', sev, id, title, note));
  const has = (acts, type, key, val) => acts.some((a) => a.type === type && (key === undefined || a[key] === val));
  const reasons = (w) => w.actions.filter((a) => a.type === 'REQUEST_SYNC').map((a) => a.reason);
  const fresh = (rec = recOf(), o = {}) => {
    const w = makeWorld(E, { persisted: rec, ...o });
    w.boot();
    return w;
  };

  const scenarios = () => {
    // S1 online, 3 days of normal running
    {
      const w = fresh();
      w.syncOk();
      let worst = 0;
      for (let i = 1; i <= 3 * 24 * 60; i += 1) {
        w.advance(MIN);
        w.tick();
        if (i % 360 === 0) w.syncOk(i % 720 === 0 ? 2000 : -2000);
        worst = Math.max(worst, Math.abs(w.view.N - w.R));
      }
      check('S1', `online, 3 days of normal running: |N-R| < 60 s (worst ${worst} ms)`, worst < 60 * SEC, 'critical', `worst ${worst} ms`);
    }
    // S2 online, PC clock +1 year mid-session
    {
      const w = fresh();
      w.syncOk();
      w.run(DAY);
      const n0 = w.view.N;
      w.advance(MIN);
      w.setOffset(365 * DAY);
      w.tick();
      check('S2', 'online, PC clock +1 year mid-session: N unchanged by the jump (delta N = delta mono)', w.view.N - n0 === MIN, 'critical', `${w.view.N - n0}`);
      check('S2b', 'the jump is flagged and a sync is requested', w.view.flags.includes('jump') && reasons(w).includes('jump'), 'critical', JSON.stringify(w.actions));
      const lost = w.R - w.view.N;
      w.syncOk();
      check('S2c', `after SYNC_OK N = R; days lost ${days(lost)}`, lost === 0 && Math.abs(w.view.N - w.R) <= 60 * SEC, 'critical', `lost ${lost}`);
    }
    // S3 / S4 offline, PC clock +-1 year mid-session
    for (const [id, off, word] of [['S3', 365 * DAY, 'lost'], ['S4', -365 * DAY, 'gained']]) {
      const w = fresh();
      w.run(DAY);
      const n0 = w.view.N;
      const r0 = w.R;
      w.advance(MIN);
      w.setOffset(off);
      w.tick();
      w.run(DAY);
      check(id, `offline, PC clock ${off > 0 ? '+' : '-'}1 year mid-session: delta N = delta mono exactly, days ${word} 0`, w.view.N - n0 === w.R - r0 && w.view.N === w.R, 'critical', `${w.view.N - n0} vs ${w.R - r0}`);
    }
    // S5 PC off 3 days, clock correct
    {
      const w = fresh();
      w.run(HOUR);
      const n = w.view.N;
      w.powerCycle(3 * DAY);
      check('S5', 'offline, PC off 3 days, clock correct: +3 days', w.view.N - n === 3 * DAY && w.view.N === w.R, 'critical', `${days(w.view.N - n)}d`);
    }
    // S6 PC off 3 days, frozen clock
    {
      const w = fresh();
      w.run(HOUR);
      const n = w.view.N;
      w.freezeClock();
      w.powerCycle(3 * DAY);
      check('S6', 'offline, PC off 3 days, frozen clock: +0', w.view.N === n, 'critical', `${days(w.view.N - n)}d`);
      w.syncOk();
      check('S6b', 'a later SYNC_OK gives N = R (+3 days true-up)', w.view.N === w.R && w.view.N - n === 3 * DAY, 'critical', `${days(w.view.N - n)}d`);
    }
    // S7 PC off 20 days, clock correct
    {
      const w = fresh();
      w.run(HOUR);
      const n = w.view.N;
      w.powerCycle(20 * DAY);
      check('S7', 'offline, PC off 20 days, clock correct: +7 days, pending 13 days', w.view.N - n === 7 * DAY && w.view.pendingUnexplainedMs === 13 * DAY && w.view.flags.includes('gapCapped'), 'critical', `${days(w.view.N - n)}d pending ${days(w.view.pendingUnexplainedMs)}d`);
      w.syncOk();
      check('S7b', 'SYNC_OK gives exact N and clears the pending time', w.view.N === w.R && w.view.pendingUnexplainedMs === 0, 'critical', `${w.view.N - w.R}`);
    }
    // S8 boot with clock +1 year, then boot with the clock fixed
    {
      const w = fresh();
      w.run(HOUR);
      const n = w.view.N;
      w.setOffset(365 * DAY);
      w.powerCycle(DAY);
      check('S8', 'offline, boot with clock +1 year: +7 days, pending set', w.view.N - n === 7 * DAY && w.view.pendingUnexplainedMs === 365 * DAY + DAY - 7 * DAY, 'critical', `${days(w.view.N - n)}d pending ${days(w.view.pendingUnexplainedMs)}d`);
      const n1 = w.view.N;
      w.setOffset(0);
      w.powerCycle(HOUR);
      check('S8b', 'later boot with the clock fixed: gap < 0 => +0', w.view.N === n1 && w.view.flags.includes('clockBehind'), 'critical', `${w.view.N - n1}`);
      w.syncOk();
      check('S8c', 'SYNC_OK exact', w.view.N === w.R, 'critical');
    }
    // S9 boot with clock -1 year
    {
      const w = fresh();
      w.run(HOUR);
      const n = w.view.N;
      w.setOffset(-365 * DAY);
      w.powerCycle(HOUR);
      check('S9', 'boot with clock -1 year: +0, clockBehind, N unchanged', w.view.N === n && w.view.flags.includes('clockBehind'), 'critical', `${w.view.N - n}`);
    }
    // S10 resume after sleep
    {
      const w = fresh();
      w.run(HOUR);
      let n = w.view.N;
      w.sleep(2 * HOUR, false);
      check('S10', 'resume after 2 h sleep: +2 h and a sync requested', w.view.N - n === 2 * HOUR && reasons(w).includes('resume'), 'critical', `${w.view.N - n}`);
      check('S10b', 'trust is "carried" after a resume', w.view.trust === 'carried', 'high', w.view.trust);
      w.run(HOUR);
      n = w.view.N;
      w.sleep(3 * DAY, false); // mono did not advance: sysDelta is used
      check('S10c', 'resume after a 3-day sleep where mono did not advance: sysDelta used (+3 days)', w.view.N - n === 3 * DAY, 'critical', `${days(w.view.N - n)}d`);
      n = w.view.N;
      w.sleep(2 * HOUR, true);
      check('S10d', 'resume where mono did advance: +2 h (not double counted)', w.view.N - n === 2 * HOUR, 'critical', `${w.view.N - n}`);
    }
    // S11 legacy poisoned record (2030) healed by SYNC_OK
    {
      const R1 = Date.UTC(2026, 11, 1, 12);
      const w = makeWorld(E, { R0: R1, persisted: { T: Date.UTC(2030, 5, 1), S: Date.UTC(2030, 5, 1) } });
      w.boot();
      check('S11', 'legacy poisoned record N = 2030 loads as unverified, N unchanged by the boot', w.view.N === Date.UTC(2030, 5, 1) && w.view.trust === 'unverified', 'critical', new Date(w.view.N).toISOString());
      w.run(HOUR);
      w.syncOk();
      check('S11b', 'after SYNC_OK N = R (healing), no floor violation', w.view.N === w.R && w.view.N >= E.BUILD_DATE && w.view.verificationAgeMs === 0, 'critical', new Date(w.view.N).toISOString());
    }
    // S12 SYNC_OK older than an iat seen
    {
      const w = fresh();
      w.run(HOUR);
      const iat = w.R;
      w.licenseSeen(iat);
      const n = w.view.N;
      w.syncRaw(iat - 2 * HOUR);
      check('S12', 'SYNC_OK older than an iat seen by more than 1 h: ignored, conflict, N unchanged', w.view.flags.includes('conflict') && w.view.N === n && w.view.trust !== 'verified', 'critical', JSON.stringify(w.view.flags));
      w.syncRaw(iat - 30 * MIN);
      check('S12b', 'within the 1 h tolerance it is accepted and N = net exactly (OQ-1)', w.view.N === iat - 30 * MIN && w.view.trust === 'verified', 'high', `${w.view.N - iat}`);
    }
    // S13 evidence
    {
      const a = fresh(); // verified earlier (carried), recent
      a.run(HOUR);
      const n = a.view.N;
      a.evidence(n + 7 * DAY);
      check('S13', 'evidence +7 days: ignored when verified within 30 days', a.view.N === n, 'critical', `${days(a.view.N - n)}d`);
      a.evidence(n + 20 * HOUR);
      check('S13b', 'evidence +20 h: accepted (1-day window)', a.view.N === n + 20 * HOUR, 'high', `${days(a.view.N - n)}d`);
      const b = fresh(recOf({ lastVerifiedN: null }));
      b.run(HOUR);
      const nb = b.view.N;
      b.evidence(nb + 7 * DAY);
      check('S13c', 'evidence +7 days: accepted when never verified (10-day window)', b.view.N === nb + 7 * DAY, 'critical', `${days(b.view.N - nb)}d`);
      for (const [label, w] of [['verified within 30 days', a], ['never verified', b]]) {
        const before = w.view.N;
        w.evidence(before + 11 * DAY);
        check(`S13d`, `evidence +11 days is always ignored (${label})`, w.view.N === before, 'critical', `${days(w.view.N - before)}d`);
      }
      const c = fresh(recOf({ lastVerifiedN: R0 - 40 * DAY }));
      c.run(HOUR);
      const nc = c.view.N;
      c.evidence(nc + 7 * DAY);
      check('S13e', 'last verification 40 days ago: back to the 10-day window (+7 days accepted)', c.view.N === nc + 7 * DAY, 'high', `${days(c.view.N - nc)}d`);
      const d = fresh();
      d.syncOk();
      const nd = d.view.N;
      d.evidence(nd + 12 * HOUR);
      check('S13f', 'verified in this session: evidence is ignored (OQ-7)', d.view.N === nd, 'high', `${d.view.N - nd}`);
    }
    // S14 property: no non-sync event ever lowers N (the network is down for the whole run, so no SYNC_OK exists)
    {
      let bad = null;
      let checks = 0;
      for (let k = 0; k < 300; k += 1) {
        const r = fuzzOne(777000 + k, 200, { noSync: true, counts: {} });
        checks += 1;
        const f = r.fails.find((x) => x.inv === 'I2' || x.inv === 'I7');
        if (f && !bad) bad = f;
      }
      check('S14', `property: with no SYNC_OK, no event ever lowers N or B (${checks} random sequences x 200 events)`, !bad, 'critical', bad ? `seed ${bad.seed}, event ${bad.i}: ${bad.msg}` : '');
    }
    // S15 expiry guard
    {
      const w = fresh();
      w.advance(MIN);
      w.tick(w.R + 12 * HOUR);
      check('S15', 'expiry within 1 day and not verified: REQUEST_SYNC(expiry)', reasons(w).includes('expiry'), 'critical', JSON.stringify(reasons(w)));
      w.advance(MIN);
      w.tick(w.R + 2 * DAY);
      check('S15b', 'expiry further than 1 day away: no request', !reasons(w).includes('expiry'), 'high');
      w.advance(MIN);
      w.tick(w.view.N + MIN + DAY);
      check('S15c', 'boundary: exactly 1 day before expiry: request', reasons(w).includes('expiry'), 'high');
      w.syncOk();
      w.advance(MIN);
      w.tick(w.R + 12 * HOUR);
      check('S15d', 'expiry within 1 day but verified: no request', !reasons(w).includes('expiry'), 'critical', JSON.stringify(reasons(w)));
    }
    // S16 verification age flags exactly at 30 and 90 days
    {
      const w = fresh();
      w.syncOk();
      const tickBy = (dt) => {
        w.advance(dt);
        return w.tick();
      };
      tickBy(30 * DAY - 1);
      const aWarnBefore = w.view.flags.includes('verifyWarn');
      tickBy(1);
      const flagActions = w.actions.filter((a) => a.type === 'FLAG' && a.name === 'verifyWarn').length;
      check('S16', 'verifyWarn appears exactly at 30 days (not 1 ms before), once', !aWarnBefore && w.view.verificationAgeMs === 30 * DAY && w.view.flags.includes('verifyWarn') && flagActions === 1, 'critical', `before=${aWarnBefore} age=${w.view.verificationAgeMs} actions=${flagActions}`);
      tickBy(MIN);
      check('S16b', 'the flag stays in the view but is not re-raised every tick', w.view.flags.includes('verifyWarn') && !has(w.actions, 'FLAG', 'name', 'verifyWarn'), 'medium');
      tickBy(60 * DAY - MIN - 1);
      const lBefore = w.view.flags.includes('verifyLimit');
      tickBy(1);
      check('S16c', 'verifyLimit appears exactly at 90 days (not 1 ms before)', !lBefore && w.view.verificationAgeMs === 90 * DAY && w.view.flags.includes('verifyLimit') && has(w.actions, 'FLAG', 'name', 'verifyLimit'), 'critical', `before=${lBefore} age=${w.view.verificationAgeMs}`);
      const n = fresh(recOf({ lastVerifiedN: null }));
      n.run(HOUR);
      check('S16d', 'never verified: verificationAgeMs is null and no age flag', n.view.verificationAgeMs === null && !n.view.flags.includes('verifyWarn'), 'high');
    }
    // S17 crash loop
    {
      const w = fresh();
      w.run(10 * MIN);
      const start = w.R;
      for (let i = 0; i < 20; i += 1) w.powerCycle(2 * SEC);
      const drift = Math.abs(w.view.N - w.R);
      check('S17', `crash loop: 20 boots within one minute: total drift < 1 minute (${drift} ms, ${w.R - start} ms elapsed)`, drift < MIN && w.R - start < MIN, 'critical', `${drift} ms`);
    }
    // S18 ACCEPTED LIMITATION
    {
      const w = fresh();
      w.syncOk();
      const nights = 300;
      const runH = 10 * HOUR;
      const offH = 14 * HOUR;
      const nStart = w.view.N;
      const rStart = w.R;
      let firstWarn = null;
      let firstLimit = null;
      for (let k = 1; k <= nights; k += 1) {
        const lastSys = w.sys();
        w.advance(offH); // powered off overnight
        w.setClockAbs(lastSys - HOUR); // the user puts the clock back before every boot
        w.boot();
        w.run(runH, 10 * MIN);
        if (firstWarn === null && w.view.flags.includes('verifyWarn')) firstWarn = { night: k, age: w.view.verificationAgeMs };
        if (firstLimit === null && w.view.flags.includes('verifyLimit')) firstLimit = { night: k, age: w.view.verificationAgeMs };
      }
      const gainedByUser = w.R - rStart - (w.view.N - nStart);
      check('S18', `ACCEPTED LIMITATION: clock reset back at every boot + nightly power-off: N gains only the running time (${nights} nights x 10 h), the user gains exactly the off-time (${days(gainedByUser)} days)`, w.view.N - nStart === nights * runH && gainedByUser === nights * offH, 'high', `${days(w.view.N - nStart)}d, gained ${days(gainedByUser)}d`);
      check('S18b', 'and the verifyWarn / verifyLimit flags do appear (after 30 / 90 days of running time)', firstWarn !== null && firstLimit !== null && firstWarn.age >= 30 * DAY && firstLimit.age >= 90 * DAY, 'high', JSON.stringify([firstWarn, firstLimit]));
      limit('S18', `measured: offline user who resets the clock every boot gains ${days(gainedByUser)} days over ${nights} nights; flags at night ${firstWarn && firstWarn.night} (warn) / ${firstLimit && firstLimit.night} (limit)`, 'accepted limitation: only a verification (or the shell enforcing verifyLimit later) closes it');
    }
    // S19 legacy records
    for (const [label, rec, val] of [
      ['a bare calendar number', R0, R0],
      ['{T, S}', { T: R0, S: R0 - HOUR }, R0],
      ['{T} only', { T: R0 }, R0],
      ['{T} 7 days ahead of the PC clock', { T: R0 + 7 * DAY, S: R0 }, R0 + 7 * DAY],
    ]) {
      const w = makeWorld(E, { persisted: rec });
      w.boot();
      const first = w.view;
      let jumped = false;
      for (let i = 0; i < 120; i += 1) {
        w.advance(MIN);
        w.tick();
        if (w.view.flags.includes('jump') || reasons(w).includes('jump')) jumped = true;
      }
      const gap = rec && rec.S ? R0 - rec.S : 0;
      check('S19', `legacy record (${label}) loads as unverified with no jump`, first.trust === 'unverified' && first.N === val + Math.min(gap, 7 * DAY) && !jumped && w.view.trust === 'unverified', 'critical', `N=${new Date(first.N).toISOString()} jumped=${jumped}`);
    }
    // S20 .. S26 business clock
    {
      const w = fresh();
      w.syncOk();
      w.run(HOUR);
      w.setOffset(4 * 365 * DAY);
      let worst = 0;
      for (let i = 0; i < 120; i += 1) {
        w.advance(MIN);
        w.tick();
        worst = Math.max(worst, Math.abs(w.view.B - w.R));
      }
      check('S20', `online, PC clock set to 2030 mid-session: B stays the real date (worst ${worst} ms)`, worst < 60 * SEC && w.view.bSource === 'verified', 'critical', `${worst}`);
    }
    for (const [id, off, label] of [['S21', 4 * 365 * DAY, '2030'], ['S22', -12 * 365 * DAY, '2015']]) {
      const w = fresh();
      w.run(HOUR);
      const gap0 = w.view.B - w.R;
      let prevB = w.view.B;
      let prevM = w.mono();
      let exact = true;
      let monotone = true;
      w.advance(MIN);
      w.setOffset(off);
      for (let i = 0; i < 120; i += 1) {
        if (i > 0) w.advance(MIN);
        w.tick();
        if (w.view.B - prevB !== w.mono() - prevM) exact = false;
        if (w.view.B < prevB) monotone = false;
        prevB = w.view.B;
        prevM = w.mono();
      }
      check(id, `offline, PC clock set to ${label} mid-session: B advances only by mono (error vs continuity 0), never backward`, exact && monotone && w.view.B - w.R === gap0 && w.view.bSource === 'continuity', 'critical', `exact=${exact} monotone=${monotone} drift=${w.view.B - w.R - gap0}`);
    }
    {
      const w = fresh();
      w.run(HOUR);
      const lastB = w.view.B;
      w.setClockAbs(Date.UTC(2015, 5, 1));
      w.powerCycle(HOUR);
      check('S23', 'boot with PC clock 2015 after a normal session: B = lastB (+0), clockBehind', w.view.B === lastB && w.view.flags.includes('clockBehind'), 'critical', `${w.view.B - lastB}`);
    }
    {
      const w = fresh();
      w.run(HOUR);
      const lastB = w.view.B;
      w.setClockAbs(Date.UTC(2030, 5, 1));
      w.powerCycle(HOUR);
      check('S24', 'boot with PC clock 2030 (> 90 days ahead): B is N-based, clockFarAhead, REQUEST_SYNC(boot)', w.view.B === Math.max(lastB, w.view.N) && w.view.B < w.sys() && w.view.flags.includes('clockFarAhead') && reasons(w).includes('boot'), 'critical', `B=${new Date(w.view.B).toISOString()}`);
    }
    {
      const w = fresh();
      w.run(HOUR);
      w.setOffset(30 * DAY);
      w.powerCycle(HOUR);
      check('S25', 'boot with PC clock +30 days (inside the ceiling): accepted, dateUncertain, REQUEST_SYNC(boot)', w.view.B === w.sys() && w.view.flags.includes('dateUncertain') && !w.view.flags.includes('clockFarAhead') && reasons(w).includes('boot'), 'critical', JSON.stringify(w.view.flags));
      w.tick();
      const bBefore = w.view.B;
      const nBefore = w.view.N;
      w.syncOk();
      check('S25b', 'after SYNC_OK B = N; rebaseBDeltaMs = the correction (-30 days); rebaseDeltaMs = N correction (OQ-3)', w.view.B === w.view.N && w.view.N === w.R && w.view.rebaseBDeltaMs === w.R - bBefore && w.view.rebaseBDeltaMs === -30 * DAY && w.view.rebaseDeltaMs === w.R - nBefore, 'critical', `rebaseB ${days(w.view.rebaseBDeltaMs)}d rebaseN ${days(w.view.rebaseDeltaMs)}d`);
    }
    {
      const w = fresh();
      w.run(HOUR);
      const n = w.view.N;
      w.powerCycle(20 * DAY);
      const bad = ['clockBehind', 'clockFarAhead'].filter((f) => w.view.flags.includes(f));
      check('S26', 'legitimate 20-day power-off, correct clock: B accepts the PC date, no wrong flag (dateUncertain/gapCapped are right)', w.view.B === w.sys() && w.view.B === w.R && bad.length === 0 && w.view.flags.includes('dateUncertain') && w.view.N - n === 7 * DAY, 'critical', JSON.stringify(w.view.flags));
    }

    // ---- extra checks for rules the table does not pin down on its own
    {
      // floors
      const old = fresh({ T: Date.UTC(2021, 0, 1) });
      check('F1', 'N is never below the build date (record from 2021)', old.view.N >= E.BUILD_DATE, 'critical', new Date(old.view.N).toISOString());
      const w = fresh(recOf({ N: R0 - 20 * DAY, lastVerifiedN: R0 - 20 * DAY, lastSys: R0 }));
      const n = w.view.N;
      w.licenseSeen(R0);
      check('F1b', 'a license seen (iat) raises a lagging N to iat - 1 h', w.view.N === R0 - HOUR && w.view.N > n, 'critical', `${days(w.view.N - n)}d`);
      const e = fresh(recOf({ N: R0 - 5 * DAY, lastVerifiedN: R0 - HOUR, lastSys: R0 }));
      check('F1c', 'an edited record with N below lastVerifiedN is lifted to lastVerifiedN', e.view.N >= R0 - HOUR, 'critical', `${days(e.view.N - (R0 - HOUR))}d`);
      const w2 = fresh();
      w2.licenseSeen(R0 + 5 * DAY);
      check('F1d', 'N never decreases on a non-sync event (iat ahead of N raises it)', w2.view.N === R0 + 5 * DAY - HOUR, 'high', `${w2.view.N}`);
    }
    {
      // persist
      const w = fresh();
      check('F2', 'PERSIST after BOOT', has(w.actions, 'PERSIST'), 'critical');
      w.advance(59 * SEC);
      w.tick();
      check('F2b', 'no PERSIST 59 s after the last one', !has(w.actions, 'PERSIST'), 'high');
      w.advance(SEC);
      w.tick();
      check('F2c', 'PERSIST on TICK when PERSIST_EVERY (60 s) has elapsed', has(w.actions, 'PERSIST'), 'critical');
      w.advance(10 * SEC); // less than PERSIST_EVERY since the last PERSIST: only the jump rule can persist here
      w.setOffset(DAY);
      w.tick();
      check('F2d', 'PERSIST after a jump', has(w.actions, 'PERSIST') && has(w.actions, 'REQUEST_SYNC', 'reason', 'jump'), 'critical');
      w.advance(10 * SEC);
      w.syncOk();
      check('F2e', 'PERSIST after SYNC_OK', has(w.actions, 'PERSIST'), 'critical');
      const pa = w.actions.find((a) => a.type === 'PERSIST');
      const rec = pa ? pa.record : {};
      check('F2f', 'the stored record holds exactly the minimal fields', JSON.stringify(Object.keys(rec).sort()) === JSON.stringify(['B', 'N', 'floors', 'lastSys', 'lastVerifiedN', 'pendingUnexplainedMs', 'v']), 'high', Object.keys(rec).join());
      // a restart must keep what matters
      const x = fresh();
      x.run(HOUR);
      x.powerCycle(20 * DAY);
      x.run(MIN);
      const pend = x.view.pendingUnexplainedMs;
      x.licenseSeen(R0 + 20 * DAY);
      x.run(2 * MIN);
      x.powerCycle(HOUR);
      check('F2g', 'pending time and verification survive a restart', x.view.pendingUnexplainedMs === pend && x.view.verificationAgeMs !== null, 'critical', `${x.view.pendingUnexplainedMs} vs ${pend}`);
      // the stored iat floor still protects after a restart even if the stored N was edited down
      const y = fresh(recOf({ N: R0 - 20 * DAY, lastVerifiedN: null, lastSys: R0 }));
      y.licenseSeen(R0);
      y.run(2 * MIN);
      const stored = JSON.parse(JSON.stringify(y.rec));
      stored.N = R0 - 30 * DAY; // tampered record
      y.rec = stored;
      y.powerCycle(MIN);
      check('F2h', 'the iat floor stored in the record lifts an edited-down N after a restart', y.view.N >= R0 - HOUR, 'critical', `${days(y.view.N - (R0 - HOUR))}d`);
    }
    {
      // jump tolerance boundary (R1): exactly 5 s is not a jump, 5.001 s is
      const w = fresh();
      w.advance(MIN);
      w.setOffset(5000);
      w.tick();
      const okAtTol = !w.view.flags.includes('jump') && !reasons(w).includes('jump');
      w.advance(MIN);
      w.setOffset(5000 + 5001);
      w.tick();
      check('F8', 'PC clock deviation of exactly 5 s is no jump; 5.001 s is a jump', okAtTol && w.view.flags.includes('jump') && reasons(w).includes('jump'), 'critical', `okAtTol=${okAtTol}`);
      const v = fresh();
      v.advance(MIN);
      v.setOffset(-3000);
      v.tick();
      check('F8b', 'a small PC clock correction (-3 s) is no jump and B accepts it only if it is not backward', !v.view.flags.includes('jump') && v.view.B >= R0, 'high', JSON.stringify(v.view.flags));
    }
    {
      // clockBehind from R2 alone (the business clock is NOT behind: its stored B is old)
      const w = makeWorld(E, { persisted: recOf({ B: R0 - 10 * DAY, lastSys: R0, N: R0 }) });
      w.setOffset(-HOUR); // the PC clock is 1 h behind the stored time, but still ahead of the stored (old) B
      w.boot();
      check('F9', 'first boot with the PC clock behind the stored time: clockBehind comes from the N rule alone, N unchanged, B takes the PC date', w.view.flags.includes('clockBehind') && w.view.N === R0 && w.view.B === w.sys(), 'critical', JSON.stringify(w.view.flags));
    }
    {
      // B = N while verified, also after a floor lifts N (a vendor clock a few hours ahead)
      const w = fresh();
      w.syncOk();
      w.licenseSeen(w.R + 3 * HOUR);
      w.advance(MIN);
      w.tick();
      check('F10', 'verified: B equals N on every tick, also after a license issue date lifts N', w.view.B === w.view.N && w.view.bSource === 'verified', 'high', `${w.view.B - w.view.N}`);
    }
    {
      // R3 cap and trust model
      const w = fresh();
      w.run(HOUR);
      const n = w.view.N;
      w.sleep(20 * DAY, false);
      check('F3', 'resume after a 20-day sleep: +7 days, pending 13 days, gapCapped', w.view.N - n === 7 * DAY && w.view.pendingUnexplainedMs === 13 * DAY && w.view.flags.includes('gapCapped'), 'critical', `${days(w.view.N - n)}d`);
      const v = fresh();
      check('F3b', 'trust: carried after a boot with an old verification', v.view.trust === 'carried', 'high', v.view.trust);
      v.syncOk();
      check('F3c', 'trust: verified after SYNC_OK', v.view.trust === 'verified', 'high', v.view.trust);
      v.powerCycle(MIN);
      check('F3d', 'trust: carried again after a BOOT', v.view.trust === 'carried', 'high', v.view.trust);
      const u = fresh(recOf({ lastVerifiedN: null }));
      check('F3e', 'trust: unverified when never verified', u.view.trust === 'unverified', 'high', u.view.trust);
    }
    {
      // B never decreases on its own (OQ-4)
      const w = fresh();
      w.run(HOUR);
      w.setOffset(30 * DAY);
      w.powerCycle(HOUR);
      const b1 = w.view.B;
      w.setClockAbs(Date.UTC(2030, 5, 1));
      w.powerCycle(HOUR);
      check('F4', 'B never decreases without a verification (accepted +30 days, then a far-future clock)', w.view.B >= b1, 'critical', `${days(w.view.B - b1)}d`);
    }
    {
      // purity: inputs are never mutated, same events give the same result
      const s0 = deepFreeze(E.createState({ persisted: recOf() }));
      const evs = [{ type: 'BOOT', sys: R0, mono: 1000 }, { type: 'TICK', sys: R0 + MIN, mono: 1000 + MIN }, { type: 'SYNC_OK', net: R0 + MIN, sys: R0 + MIN, mono: 1000 + MIN }];
      const run = () => {
        let s = s0;
        const out = [];
        for (const ev of evs) {
          const r = E.step(s, deepFreeze({ ...ev }), undefined);
          out.push(JSON.stringify([r.view, r.actions]));
          s = deepFreeze(r.state);
        }
        return out.join('|');
      };
      let threw = null;
      let a;
      let b;
      try {
        a = run();
        b = run();
      } catch (err) {
        threw = err;
      }
      check('F5', 'step() never mutates its inputs (deep-frozen) and is deterministic', !threw && a === b, 'critical', threw ? String(threw) : 'different results');
      let ok = true;
      try {
        for (const bad of [undefined, null, {}, { type: 'NOPE' }, { type: 'TICK' }, { type: 'BOOT' }, { type: 'SYNC_OK', net: 'x' }]) {
          const r = E.step(E.createState(), bad);
          if (!r || !r.view || !Array.isArray(r.actions)) ok = false;
        }
        const r2 = E.step(E.createState(), { type: 'TICK', sys: 1, mono: 1 });
        if (!r2.view.flags.includes('notStarted')) ok = false;
      } catch {
        ok = false;
      }
      check('F6', 'bad or early events never throw and change nothing', ok, 'high');
      const f = makeWorld(E);
      f.boot();
      check('F7', 'fresh install (no record): N = PC date, clamped to the build date, unverified', f.view.N === Math.max(E.BUILD_DATE, f.sys()) && f.view.trust === 'unverified', 'medium');
    }
  };

  // ------------------------------------------------------------ fuzz
  const fuzzOne = (seed, nEvents, o = {}) => {
    const rnd = mulberry32(seed);
    const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
    const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
    const fails = [];
    let hash = 0;
    const mix = (str) => {
      for (let i = 0; i < str.length; i += 1) hash = (Math.imul(hash, 31) + str.charCodeAt(i)) | 0;
    };
    const Rinit = Date.UTC(2026, 11, 1) + ri(0, 600) * DAY + ri(0, DAY - 1);
    const kind = pick(['fresh', 'legacyNum', 'legacyObj', 'poison', 'newfmt', 'newfmtUnverified']);
    const persisted =
      kind === 'fresh'
        ? undefined
        : kind === 'legacyNum'
          ? Rinit + ri(-10, 10) * DAY
          : kind === 'legacyObj'
            ? { T: Rinit + ri(-10, 10) * DAY, S: Rinit - ri(0, 3 * DAY) }
            : kind === 'poison'
              ? { T: Date.UTC(2030, ri(0, 11), 1) }
              : {
                  v: 1,
                  N: Rinit + ri(-20, 20) * DAY,
                  B: Rinit + ri(-20, 20) * DAY,
                  lastSys: Rinit - ri(0, 20 * DAY),
                  lastVerifiedN: kind === 'newfmt' ? Rinit - ri(0, 120 * DAY) : null,
                  pendingUnexplainedMs: ri(0, 30) * DAY,
                  floors: { iat: rnd() < 0.5 ? 0 : Rinit - ri(0, 60 * DAY) },
                };
    const w = makeWorld(E, { R0: Rinit, persisted, freeze: true, cfg: o.cfg });
    const c = { ...E.DEFAULTS, ...(o.cfg || {}) };
    let iatSeen = 0;
    let verifiedExpected = false;
    let lastSent = { sys: null, mono: null };
    let prev = { N: null, B: null, R: null };
    const fail = (inv, i, msg) => fails.push({ inv, i, seed, msg: `${msg} [kind=${kind}]` });
    const nOf = (rec) => {
      if (rec === undefined || rec === null) return null;
      if (typeof rec === 'number') return rec;
      return typeof rec.N === 'number' ? rec.N : rec.T;
    };
    const bOf = (rec) => {
      if (rec === undefined || rec === null) return null;
      if (typeof rec === 'number') return rec;
      return typeof rec.B === 'number' ? rec.B : nOf(rec);
    };
    const over = (x) => Math.max(0, x);
    const counts = o.counts || {};
    const tally = (inv) => {
      counts[inv] = (counts[inv] || 0) + 1;
    };
    const sendTracked = (ev) => {
      const res = w.send(ev);
      mix(JSON.stringify([res.view, res.actions]));
      return res;
    };
    const floorsOk = (i) => {
      tally('I5');
      const v = w.view;
      if (v.N < c.buildDate) fail('I5', i, `N below build date ${v.N}`);
      if (iatSeen > 0 && v.N < iatSeen - c.IAT_TOLERANCE) fail('I5', i, `N ${v.N} below iat floor ${iatSeen - c.IAT_TOLERANCE}`);
      if (v.verificationAgeMs !== null && v.verificationAgeMs < 0) fail('I5', i, `N below lastVerifiedN by ${-v.verificationAgeMs}`);
    };
    const doBoot = (i, firstRec) => {
      const recBefore = firstRec !== undefined ? firstRec : w.rec;
      const recN = nOf(recBefore);
      const recB = bOf(recBefore);
      const errBefore = prev.N === null ? (recN === null ? 0 : recN - w.R) : prev.N - prev.R;
      const pn = prev.N;
      sendTracked_boot();
      verifiedExpected = false;
      tally('I2');
      if (recN !== null && w.view.N < recN) fail('I2', i, `BOOT lowered N below the stored record: ${w.view.N} < ${recN}`);
      tally('I7');
      if (recB !== null && w.view.B < recB) fail('I7', i, `BOOT lowered B below the stored record: ${w.view.B} < ${recB}`);
      tally('I4');
      const prevErr = pn === null ? errBefore : pn - prev.R;
      if (over(w.view.N - w.R) > over(prevErr) + c.BOOT_GAP_CAP + 1) fail('I4', i, `BOOT over-count ${days(over(w.view.N - w.R) - over(prevErr))}d > cap`);
      // the shell re-feeds the licenses it loads
      if (iatSeen > 0) sendTracked({ type: 'LICENSE_SEEN', iat: iatSeen });
      lastSent = { sys: w.sys(), mono: w.mono() };
      floorsOk(i);
      prev = { N: w.view.N, B: w.view.B, R: w.R };
    };
    function sendTracked_boot() {
      w.bootCount += 1;
      w.monoOrigin = 1e6 + w.bootCount * 7777777 + ri(0, 1e6);
      w.bootR = w.R;
      w.hidden = 0;
      const ev = { type: 'BOOT', sys: w.sys(), mono: w.mono() };
      if (w.rec !== undefined) ev.persisted = w.rec;
      sendTracked(ev);
    }
    doBoot(0, persisted);

    for (let i = 1; i < nEvents; i += 1) {
      const roll = rnd();
      const before = { N: prev.N, B: prev.B, R: prev.R };
      let kindEv;
      if (roll < 0.4) {
        kindEv = 'TICK';
        w.R += pick([SEC, 10 * SEC, 30 * SEC, MIN, MIN, 5 * MIN, 30 * MIN, 2 * HOUR, 8 * HOUR, 2 * DAY]);
        const expMs = rnd() < 0.3 ? w.view.N + ri(-2 * DAY, 30 * DAY) : undefined;
        const sys = w.sys();
        const mono = w.mono();
        // oracle for B continuity (computed independently of the engine)
        const dSys = sys - lastSent.sys;
        const dMono = mono - lastSent.mono;
        const rateOk = Math.abs(dSys - dMono) <= c.JUMP_TOLERANCE;
        const posOk = Math.abs(sys - (before.B + dMono)) <= c.JUMP_TOLERANCE;
        sendTracked({ type: 'TICK', sys, mono, ...(expMs === undefined ? {} : { expMs }) });
        tally('I3');
        if (w.view.N - before.N !== dMono) fail('I3', i, `TICK: delta N ${w.view.N - before.N} != delta mono ${dMono} (pc offset ${w.sys() - w.R})`);
        tally('I4');
        if (w.view.N - w.R !== before.N - before.R) fail('I4', i, 'TICK changed N-R');
        tally('I2');
        if (w.view.N < before.N) fail('I2', i, 'TICK lowered N');
        tally('I7');
        if (w.view.B < before.B) fail('I7', i, 'TICK lowered B');
        tally('I11');
        if (w.view.flags.includes('jump') !== !rateOk) fail('I11', i, `jump flag ${w.view.flags.includes('jump')} but the oracle says rate ok = ${rateOk} (|dSys-dMono| = ${Math.abs(dSys - dMono)})`);
        if (w.actions.some((a) => a.type === 'REQUEST_SYNC' && a.reason === 'jump') !== !rateOk) fail('I11', i, 'REQUEST_SYNC(jump) does not match the oracle');
        tally('I8');
        if (!verifiedExpected) {
          if (!(rateOk && posOk)) {
            if (w.view.B - before.B !== dMono) fail('I8', i, `B moved ${w.view.B - before.B} but mono moved ${dMono} while the PC clock disagrees`);
          } else if (Math.abs(w.view.B - before.B - dMono) > c.JUMP_TOLERANCE) fail('I8', i, 'B left the continuity band although the PC clock agrees');
        }
        lastSent = { sys, mono };
      } else if (roll < 0.5) {
        kindEv = 'CLOCK';
        const choice = ri(0, 8);
        if (choice === 0) w.setOffset(0);
        else if (choice === 1) w.setOffset(ri(-4000, 4000));
        else if (choice === 2) w.setOffset(ri(-5 * 365, 5 * 365) * DAY);
        else if (choice === 3) w.setOffset(ri(1, 60) * DAY);
        else if (choice === 4) w.freezeClock();
        else if (choice === 5) w.setOffset(0);
        else if (choice === 6) w.setClockAbs(Date.UTC(2015, 5, 1));
        else if (choice === 7) w.setClockAbs(Date.UTC(2030, 5, 1));
        else w.setOffset(ri(-3, 3) * HOUR);
      } else if (roll < 0.62) {
        if (!o.noSync && rnd() < 0.55) {
          kindEv = 'SYNC_OK';
          const noise = ri(-5000, 5000);
          const sys = w.sys();
          const mono = w.mono();
          sendTracked({ type: 'SYNC_OK', net: w.R + noise, sys, mono });
          lastSent = { sys, mono };
          verifiedExpected = true;
          tally('I1');
          if (Math.abs(w.view.N - w.R) > MIN) fail('I1', i, `after SYNC_OK |N-R| = ${Math.abs(w.view.N - w.R)} ms`);
          tally('I9');
          if (Math.abs(w.view.B - w.R) > MIN) fail('I9', i, `after SYNC_OK |B-R| = ${Math.abs(w.view.B - w.R)} ms`);
        } else {
          kindEv = 'SYNC_FAIL';
          sendTracked({ type: 'SYNC_FAIL' });
        }
      } else if (roll < 0.7) {
        kindEv = 'BOOT';
        w.R += pick([2 * SEC, MIN, HOUR, DAY, 3 * DAY, 8 * DAY, 20 * DAY, 90 * DAY, 400 * DAY]);
        doBoot(i);
        continue;
      } else if (roll < 0.77) {
        kindEv = 'RESUME';
        const dur = pick([MIN, HOUR, 2 * HOUR, DAY, 3 * DAY, 8 * DAY, 30 * DAY]);
        w.R += dur;
        if (rnd() < 0.5) w.hidden += dur;
        const sys = w.sys();
        const mono = w.mono();
        sendTracked({ type: 'RESUME', sys, mono });
        lastSent = { sys, mono };
        verifiedExpected = false;
        tally('I4');
        if (over(w.view.N - w.R) > over(before.N - before.R) + c.BOOT_GAP_CAP + 1) fail('I4', i, 'RESUME over-count above the cap');
        tally('I2');
        if (w.view.N < before.N) fail('I2', i, 'RESUME lowered N');
        tally('I7');
        if (w.view.B < before.B) fail('I7', i, 'RESUME lowered B');
      } else if (roll < 0.82) {
        kindEv = 'LICENSE_SEEN';
        const iat = w.R - ri(0, 30 * DAY);
        iatSeen = Math.max(iatSeen, iat);
        sendTracked({ type: 'LICENSE_SEEN', iat });
        tally('I4');
        if (w.view.N - w.R > Math.max(before.N - before.R, 0)) fail('I4', i, 'LICENSE_SEEN pushed N above real time');
        tally('I2');
        if (w.view.N < before.N) fail('I2', i, 'LICENSE_SEEN lowered N');
      } else if (roll < 0.9) {
        kindEv = 'EVIDENCE';
        const v = pick([w.sys(), w.R, before.N + ri(-DAY, 12 * DAY), before.N + 7 * DAY, before.N + 11 * DAY]);
        sendTracked({ type: 'EVIDENCE', v });
        tally('I4');
        if (over(w.view.N - w.R) > over(before.N - before.R) + c.EVIDENCE_WINDOW_DEFAULT) fail('I4', i, 'EVIDENCE over-count above the window');
        tally('I2');
        if (w.view.N < before.N) fail('I2', i, 'EVIDENCE lowered N');
        if (verifiedExpected) {
          tally('I9');
          if (w.view.N !== before.N) fail('I9', i, 'evidence moved N while verified');
        }
      } else {
        kindEv = 'TICK2';
        w.R += pick([MIN, 5 * MIN]);
        const sys = w.sys();
        const mono = w.mono();
        sendTracked({ type: 'TICK', sys, mono });
        lastSent = { sys, mono };
        tally('I2');
        if (w.view.N < before.N) fail('I2', i, 'TICK lowered N');
      }
      tally('I10');
      if (verifiedExpected && w.view.trust !== 'verified') fail('I10', i, `trust ${w.view.trust} but a SYNC_OK was accepted this session`);
      if (!verifiedExpected && w.view.trust === 'verified') fail('I10', i, 'trust verified without a SYNC_OK this session');
      tally('I9');
      if (w.view.trust === 'verified' && Math.abs(w.view.B - w.R) > MIN && kindEv !== 'CLOCK') fail('I9', i, `verified but |B-R| = ${Math.abs(w.view.B - w.R)} ms`);
      if (w.view.trust === 'verified' && kindEv !== 'CLOCK' && Math.abs(w.view.N - w.R) > MIN) fail('I1', i, `verified but |N-R| = ${Math.abs(w.view.N - w.R)} ms`);
      if (w.view.pendingUnexplainedMs < 0) fail('I10', i, 'negative pending');
      floorsOk(i);
      prev = { N: w.view.N, B: w.view.B, R: w.R };
    }
    return { fails, hash };
  };

  const fuzz = () => {
    const n = opts.fuzzN === undefined ? 2000 : opts.fuzzN;
    const ev = opts.fuzzEvents === undefined ? 200 : opts.fuzzEvents;
    const seed0 = opts.seed === undefined ? 20261124 : opts.seed;
    const counts = {};
    const firstFail = {};
    let totalFails = 0;
    let nondeterministic = 0;
    let threw = null;
    for (let k = 0; k < n; k += 1) {
      const seed = seed0 + k;
      let a;
      try {
        a = fuzzOne(seed, ev, { counts });
        if (k % 20 === 0) {
          const b = fuzzOne(seed, ev, {}); // I6: the same events must give the very same result
          if (a.hash !== b.hash) nondeterministic += 1;
        }
      } catch (err) {
        threw = threw || { seed, err };
        continue;
      }
      for (const f of a.fails) {
        totalFails += 1;
        if (!firstFail[f.inv]) firstFail[f.inv] = f;
      }
    }
    const names = {
      I1: 'right after every SYNC_OK, |N-R| <= 60 s',
      I2: 'N never decreases except on SYNC_OK (across a restart: never below the stored record)',
      I3: 'inside a session, delta N == delta mono exactly, whatever the PC clock does',
      I4: 'N-R changes only on BOOT/RESUME/SYNC_OK/EVIDENCE; each BOOT/RESUME adds at most BOOT_GAP_CAP of over-count',
      I5: 'N respects all floors',
      I7: 'B never decreases except on SYNC_OK',
      I8: 'inside a session, delta B == delta mono unless the PC clock agrees with continuity',
      I9: 'when verified, |B-R| <= 60 s',
      I10: 'trust / pending bookkeeping is consistent',
      I11: 'the jump flag and its sync request appear exactly when the PC clock and mono disagree by more than 5 s',
    };
    for (const [inv, title] of Object.entries(names)) {
      const f = firstFail[inv];
      check(`FZ-${inv}`, `fuzz ${inv}: ${title} (${counts[inv] || 0} checks)`, !f, 'critical', f ? `seed ${f.seed}, event ${f.i}: ${f.msg}` : '');
    }
    check('FZ-I6', `fuzz I6: deterministic and inputs never mutated (inputs deep-frozen; ${Math.ceil(n / 20)} sequences replayed)`, nondeterministic === 0 && !threw, 'critical', threw ? `seed ${threw.seed}: ${threw.err && threw.err.stack}` : `${nondeterministic} sequences differed`);
    results.fuzz = { n, ev, seed0, counts, totalFails };
  };

  try {
    scenarios();
  } catch (err) {
    add('FAIL', 'critical', 'HARNESS', 'a scenario crashed', String(err && err.stack));
  }
  if (!opts.skipFuzz) fuzz();
  return results;
}

// ---------------------------------------------------------------- mutation check
/** Each mutation breaks ONE rule in memory (a copy of the engine source); at least one test must fail. */
const MUTATIONS = [
  ['R1', 'N follows the PC clock inside a session', 'const N = Math.max(s.N + dMono, floorOf(c, s.iatFloor, s.lastVerifiedN)); // R1, R5', 'const N = Math.max(s.N + dSys, floorOf(c, s.iatFloor, s.lastVerifiedN)); // R1, R5'],
  ['R1', 'jump detection off', 'const jump = s.lastMono != null && Math.abs(dSys - dMono) > c.JUMP_TOLERANCE; // R1', 'const jump = false; // R1'],
  ['R1', 'jump flagged but no sync requested', "acts.push({ type: 'REQUEST_SYNC', reason: 'jump' });\n    persist = true; // R7", 'persist = true; // R7'],
  ['R1', 'jump tolerance far too tight (1 ms)', 'const jump = s.lastMono != null && Math.abs(dSys - dMono) > c.JUMP_TOLERANCE; // R1', 'const jump = s.lastMono != null && Math.abs(dSys - dMono) > 0; // R1'],
  ['R2', 'boot gap not capped', 'counted = c.BOOT_GAP_CAP;\n      pending += gap - c.BOOT_GAP_CAP;', 'counted = gap;\n      pending += 0;'],
  ['R2', 'negative boot gap counted', 'if (gap < 0) {\n      counted = 0;', 'if (gap < 0) {\n      counted = -gap;'],
  ['R2', 'excess boot gap not added to pending', 'pending += gap - c.BOOT_GAP_CAP;', ''],
  ['R2', 'no REQUEST_SYNC(boot)', "[{ type: 'REQUEST_SYNC', reason: 'boot' }, { type: 'PERSIST', record: recordOf(next) }]", "[{ type: 'PERSIST', record: recordOf(next) }]"],
  ['R2', 'clockBehind not flagged at boot', "gap < 0) {\n      counted = 0;\n      addFlag(flags, 'clockBehind');", 'gap < 0) {\n      counted = 0;'],
  ['R3', 'resume ignores the PC clock (mono only)', 'const raw = Math.max(dSys, dMono); // R3', 'const raw = dMono; // R3'],
  ['R3', 'resume not capped', 'counted = c.BOOT_GAP_CAP;\n    pending += raw - c.BOOT_GAP_CAP;', 'counted = raw;\n    pending += 0;'],
  ['R3', 'no REQUEST_SYNC(resume)', "[{ type: 'REQUEST_SYNC', reason: 'resume' }]", '[]'],
  ['R3', 'resume keeps trust verified', 'lastMono: ev.mono, verifiedSession: false, pending };', 'lastMono: ev.mono, pending };'],
  ['R3', 'resume double counts (sys + mono)', 'const raw = Math.max(dSys, dMono); // R3', 'const raw = dSys + dMono; // R3'],
  ['R4', 'conflict check removed', "if (ev.net < c.buildDate || ev.net < s.iatFloor - c.IAT_TOLERANCE) return reject(s, c, 'conflict'); // R4", ''],
  ['R4', 'conflict tolerance ignored (net < iat rejected)', 'ev.net < s.iatFloor - c.IAT_TOLERANCE) return', 'ev.net < s.iatFloor) return'],
  ['R4', 'SYNC_OK cannot move N down', 'N: ev.net, // R4: exactly, up or down', 'N: Math.max(s.N, ev.net),'],
  ['R4', 'pending not reset by SYNC_OK', 'pending: 0,\n    lastPersistMono: ev.mono,', 'lastPersistMono: ev.mono,'],
  ['R4', 'trust not verified after SYNC_OK', 'verifiedSession: true,', 'verifiedSession: false,'],
  ['R4', 'rebaseDeltaMs not reported', 'rebaseDeltaMs: ev.net - nBefore,', 'rebaseDeltaMs: 0,'],
  ['R4', 'lastVerifiedN not stored', 'lastVerifiedN: ev.net,', 'lastVerifiedN: s.lastVerifiedN,'],
  ['R5', 'build-date floor removed', 'Math.max(c.buildDate, iat > 0', 'Math.max(0, iat > 0'],
  ['R5', 'iat floor removed', 'iat > 0 ? iat - c.IAT_TOLERANCE : 0', '0'],
  ['R5', 'lastVerifiedN floor removed', 'lastVerifiedN == null ? 0 : lastVerifiedN', '0'],
  ['R5', 'LICENSE_SEEN does not raise N', 'const N = Math.max(s.N, floorOf(c, iatFloor, s.lastVerifiedN)); // R5', 'const N = s.N; // R5'],
  ['R5', 'evidence can lower N', 'return build(s, { ...s, N: Math.max(s.N, ev.v) }, c, [], []);', 'return build(s, { ...s, N: ev.v }, c, [], []);'],
  ['R6', 'evidence window not enforced', 'if (ev.v > s.N + limitWindow) return build(s, s, c, [], []);', ''],
  ['R6', 'evidence windows swapped', 'recent ? c.EVIDENCE_WINDOW_VERIFIED : c.EVIDENCE_WINDOW_DEFAULT', 'recent ? c.EVIDENCE_WINDOW_DEFAULT : c.EVIDENCE_WINDOW_VERIFIED'],
  ['R6', 'always the 1-day window', 'recent ? c.EVIDENCE_WINDOW_VERIFIED : c.EVIDENCE_WINDOW_DEFAULT', 'c.EVIDENCE_WINDOW_VERIFIED'],
  ['R6', '"recent" has no 30-day limit', 's.N - s.lastVerifiedN <= c.FRESH_WARN', 'true'],
  ['R6', 'evidence accepted while verified in session', 'if (s.verifiedSession) return build(s, s, c, [], []); // OQ-7: N is exact right now, evidence adds nothing', ''],
  ['R7', 'no PERSIST after BOOT', "[{ type: 'REQUEST_SYNC', reason: 'boot' }, { type: 'PERSIST', record: recordOf(next) }]", "[{ type: 'REQUEST_SYNC', reason: 'boot' }]"],
  ['R7', 'no PERSIST after SYNC_OK', "build(s, next, c, [], [{ type: 'PERSIST', record: recordOf(next) }], {\n    rebaseDeltaMs", 'build(s, next, c, [], [], {\n    rebaseDeltaMs'],
  ['R7', 'no PERSIST after a jump', "acts.push({ type: 'REQUEST_SYNC', reason: 'jump' });\n    persist = true; // R7", "acts.push({ type: 'REQUEST_SYNC', reason: 'jump' });"],
  ['R7', 'no periodic PERSIST', 'if (s.lastPersistMono == null || ev.mono - s.lastPersistMono >= c.PERSIST_EVERY) persist = true; // R7', ''],
  ['R7', 'periodic PERSIST every tick', 'ev.mono - s.lastPersistMono >= c.PERSIST_EVERY) persist = true; // R7', 'ev.mono - s.lastPersistMono >= 0) persist = true; // R7'],
  ['R7', 'record loses pendingUnexplainedMs', '  pendingUnexplainedMs: s.pending,\n', ''],
  ['R7', 'record loses the iat floor', 'floors: { iat: s.iatFloor },', 'floors: { iat: 0 },'],
  ['R8', 'expiry guard removed', "if (num(ev.expMs) && !s.verifiedSession && N >= ev.expMs - DAY) acts.push({ type: 'REQUEST_SYNC', reason: 'expiry' }); // R8", ''],
  ['R8', 'expiry guard also when verified', 'num(ev.expMs) && !s.verifiedSession && N >= ev.expMs - DAY', 'num(ev.expMs) && N >= ev.expMs - DAY'],
  ['R8', 'expiry guard threshold wrong', 'N >= ev.expMs - DAY', 'N >= ev.expMs'],
  ['R9', 'no verifyWarn flag', "if (age != null && age >= c.FRESH_WARN) standing.push('verifyWarn'); // R9", ''],
  ['R9', 'no verifyLimit flag', "if (age != null && age >= c.FRESH_LIMIT) standing.push('verifyLimit');", ''],
  ['R9', 'verifyWarn one millisecond late', 'age >= c.FRESH_WARN) standing', 'age > c.FRESH_WARN) standing'],
  ['R9', 'verification age off by 1 ms', 'next.N - next.lastVerifiedN;', 'next.N - next.lastVerifiedN + 1;'],
  ['R10', 'legacy number loads as verified', 'lastSys: p, lastVerifiedN: null, pending: 0, iat: 0 }; // legacy: a bare calendar value', 'lastSys: p, lastVerifiedN: p, pending: 0, iat: 0 }; // legacy: a bare calendar value'],
  ['R10', 'legacy {T,S} record ignored', 'if (sane(p.T)) return {', 'if (false) return {'],
  ['R10', 'legacy {T,S} loses S', 'lastSys: sane(p.S) ? p.S : p.T, lastVerifiedN: null, pending: 0, iat: 0 }; // legacy {T, S}', 'lastSys: p.T, lastVerifiedN: null, pending: 0, iat: 0 }; // legacy {T, S}'],
  ['R11', 'B follows the PC clock unconditionally', 'if (!jump && Math.abs(ev.sys - bCont) <= c.JUMP_TOLERANCE) {', 'if (true) {'],
  ['R11', 'B accepts the PC clock after a jump (rate test only)', 'if (!jump && Math.abs(ev.sys - bCont) <= c.JUMP_TOLERANCE) {', 'if (!jump) {'],
  ['R11', 'B is not N when verified', 'B = N; // R11: verified', 'B = s.B + dMono; // R11: verified'],
  ['R11', 'B can go backward when accepting the PC clock', 'B = Math.max(s.B, ev.sys); // R11: the PC clock behaves', 'B = ev.sys; // R11: the PC clock behaves'],
  ['R11', 'B follows a boot clock that is behind', "if (sys < lastB) {\n    addFlag(flags, 'clockBehind');\n    return lastB;", "if (sys < lastB) {\n    addFlag(flags, 'clockBehind');\n    return sys;"],
  ['R11', 'clockFarAhead rule removed', 'if (sys > N + c.BUSINESS_SANITY_CEILING) {', 'if (false) {'],
  ['R11', 'clockFarAhead may lower B', 'return Math.max(lastB, N);', 'return N;'],
  ['R11', 'dateUncertain not flagged at boot', "if (gap > c.BOOT_GAP_CAP) addFlag(flags, 'dateUncertain');", ''],
  ['R11', 'B rebase delta not reported', 'rebaseBDeltaMs: ev.net - bBefore,', 'rebaseBDeltaMs: 0,'],
  ['R11', 'SYNC_OK does not set B', 'B: ev.net,', 'B: s.B,'],
];

function mutationCheck(opts) {
  const rows = [];
  for (const [rule, desc, find, repl] of MUTATIONS) {
    const n = ENGINE_SRC.split(find).length - 1;
    if (n !== 1) {
      rows.push({ rule, desc, status: `HARNESS: pattern found ${n} times` });
      continue;
    }
    let caught;
    try {
      const E = loadEngine(ENGINE_SRC.replace(find, () => repl));
      const res = runSuite(E, { fuzzN: opts.fuzzN, fuzzEvents: 200, seed: opts.seed });
      caught = res.filter((r) => r.kind === 'FAIL').map((r) => r.id);
    } catch (err) {
      caught = ['crash'];
    }
    rows.push({ rule, desc, status: caught.length ? 'caught' : 'SURVIVED', by: [...new Set(caught)].slice(0, 6).join(',') });
  }
  return rows;
}

// ---------------------------------------------------------------- run
(function main() {
  const argv = process.argv.slice(2);
  const argNum = (name, dflt) => {
    const a = argv.find((x) => x.startsWith(`--${name}=`));
    return a ? Number(a.split('=')[1]) : dflt;
  };
  const seed = argNum('seed', 20261124);
  const E = loadEngine(ENGINE_SRC);
  const results = runSuite(E, { seed });
  const fuzz = results.fuzz;
  const sevRank = { critical: 0, high: 1, medium: 2, low: 3, '': 4 };
  const fails = results.filter((r) => r.kind === 'FAIL').sort((a, b) => sevRank[a.sev] - sevRank[b.sev]);
  const limits = results.filter((r) => r.kind === 'LIMIT');
  const passes = results.filter((r) => r.kind === 'PASS');
  console.log(`\n==== TIME AUTHORITY QA: ${passes.length} passed, ${fails.length} failed, ${limits.length} known limits measured ====\n`);
  console.log(`fuzz: seed ${fuzz.seed0}, ${fuzz.n} sequences x ${fuzz.ev} events, ${Object.entries(fuzz.counts).map(([k, v]) => `${k}:${v}`).join(' ')}`);
  console.log(`      reproduce one sequence: node qa/time-authority-qa.js --seed=<seed> (sequence i uses seed+i)\n`);
  for (const r of fails) console.log(`FAIL [${r.sev}] ${r.id}  ${r.title}${r.note ? `\n      ${r.note}` : ''}\n`);
  for (const r of limits) console.log(`LIMIT        ${r.id}  ${r.title}${r.note ? `\n      ${r.note}` : ''}\n`);
  if (argv.includes('--verbose')) for (const r of passes) console.log(`PASS         ${r.id}  ${r.title}`);

  let survived = 0;
  if (!argv.includes('--no-mutation')) {
    const rows = mutationCheck({ fuzzN: argNum('mutation-fuzz', 300), seed });
    survived = rows.filter((r) => r.status !== 'caught').length;
    console.log(`\n==== MUTATION CHECK: ${rows.length - survived} of ${rows.length} broken rules caught by at least one test ====`);
    for (const r of rows) console.log(`${r.status === 'caught' ? 'caught  ' : 'SURVIVED'} ${r.rule.padEnd(3)} ${r.desc}${r.by ? `   <- ${r.by}` : ''}${r.status.startsWith('HARNESS') ? `   (${r.status})` : ''}`);
    const byRule = {};
    for (const r of rows) byRule[r.rule] = (byRule[r.rule] || 0) + (r.status === 'caught' ? 0 : 1);
    console.log(`\nrules with no surviving mutation: ${Object.keys(byRule).filter((k) => !byRule[k]).join(' ')}${Object.keys(byRule).some((k) => byRule[k]) ? `\nrules with a surviving mutation: ${Object.keys(byRule).filter((k) => byRule[k]).join(' ')}` : ''}`);
  }
  process.exit(fails.some((f) => f.sev === 'critical') ? 2 : fails.length || survived ? 1 : 0);
})();
