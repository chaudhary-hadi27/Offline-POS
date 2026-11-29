# Time Authority: specification (Phase A: pure engine, not wired in yet)

Status: Phase A. `electron/license/timeAuthority.js` is a pure state machine with its own tests
(`qa/time-authority-qa.js`). **Nothing in the running POS uses it yet.** Phases B/C (wiring into the license
manager, orders, shifts, reports) are separate, later changes.

## 1. Idea in plain words

The license term is judged against **N**, the best-known REAL time. The PC clock is never the authority.

* While the POS is running, N moves only with the monotonic timer (`mono`), never with the PC clock.
* Time the POS was NOT running (power off, sleep) can only be estimated from the PC clock. That estimate is
  capped (7 days per boot/resume) so a wrong PC clock can over-count only a bounded amount.
* Whenever the internet confirms the real date (the shell has already checked 2-of-3 sources), N becomes
  that date **exactly**, moving up or down. Every earlier error is healed.
* **B** ("business time", later used to stamp orders, shifts and reports) is a separate, friendlier clock. It
  follows the PC clock only while the PC clock behaves, and is never used to enforce the license.

Invariant: after a verification N equals real time (error < 60 s). Inside a running session the PC clock has
zero influence on N. Errors can only appear at BOOT/RESUME gaps, are bounded, and the next verification heals
them exactly.

## 2. Engine API (pure)

No `fs`, no `electron`, no network, no `Date.now`, no timers, no randomness. Inputs only through events.

```
createState(opts?)            -> state       opts.persisted: stored record, any format (see 5)
step(state, event, cfg?)      -> { state, view, actions }     never mutates its inputs
```

Events (all numbers are epoch/monotonic milliseconds):

| Event | Fields |
|---|---|
| `BOOT` | `sys`, `mono` (see OQ-5), `persisted` (optional: defaults to the one given to `createState`) |
| `TICK` | `sys`, `mono`, `expMs?` (end of the running license) |
| `RESUME` | `sys`, `mono` (the PC woke from sleep) |
| `SYNC_OK` | `net`, `sys`, `mono` (`net` = real time, already verified by the shell) |
| `SYNC_FAIL` | none (no effect) |
| `LICENSE_SEEN` | `iat` (issue time of a license on this PC) |
| `EVIDENCE` | `v` (newest order/backup stamp) |

`view`: `{ N, B, trust, verificationAgeMs, pendingUnexplainedMs, rebaseDeltaMs, rebaseBDeltaMs, bSource, flags[] }`

* `trust`: `verified` = `SYNC_OK` in this session with no `BOOT`/`RESUME` since; `carried` = verified earlier but a
  `BOOT`/`RESUME` happened since; `unverified` = never verified.
* `flags` = flags raised by this event plus the standing ones (`verifyWarn`, `verifyLimit`).
* `bSource`: `verified` | `pc` | `continuity` | `none` (where B came from on this event).

`actions`: `PERSIST{record}`, `REQUEST_SYNC{reason: boot|resume|jump|expiry|retry}`, `FLAG{name}`.
The engine never locks anything and never edits anything outside itself.

`cfg` overrides the constants below (and `buildDate`) for tests.

## 3. Constants (top of the file, exported)

| Name | Value |
|---|---|
| `BOOT_GAP_CAP` | 7 days |
| `JUMP_TOLERANCE` | 5 s |
| `FRESH_WARN` | 30 days |
| `FRESH_LIMIT` | 90 days |
| `EVIDENCE_WINDOW_VERIFIED` | 1 day |
| `EVIDENCE_WINDOW_DEFAULT` | 10 days |
| `IAT_TOLERANCE` | 1 hour |
| `PERSIST_EVERY` | 60 s |
| `BUSINESS_SANITY_CEILING` | 90 days |
| `BUILD_DATE` (`cfg.buildDate`) | 2026-11-22 (keep equal to `onlineTime.APP_MIN_DATE`; bump each release) |

## 4. Rules

* **R1 In-session time.** On `TICK`: `N += mono - lastMono`. The PC clock is not used. If
  `|(sys - lastSys) - (mono - lastMono)| > JUMP_TOLERANCE`: `FLAG jump` and `REQUEST_SYNC(jump)`; N is unaffected.
  The new `sys` becomes the baseline, so one jump raises one flag.
* **R2 BOOT gap.** `gap = sys - persisted.lastSys`. `gap < 0`: count 0, `FLAG clockBehind`. `0 <= gap <= CAP`: count
  `gap`. `gap > CAP`: count `CAP`, add `gap - CAP` to `pendingUnexplainedMs`, `FLAG gapCapped`. Always
  `REQUEST_SYNC(boot)`.
* **R3 RESUME.** `counted = clamp(max(sysDelta, monoDelta), 0, CAP)`, same pending logic. `REQUEST_SYNC(resume)`.
* **R4 SYNC_OK.** Ignored with `FLAG conflict` if `net < buildDate` or `net < maxIatSeen - IAT_TOLERANCE`.
  Otherwise `N = net` exactly (up or down); pending reset; trust `verified`; `lastVerifiedN = net`;
  `rebaseDeltaMs = N_after - N_before`; `PERSIST`.
* **R5 Floors.** `N >= buildDate`, `N >= maxIatSeen - IAT_TOLERANCE` (see OQ-1), `N >= lastVerifiedN`. N never
  decreases on any event except `SYNC_OK`.
* **R6 EVIDENCE.** Accepted only if `v <= N + window`; `window = EVIDENCE_WINDOW_VERIFIED` if the last
  verification is within 30 days of N, else `EVIDENCE_WINDOW_DEFAULT`; then `N = max(N, v)`. While trust is
  `verified` (this session) evidence is ignored (see OQ-7).
* **R7 PERSIST** is emitted after `BOOT`, after `SYNC_OK`, after a jump, and on `TICK` once `PERSIST_EVERY` has
  elapsed. Record: `{ v:1, N, B, lastSys, lastVerifiedN, pendingUnexplainedMs, floors:{iat} }` (B added, see OQ-6).
* **R8 Expiry guard.** On `TICK` with `expMs`, trust != verified and `N >= expMs - 1 day`: `REQUEST_SYNC(expiry)`.
* **R9 Verification age.** `verificationAgeMs = N - lastVerifiedN` (null if never). `FLAG verifyWarn` at
  `>= FRESH_WARN`, `verifyLimit` at `>= FRESH_LIMIT`. Flags only, no enforcement in this phase.
* **R10 Legacy.** An old record (a bare calendar value, or `{T, S}`) starts as `unverified` with `N` = that value
  and never causes a jump by itself.
* **R11 Business clock B** (not used for license enforcement):
  * trust `verified`: `B = N`.
  * otherwise B follows a continuity clock (`B += mono delta`). If the PC clock agrees with it, `sys` is accepted
    as B (never below the previous B). On a detected jump `sys` is ignored and `REQUEST_SYNC(jump)` is emitted.
  * `BOOT`/`RESUME`: `sys < lastB` -> `B = lastB`, `FLAG clockBehind`. `sys > N + BUSINESS_SANITY_CEILING` ->
    ignore `sys`, `B` is N-based, `FLAG clockFarAhead`. Otherwise accept `sys`. If the gap is above `CAP`:
    `FLAG dateUncertain` (and the boot/resume sync request).
  * B never decreases on any event except `SYNC_OK`; after `SYNC_OK`, `B = N` and the rebase deltas are reported.

## 5. Persisted record formats

* New: `{ v:1, N, B, lastSys, lastVerifiedN, pendingUnexplainedMs, floors:{iat} }`.
* Legacy number: `N = B = lastSys = value`, unverified.
* Legacy object `{ T, S }` (the current calendar record): `N = B = T`, `lastSys = S` (or `T` if absent), unverified.
* Missing/invalid: fresh install (see OQ-8).

## 6. Scenarios (each is a named test with exact numbers; R = simulated real time)

| ID | Scenario | Expected |
|---|---|---|
| S1 | online, 3 days of normal running | `abs(N-R) < 60 s` |
| S2 | online, PC clock +1 year mid-session | N unchanged by the jump, `REQUEST_SYNC(jump)`, after `SYNC_OK` N = R, days lost 0 |
| S3 | offline, PC clock +1 year mid-session | delta N = delta mono exactly, days lost 0 |
| S4 | offline, PC clock -1 year mid-session | delta N = delta mono exactly, days gained 0 |
| S5 | offline, PC off 3 days, clock correct | +3 days |
| S6 | offline, PC off 3 days, frozen clock (dead battery) | +0; a later `SYNC_OK` gives N = R (+3 days true-up) |
| S7 | offline, PC off 20 days, clock correct | +7 days, pending 13 days; `SYNC_OK` exact |
| S8 | offline, boot with clock +1 year | +7 days, pending set; later boot with clock fixed: gap < 0 -> +0; `SYNC_OK` exact |
| S9 | boot with clock -1 year | +0, `clockBehind`, N unchanged |
| S10 | resume after 2 h sleep; after 3-day sleep where mono did not advance | +2 h and sync requested; sysDelta used (+3 days) |
| S11 | legacy poisoned record N = year 2030 (R = 2026) | after `SYNC_OK` N = R, no floor violation |
| S12 | `SYNC_OK` older than an iat seen by more than 1 h | ignored, `conflict`, N unchanged |
| S13 | evidence +7 days / +11 days | +7 ignored when verified within 30 days, accepted when never verified; +11 always ignored |
| S14 | property: no non-sync event lowers N | holds |
| S15 | expiry within 1 day | `REQUEST_SYNC(expiry)` when unverified, not when verified |
| S16 | verification age flags | exactly at 30 and 90 days |
| S17 | crash loop: 20 boots within one minute | total drift < 1 minute |
| S18 | **ACCEPTED LIMITATION**: offline user resets the clock back at every boot, powers off nightly | gains exactly the off-time; `verifyWarn`/`verifyLimit` appear |
| S19 | legacy calendar-only record | loads as unverified, no jump |
| S20 | online, PC clock 2030 mid-session | B stays the real date (error < 60 s) |
| S21 | offline, PC clock 2030 mid-session | B advances only by mono (error 0) |
| S22 | offline, PC clock 2015 mid-session | same; B never goes backward |
| S23 | boot with PC clock 2015 after a normal session | B = lastB (+0), `clockBehind` |
| S24 | boot with PC clock 2030 (> 90 days ahead) | B is N-based, `clockFarAhead`, `REQUEST_SYNC(boot)` |
| S25 | boot with PC clock +30 days | accepted, `dateUncertain`, `REQUEST_SYNC(boot)`; after `SYNC_OK` B = N and the rebase delta equals the correction |
| S26 | 20-day legitimate power-off, correct clock | B accepts `sys` (inside the ceiling), no wrong flag |

## 7. Fuzz invariants (seeded PRNG; 2000 sequences x 200 events; adversary sets the PC clock at will)

I1 right after every `SYNC_OK`, `abs(N-R) <= 60 s`. I2 N never decreases except on `SYNC_OK` (across a restart:
never below the stored record). I3 inside a session, delta N = delta mono exactly. I4 N-R changes only on
BOOT/RESUME/SYNC_OK/EVIDENCE (LICENSE_SEEN may only move N toward real time); each BOOT/RESUME adds at most
`BOOT_GAP_CAP` of over-count. I5 N respects all floors. I6 deterministic, inputs never mutated (inputs are
deep-frozen). I7 B never decreases except on `SYNC_OK`. I8 inside a session delta B = delta mono unless sys agrees
with continuity. I9 when verified, `abs(B-R) <= 60 s`. I10 trust and pending bookkeeping are consistent (trust is
`verified` exactly when a `SYNC_OK` was accepted since the last `BOOT`/`RESUME`; pending is never negative). I11 the
`jump` flag and its `REQUEST_SYNC(jump)` appear exactly when the PC clock and the monotonic timer disagree by more than
`JUMP_TOLERANCE` (independent oracle).

The fuzz world: real time R advances; the PC clock is `R + offset` (or frozen) and the adversary may change it at any
time; the monotonic timer restarts at every boot and may or may not count sleep; the network is randomly up or down;
orders/backups carry PC-clock stamps; starting records are fresh, legacy, poisoned (2030) or new-format with errors.
Events and states are deep-frozen, and every 20th sequence is replayed to prove determinism.

## 7b. Extra checks beyond the scenario table

F1 floors (build date, iat, lastVerifiedN, edited record). F2 PERSIST triggers, record shape, survival across a restart
(pending, verification, iat floor). F3 resume cap and the trust model. F4 B never decreases (OQ-4). F5 purity
(deep-frozen inputs, determinism). F6 bad or early events never throw. F7 fresh install. F8 jump tolerance boundary
(exactly 5 s is no jump). F9 `clockBehind` from R2 alone. F10 `B = N` while verified, also after a floor lifts N.

## 7c. Mutation check

`qa/time-authority-qa.js` breaks each rule R1-R11 in memory (58 mutations of a copy of the engine source) and requires
at least one scenario or invariant to fail for each. A mutation that cannot be caught is reported as SURVIVED.

## 8. Open questions (ambiguities and conflicts; the customer-safe reading was used and is marked)

* **OQ-1 (R4 vs R5).** R4 accepts a `net` up to 1 h older than an iat and sets `N = net` exactly, but R5 says
  `N >= every iat`. In that 1-hour band the two cannot both hold. *Used:* the iat floor is `iat - IAT_TOLERANCE`
  everywhere (exactness after verification wins; the customer can only gain at most 1 hour).
* **OQ-2 (R11 "agrees with continuity").** The rate test alone would accept a jumped clock one tick later (the new
  clock runs at a normal rate), so S21 would fail. *Used:* sys is accepted only if BOTH the rate test (R1) and the
  position test (`abs(sys - (B + mono delta)) <= JUMP_TOLERANCE`) pass.
* **OQ-3 (rebase delta).** R4 defines `rebaseDeltaMs = N_after - N_before`, but R11/S25 want the correction for
  stamps made while unverified, which are B-based. *Used:* `rebaseDeltaMs` is the N-based value (R4 literal) and
  the extra `rebaseBDeltaMs = B_after - B_before` is the correction for B stamps. Please decide which one the shell
  should consume (S25 asserts both).
* **OQ-4 (R11 clockFarAhead).** "B = N-based" can be below lastB, which contradicts "B never decreases". *Used:*
  `B = max(lastB, N)`.
* **OQ-5 (BOOT has no mono).** The event list gives `BOOT{sys, persisted}` but R1 needs a mono baseline. *Used:*
  `BOOT` also carries `mono`; if it is absent the first `TICK` only sets the baseline.
* **OQ-6 (R7 persisted fields).** R11 needs `lastB` across restarts but R7's minimal list has no B. *Used:* B (and a
  version `v`) are added to the record.
* **OQ-7 (R6 vs "PC clock has zero influence in a session", I1/I9).** Accepting an order stamp up to 1 day ahead
  while verified would put N and B up to a day above real time. *Used:* while trust is `verified` evidence is ignored.
* **OQ-8 (no record at all).** A fresh install has no history. *Used:* `N = max(buildDate, sys)`; error is bounded
  only by the PC clock until the first verification (R8 and the license iat floor help).
* **OQ-9 (evidence can ratchet).** Repeated evidence can raise N by one window each time (as today). Bounded per
  event, healed by `SYNC_OK`. Not changed in this phase.
* **OQ-10 (persistence after RESUME/LICENSE_SEEN/EVIDENCE).** R7 does not list them; followed literally. A crash can
  lose at most `PERSIST_EVERY` of in-memory progress (customer-favourable). I2 across a restart is measured against
  the stored record.
* **OQ-11 (S26 "no wrong flag").** A 20-day gap exceeds the cap, so R11 raises `dateUncertain` (and R2 `gapCapped`).
  Treated as correct flags; `clockBehind`/`clockFarAhead` must be absent.
* **OQ-12 (S18 flags).** Verification age is counted in N-time, so a user who rolls the clock back every boot only
  ages the verification by running time. The flags appear after 30/90 days of *running* time. Enforcement is a
  later (shell) decision.
* **OQ-13 (R8 repetition).** Emitted on every `TICK` while the condition holds; the shell must debounce.
* **OQ-14 (legacy lastSys).** Legacy records have no `lastSys` equivalent except `S` (or `T`). Used as above.
* **OQ-15 (forged `net`).** The engine trusts `SYNC_OK` (the shell verified 2-of-3 sources over TLS). A forged `net`
  could move N back as far as `maxIatSeen - 1 h`. This is a shell/transport concern, noted for Phase B.
* **OQ-16 (mono going backward).** Treated as 0 elapsed with `FLAG monoBackward`.
