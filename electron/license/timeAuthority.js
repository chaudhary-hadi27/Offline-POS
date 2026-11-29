'use strict';

/**
 * TIME AUTHORITY (Phase A: a pure state machine, not wired into the POS yet).
 * Rules and scenarios: docs/TIME_AUTHORITY_SPEC.md. Tests: qa/time-authority-qa.js.
 *
 * N = best-known REAL time, the only time the license term is judged against.
 * B = business time (stamps for orders / shifts / reports later); never used for the license.
 *
 * Pure on purpose: no fs, no electron, no network, no Date.now, no timers, no randomness.
 * Everything arrives as an event (with `sys` = PC clock and `mono` = monotonic timer) and
 * step() returns a NEW state, a view and a list of actions. Inputs are never mutated.
 */

const SEC = 1000;
const HOUR = 60 * 60 * SEC;
const DAY = 24 * HOUR;

// ---- constants (exported; `cfg` of step() can override them in tests) ----
const BOOT_GAP_CAP = 7 * DAY; // most that is believed for time the POS was not running (per boot / resume)
const JUMP_TOLERANCE = 5 * SEC; // PC clock vs monotonic timer disagreement that counts as a jump
const FRESH_WARN = 30 * DAY; // verification age: warning (also the "recent" limit for the 1-day evidence window)
const FRESH_LIMIT = 90 * DAY; // verification age: limit (flag only in this phase)
const EVIDENCE_WINDOW_VERIFIED = 1 * DAY;
const EVIDENCE_WINDOW_DEFAULT = 10 * DAY;
const IAT_TOLERANCE = HOUR;
const PERSIST_EVERY = 60 * SEC;
const BUSINESS_SANITY_CEILING = 90 * DAY; // a boot-time PC date further ahead than this is not believed for B
const BUILD_DATE = Date.UTC(2026, 10, 22); // keep equal to onlineTime.APP_MIN_DATE; bump at every release

const DEFAULTS = Object.freeze({
  BOOT_GAP_CAP,
  JUMP_TOLERANCE,
  FRESH_WARN,
  FRESH_LIMIT,
  EVIDENCE_WINDOW_VERIFIED,
  EVIDENCE_WINDOW_DEFAULT,
  IAT_TOLERANCE,
  PERSIST_EVERY,
  BUSINESS_SANITY_CEILING,
  buildDate: BUILD_DATE,
});

const SANE_MIN = Date.UTC(2000, 0, 1);
const SANE_MAX = Date.UTC(2200, 0, 1);
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const sane = (v) => num(v) && v >= SANE_MIN && v <= SANE_MAX;
const addFlag = (flags, name) => {
  if (!flags.includes(name)) flags.push(name);
};

/** Floors of N (R5): the build date, the newest license issue date (minus the tolerance), the last verified time. */
function floorOf(c, iat, lastVerifiedN) {
  return Math.max(c.buildDate, iat > 0 ? iat - c.IAT_TOLERANCE : 0, lastVerifiedN == null ? 0 : lastVerifiedN);
}

/** Any stored record -> { N, B, lastSys, lastVerifiedN, pending, iat } or null (R10). */
function normalizePersisted(p) {
  if (sane(p)) return { N: p, B: p, lastSys: p, lastVerifiedN: null, pending: 0, iat: 0 }; // legacy: a bare calendar value
  if (p && typeof p === 'object') {
    if (sane(p.N)) {
      return {
        N: p.N,
        B: sane(p.B) ? p.B : p.N,
        lastSys: sane(p.lastSys) ? p.lastSys : p.N,
        lastVerifiedN: sane(p.lastVerifiedN) ? p.lastVerifiedN : null,
        pending: num(p.pendingUnexplainedMs) && p.pendingUnexplainedMs > 0 ? p.pendingUnexplainedMs : 0,
        iat: p.floors && sane(p.floors.iat) ? p.floors.iat : 0,
      };
    }
    if (sane(p.T)) return { N: p.T, B: p.T, lastSys: sane(p.S) ? p.S : p.T, lastVerifiedN: null, pending: 0, iat: 0 }; // legacy {T, S}
  }
  return null;
}

function createState(opts = {}) {
  return {
    v: 1,
    loaded: normalizePersisted(opts.persisted),
    started: false,
    N: null,
    B: null,
    lastSys: null,
    lastMono: null,
    verifiedSession: false,
    lastVerifiedN: null,
    pending: 0,
    iatFloor: 0,
    lastPersistMono: null,
    standing: [],
  };
}

const recordOf = (s) => ({
  v: 1,
  N: s.N,
  B: s.B,
  lastSys: s.lastSys,
  lastVerifiedN: s.lastVerifiedN,
  pendingUnexplainedMs: s.pending,
  floors: { iat: s.iatFloor },
});
const trustOf = (s) => (s.verifiedSession ? 'verified' : s.lastVerifiedN != null ? 'carried' : 'unverified');

/** Assemble { state, view, actions } from the next state, the flags of this event and its actions. */
function build(prev, next, c, flags, acts, extra = {}) {
  const age = next.N == null || next.lastVerifiedN == null ? null : next.N - next.lastVerifiedN;
  const standing = [];
  if (age != null && age >= c.FRESH_WARN) standing.push('verifyWarn'); // R9
  if (age != null && age >= c.FRESH_LIMIT) standing.push('verifyLimit');
  const state = { ...next, standing };
  const actions = flags.map((name) => ({ type: 'FLAG', name }));
  for (const name of standing) if (!prev.standing.includes(name)) actions.push({ type: 'FLAG', name });
  actions.push(...acts);
  const view = {
    N: state.N,
    B: state.B,
    trust: trustOf(state),
    verificationAgeMs: age,
    pendingUnexplainedMs: state.pending,
    rebaseDeltaMs: extra.rebaseDeltaMs || 0,
    rebaseBDeltaMs: extra.rebaseBDeltaMs || 0,
    bSource: extra.bSource || 'none',
    flags: [...flags, ...standing],
  };
  return { state, view, actions };
}

const reject = (s, c, name) => build(s, s, c, [name], []);

/** B after a boot / resume (R11). */
function businessOnReset(lastB, N, sys, c, flags) {
  if (sys < lastB) {
    addFlag(flags, 'clockBehind');
    return lastB;
  }
  if (sys > N + c.BUSINESS_SANITY_CEILING) {
    addFlag(flags, 'clockFarAhead');
    return Math.max(lastB, N);
  }
  return sys;
}

function onBoot(s, ev, c) {
  if (!num(ev.sys)) return reject(s, c, 'badEvent');
  const rec = ev.persisted !== undefined ? normalizePersisted(ev.persisted) : s.loaded;
  const mono = num(ev.mono) ? ev.mono : null;
  const flags = [];
  let N;
  let B;
  let pending = 0;
  let lastVerifiedN = null;
  let iat = 0;
  if (!rec) {
    N = Math.max(c.buildDate, ev.sys); // fresh install: nothing to go on (OQ-8)
    B = N;
  } else {
    pending = rec.pending;
    lastVerifiedN = rec.lastVerifiedN;
    iat = rec.iat;
    const gap = ev.sys - rec.lastSys; // R2
    let counted;
    if (gap < 0) {
      counted = 0;
      addFlag(flags, 'clockBehind');
    } else if (gap <= c.BOOT_GAP_CAP) {
      counted = gap;
    } else {
      counted = c.BOOT_GAP_CAP;
      pending += gap - c.BOOT_GAP_CAP;
      addFlag(flags, 'gapCapped');
    }
    N = Math.max(rec.N + counted, floorOf(c, iat, lastVerifiedN)); // R5
    B = businessOnReset(rec.B, N, ev.sys, c, flags); // R11
    if (gap > c.BOOT_GAP_CAP) addFlag(flags, 'dateUncertain');
  }
  const next = {
    ...s,
    started: true,
    N,
    B,
    lastSys: ev.sys,
    lastMono: mono,
    verifiedSession: false,
    lastVerifiedN,
    pending,
    iatFloor: iat,
    lastPersistMono: mono,
    standing: [],
  };
  return build(next, next, c, flags, [{ type: 'REQUEST_SYNC', reason: 'boot' }, { type: 'PERSIST', record: recordOf(next) }], { bSource: 'pc' });
}

function onTick(s, ev, c) {
  if (!s.started) return reject(s, c, 'notStarted');
  if (!num(ev.sys) || !num(ev.mono)) return reject(s, c, 'badEvent');
  const flags = [];
  let dMono = s.lastMono == null ? 0 : ev.mono - s.lastMono;
  if (dMono < 0) {
    dMono = 0;
    addFlag(flags, 'monoBackward');
  }
  const dSys = ev.sys - s.lastSys;
  const jump = s.lastMono != null && Math.abs(dSys - dMono) > c.JUMP_TOLERANCE; // R1
  const N = Math.max(s.N + dMono, floorOf(c, s.iatFloor, s.lastVerifiedN)); // R1, R5
  let B;
  let bSource;
  if (s.verifiedSession) {
    B = N; // R11: verified
    bSource = 'verified';
  } else {
    const bCont = s.B + dMono; // the continuity clock
    if (!jump && Math.abs(ev.sys - bCont) <= c.JUMP_TOLERANCE) {
      B = Math.max(s.B, ev.sys); // R11: the PC clock behaves, accept it (never backward)
      bSource = 'pc';
    } else {
      B = bCont; // R11: ignore the PC clock
      bSource = 'continuity';
    }
  }
  const acts = [];
  let persist = false;
  if (jump) {
    addFlag(flags, 'jump');
    acts.push({ type: 'REQUEST_SYNC', reason: 'jump' });
    persist = true; // R7
  }
  if (num(ev.expMs) && !s.verifiedSession && N >= ev.expMs - DAY) acts.push({ type: 'REQUEST_SYNC', reason: 'expiry' }); // R8
  if (s.lastPersistMono == null || ev.mono - s.lastPersistMono >= c.PERSIST_EVERY) persist = true; // R7
  const next = { ...s, N, B, lastSys: ev.sys, lastMono: ev.mono, lastPersistMono: persist ? ev.mono : s.lastPersistMono };
  if (persist) acts.push({ type: 'PERSIST', record: recordOf(next) });
  return build(s, next, c, flags, acts, { bSource });
}

function onResume(s, ev, c) {
  if (!s.started) return reject(s, c, 'notStarted');
  if (!num(ev.sys) || !num(ev.mono)) return reject(s, c, 'badEvent');
  const flags = [];
  const dSys = ev.sys - s.lastSys;
  const dMono = s.lastMono == null ? 0 : ev.mono - s.lastMono;
  const raw = Math.max(dSys, dMono); // R3
  let counted;
  let pending = s.pending;
  if (raw < 0) {
    counted = 0;
    addFlag(flags, 'clockBehind');
  } else if (raw <= c.BOOT_GAP_CAP) {
    counted = raw;
  } else {
    counted = c.BOOT_GAP_CAP;
    pending += raw - c.BOOT_GAP_CAP;
    addFlag(flags, 'gapCapped');
  }
  const N = Math.max(s.N + counted, floorOf(c, s.iatFloor, s.lastVerifiedN));
  const B = businessOnReset(s.B, N, ev.sys, c, flags);
  if (raw > c.BOOT_GAP_CAP) addFlag(flags, 'dateUncertain');
  const next = { ...s, N, B, lastSys: ev.sys, lastMono: ev.mono, verifiedSession: false, pending };
  return build(s, next, c, flags, [{ type: 'REQUEST_SYNC', reason: 'resume' }], { bSource: 'pc' });
}

function onSyncOk(s, ev, c) {
  if (!s.started) return reject(s, c, 'notStarted');
  if (!num(ev.net) || !num(ev.sys) || !num(ev.mono)) return reject(s, c, 'badEvent');
  if (ev.net < c.buildDate || ev.net < s.iatFloor - c.IAT_TOLERANCE) return reject(s, c, 'conflict'); // R4
  const dMono = s.lastMono == null ? 0 : Math.max(0, ev.mono - s.lastMono);
  const nBefore = s.N + dMono; // where N would be right now without the verification
  const bBefore = s.verifiedSession ? nBefore : s.B + dMono;
  const next = {
    ...s,
    N: ev.net, // R4: exactly, up or down
    B: ev.net,
    lastSys: ev.sys,
    lastMono: ev.mono,
    verifiedSession: true,
    lastVerifiedN: ev.net,
    pending: 0,
    lastPersistMono: ev.mono,
  };
  return build(s, next, c, [], [{ type: 'PERSIST', record: recordOf(next) }], {
    rebaseDeltaMs: ev.net - nBefore,
    rebaseBDeltaMs: ev.net - bBefore,
    bSource: 'verified',
  });
}

function onLicenseSeen(s, ev, c) {
  if (!s.started) return reject(s, c, 'notStarted');
  if (!num(ev.iat) || ev.iat <= 0) return reject(s, c, 'badEvent');
  const iatFloor = Math.max(s.iatFloor, ev.iat);
  const N = Math.max(s.N, floorOf(c, iatFloor, s.lastVerifiedN)); // R5
  return build(s, { ...s, iatFloor, N }, c, [], []);
}

function onEvidence(s, ev, c) {
  if (!s.started) return reject(s, c, 'notStarted');
  if (!num(ev.v)) return reject(s, c, 'badEvent');
  if (s.verifiedSession) return build(s, s, c, [], []); // OQ-7: N is exact right now, evidence adds nothing
  const recent = s.lastVerifiedN != null && s.N >= s.lastVerifiedN && s.N - s.lastVerifiedN <= c.FRESH_WARN;
  const limitWindow = recent ? c.EVIDENCE_WINDOW_VERIFIED : c.EVIDENCE_WINDOW_DEFAULT; // R6
  if (ev.v > s.N + limitWindow) return build(s, s, c, [], []);
  return build(s, { ...s, N: Math.max(s.N, ev.v) }, c, [], []);
}

/** The one entry point. Never mutates `state` or `event`. */
function step(state, event, cfg) {
  const c = cfg ? { ...DEFAULTS, ...cfg } : DEFAULTS;
  switch (event && event.type) {
    case 'BOOT':
      return onBoot(state, event, c);
    case 'TICK':
      return onTick(state, event, c);
    case 'RESUME':
      return onResume(state, event, c);
    case 'SYNC_OK':
      return onSyncOk(state, event, c);
    case 'SYNC_FAIL':
      return build(state, state, c, [], []);
    case 'LICENSE_SEEN':
      return onLicenseSeen(state, event, c);
    case 'EVIDENCE':
      return onEvidence(state, event, c);
    default:
      return reject(state, c, 'badEvent');
  }
}

module.exports = {
  BOOT_GAP_CAP,
  JUMP_TOLERANCE,
  FRESH_WARN,
  FRESH_LIMIT,
  EVIDENCE_WINDOW_VERIFIED,
  EVIDENCE_WINDOW_DEFAULT,
  IAT_TOLERANCE,
  PERSIST_EVERY,
  BUSINESS_SANITY_CEILING,
  BUILD_DATE,
  DEFAULTS,
  createState,
  step,
  normalizePersisted,
};
