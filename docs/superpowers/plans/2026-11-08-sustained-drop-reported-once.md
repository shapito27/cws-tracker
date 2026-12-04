# Sustained drop reported once — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An extension that drops out of the top 30 (rank) or out of autocomplete is reported "Out" exactly once per unbroken run of null readings, not on every later day for up to 14 days and not once per scan slot.

**Architecture:** Add an `'ongoing'` state to `classifyDrop`: the drop was already confirmed on an earlier day, so the current null is not a new transition. Rank paths (service-worker detector and the two rank loaders) pass the position from *one more sample back* so `classifyDrop` can tell "2nd consecutive null" (confirm) from "3rd+" (ongoing). Autocomplete has no debounce today, so its loaders simply skip a null whose previous sample is already null. The service worker also stops re-emitting for the 2nd+ null sample *within the same day*.

**Tech Stack:** TypeScript, Vitest + fake-indexeddb, Dexie.

**Spec:** none written. Follow-up #1 of `docs/superpowers/plans/2026-11-08-gap-day-false-new.md`. Reference code: `src/shared/utils/rank-history.ts` (`classifyDrop`, `findPriorDaySnapshot`), `src/background/queue-processor.ts` `detectRankChanges` (~L850-1010), `src/popup/composables/usePopupState.ts` (four loader sites).

## Why it repeats (root cause)

For a pair ranked #5 on D0 and null on every day after:

| Day | prevDay | lookback finds | verdict today | what should happen |
|---|---|---|---|---|
| D1 | #5 | - | provisional | no event (unchanged) |
| D2 | null | #5 | confirmed | **emit "Out" once** (unchanged) |
| D3..D14 | null | #5 (still in window) | confirmed | **should be nothing; currently re-emits every day** |
| D15+ | null | none | skipped (null == null) | nothing (unchanged) |

`classifyDrop(current, immediatePrev, effectivePrev)` cannot distinguish D2 from D3: both have `immediatePrev === null` and `effectivePrev === 5`. It needs to know whether `immediatePrev` was itself already a null day.

Second axis: events are keyed by slot, so on D2 with `scansPerDay: 4`, each of the four null samples emits its own "Out".

## Global Constraints

- The debounce stays **day-based** (CLAUDE.md): nothing here may let consecutive samples within one day confirm a drop. Existing test `intraday-rank-events.test.ts` "does not confirm an Out from consecutive nulls within one day" must keep passing.
- The SW detector and the UI loaders must agree on when a drop is confirmed and when it is ongoing.
- `classifyDrop` stays backward compatible: the new fourth parameter is optional; omitting it can never yield `'ongoing'`.
- No `any`, no `@ts-ignore`; string-literal unions, not enums; explicit param/return types. `src/shared/` stays pure.
- Do not change rank-history's `RANK_NULL_LOOKBACK_DAYS` (14) or `findEffectivePrevious`/`findPriorDaySnapshot` signatures.
- `npm`/`npx` only in Docker. No compose file exists for this project; use `docker run --rm -v "$PWD":/app -w /app node:22 <cmd>`.
- PATCH bump `manifest.json` 0.44.1 -> 0.44.2 and a `CHANGELOG.md` entry. No TODO file exists to update.
- Commit trailer: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Recover and drop again** (#5, null, null [Out], #3, null, null): the second streak must report its own Out. The fix must not make the first one suppress it forever. Test S3.
2. **Gap day inside the streak** (#5, null, *missing*, null [Out], null): confirmation happens on the first null after a skipped day; the next null is ongoing. Test S4.
3. **Re-running the confirming slot later in the day.** `detectRankChanges` first deletes the pair's events for that slot, then re-detects. In production a slot-0 re-run happens *after* slot 1 has run, so a guard keyed on `scannedAt` would see slot 1's null as "earlier", skip, and leave zero events. The guard is therefore keyed on **slot order**, not time. Test S2b.
4. **Recovery and re-drop within one day** (null / #4 / null, and null days then #4 / null on the next day) is a new drop, not an ongoing one. Tests S2c and S2d.
5. **First null after ranked** stays provisional and the 2nd null still confirms (regression, existing tests plus S1).
6. **Autocomplete after a missing row** (#1, missing, null [Out], null): reported once. Test AC-3.

## File Structure

- Modify `src/shared/utils/rank-history.ts`: `DropState` + `classifyDrop`.
- Modify `src/background/queue-processor.ts`: `detectRankChanges` (~L880-965).
- Modify `src/popup/composables/usePopupState.ts`: rank loaders (2 sites) and AC loaders (2 sites).
- Modify `tests/unit/utils/rank-history.test.ts`, `tests/unit/background/intraday-rank-events.test.ts` (SW scenarios; it already has the `snap(date, time, position, slot)` factory and `detectRankChanges` harness), `tests/unit/popup/popup-state.test.ts`.
- Modify `CLAUDE.md` (one sentence in the debounce rule), `manifest.json`, `CHANGELOG.md`.

---

### Task 1: `classifyDrop` learns `'ongoing'`

**Files:** Modify `src/shared/utils/rank-history.ts`; Test `tests/unit/utils/rank-history.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type DropState = 'none' | 'provisional' | 'confirmed' | 'ongoing';
  export function classifyDrop(
    currentPosition: number | null,
    immediatePrevPosition: number | null | undefined,
    effectivePrevPosition: number | null | undefined,
    olderPrevPosition?: number | null | undefined   // position of the sample before immediatePrev
  ): DropState
  ```
  `'ongoing'` iff `currentPosition === null`, an effective non-null previous exists, `immediatePrevPosition === null` **and** `olderPrevPosition === null`. Every other existing branch is unchanged.

- [ ] **Step 1: Write failing tests** in a new `describe('classifyDrop ongoing')`:
  - `(null, null, 9, null)` -> `'ongoing'`
  - `(null, null, 9, 5)` -> `'confirmed'` (older was ranked: this is the 2nd null)
  - `(null, null, 9, undefined)` -> `'confirmed'` (no older sample known: back-compat)
  - `(null, 9, 9, null)` -> `'provisional'` (immediate prev ranked; older ignored)
  - `(5, null, 9, null)` -> `'none'` (ranked now)
  - `(null, null, null, null)` -> `'none'` (no ranked history to have dropped from)
- [ ] **Step 2:** Run via Docker, confirm the `'ongoing'` case fails.
- [ ] **Step 3:** Implement; update the doc comment table in `classifyDrop`, including a line explaining a drop is reported once.
- [ ] **Step 4:** Run `rank-history.test.ts`: all pass. TypeScript will not yet flag callers (they only compare to `'provisional'`), so Tasks 2-3 must handle `'ongoing'` explicitly.
- [ ] **Step 5:** Commit `feat: classifyDrop reports an ongoing drop`.

---

### Task 2: Service-worker detector reports a drop once

**Files:** Modify `src/background/queue-processor.ts` (`detectRankChanges`); Test `tests/unit/background/intraday-rank-events.test.ts`

**Interfaces:**
- Consumes: `classifyDrop` 4-arg form (Task 1).

- [ ] **Step 1: Write failing tests** (reuse the file's harness; count events whose note contains `dropped out of top 30`):
  - **S1** days: D0 #5; null on D1, D2, D3, D4, each run through `detectRankChanges`. Expect exactly 1 "dropped out" event total, dated D2.
  - **S2a** slots: D0 #5; D1 null; D2 null slots 0 then 1 (`scansPerDay` 2), each run through `detectRankChanges`. Expect 1 event on D2, and its `slot` is 0. Re-running slot 1 afterwards: still exactly 1.
  - **S2b** re-run of the confirming slot *after* later slots (the production order): same data as S2a, then save a **fresh** slot-0 snapshot whose `scannedAt` is later than slot 1's (e.g. 22:00 vs slot 1's 14:00) and run `detectRankChanges` for it. Expect still exactly 1 "dropped out" event, with `slot` 0 (it was deleted and re-emitted, not lost). This models a real re-run; the existing re-run test uses idealised times.
  - **S2c** nearest lower slot: D0 #5; D1 null; D2 slots 0 null, 1 `#4`, 2 null, each run in order. Expect 2 "dropped out" events on D2: slots 0 and 2. (Slot 1 emits an "improved" event, which is not counted. Slot 2 is a new drop after a recovery, so an "any lower slot" guard would wrongly swallow it.)
  - **S2d** intraday recovery after null days: D0 #5; D1 null; D2 null [event 1]; D3 slot 0 `#4`, slot 1 null. Expect 2 "dropped out" events total (D2 slot 0 and D3 slot 1), not 1.
  - **S3** recovery: D0 #5, D1 null, D2 null [event 1], D3 #3, D4 null, D5 null [event 2]. Expect 2 "dropped out" events (dated D2 and D5).
  - **S4** gap day: D0 #5, D1 null, D2 no snapshot, D3 null, D4 null. Expect 1 "dropped out" event, dated D3.
- [ ] **Step 2:** Run; S1, S2 and S4 fail (extra events), S3 passes or fails only on count, record which.
- [ ] **Step 3: Implement** in `detectRankChanges`:
  1. When `prevDay?.position === null`, query `olderDay`: the pair's last `rank_snapshots` row strictly before `prevDay.date`, same compound-index `.between(...).last()` pattern already used for `prevDay`. Skip the query otherwise.
  2. Pass `olderDay?.position` as the fourth argument to `classifyDrop` **only when the sample-level `immediatePrev` is null** (otherwise pass `undefined`); treat both `'provisional'` and `'ongoing'` as "no event" (`continue`). Reason: when `immediatePrev` is a non-null same-day sample, the extension recovered earlier today and this null starts a new streak, so it must not be called ongoing just because the previous *days* were null. Without this condition, null days D1 and D2, then D3 `#4` followed by D3 null, would swallow a real second drop.
  3. Same-day guard, placed before the lookback work: if `snap.position === null` and the **nearest lower slot** of the same pair and date (the same-date row with the highest `(row.slot ?? 0)` that is still `< (snap.slot ?? 0)`; read all same-date rows, do not reuse the time-filtered `sameDayEarlier`) has a null position, `continue`. Nothing changed since that sample, and it already reported (or deliberately suppressed) the drop. Use the *nearest* lower slot, not *any* lower slot: with slots null / #4 / null, slot 2 is a genuine new drop after a recovery and must still evaluate. Key it on slot order, **not** on `scannedAt` or `sameDayEarlier`: a re-run of slot 0 gets a fresh, later `scannedAt` and would otherwise see slot 1 as "earlier" and swallow its own re-emission after its event was deleted. Slot 0 has no lower slot, so it always evaluates and re-emits.
- [ ] **Step 4:** Run the new tests plus all of `intraday-rank-events.test.ts` and `queue-processor.test.ts`. Expected: all pass, including the existing "does not confirm an Out from consecutive nulls within one day".
- [ ] **Step 5:** Commit `fix: service worker reports a rank drop once per null streak`.

---

### Task 3: UI loaders report a drop once

**Files:** Modify `src/popup/composables/usePopupState.ts`; Test `tests/unit/popup/popup-state.test.ts` (extend the `missing-row gap` describe's seed helpers; add a new describe `sustained drop is reported once`)

**Interfaces:**
- Consumes: `classifyDrop` 4-arg form; `findPriorDaySnapshot(history, immediatePrev.date)` for the older sample.

- [ ] **Step 1: Write failing tests** (keyword 1 under test; add keyword-2 rows on the dates that need to exist project-wide, as the existing tests do):
  - **R1** `loadAllChanges`, rank: D0 #5, then null on D1..D4. Expect kw1 rank changes: D1 one entry with `change === -31` and `unstable === true` (the provisional entry that drives the "Unstable" pill and the Re-scan button; it must stay), D2 one entry with `change === -31` and `unstable` falsy (the confirmed Out), D3 and D4 none.
  - **R2** `loadRecentRankChanges`, same data (latest date D4): kw1 has no change.
  - **R3** `loadRecentRankChanges`, D0 #5, D1 null, D2 null (latest): one kw1 change, `-31`, not unstable (the confirming day still shows).
  - **AC-1** `loadAllChanges`, AC: D0 #1, null on D1..D3. Expect exactly one kw1 autocomplete change with `AC_DISAPPEARED_SENTINEL`, dated D1.
  - **AC-2** `loadRecentAutocompleteChanges`, same data (latest D3): kw1 has no change.
  - **AC-3** AC: D0 #1, D1 missing (kw2 keeps the date), D2 null, D3 null. `loadAllChanges` has one disappeared (D2); `loadRecentAutocompleteChanges` at latest D3 has none.
  - **AC-4** AC recovery: D0 #1, D1 null, D2 #1, D3 null. `loadAllChanges` has two disappeared changes (D1, D3) and no "New".
- [ ] **Step 2:** Run; R1 (extra D3/D4 entries), R2, AC-1, AC-2, AC-3 fail; R3 and AC-4 pass.
- [ ] **Step 3: Implement.**
  - Rank sites (`loadRecentRankChanges`, `loadAllChanges` rank loop): compute `olderPrevPosition = immediatePrev ? findPriorDaySnapshot(history, immediatePrev.date)?.position : undefined`; pass as the 4th `classifyDrop` argument; when the state is `'ongoing'` leave `change` null (no entry), otherwise keep current `unstable = state === 'provisional'` logic. Call `classifyDrop` once per snap and reuse the result.
  - AC sites (`loadRecentAutocompleteChanges`, `loadAllChanges` AC loop): in the disappeared branch add the condition `immediatePrev?.position !== null`, i.e. a null whose previous sample is already null was reported on that day. Keep the existing `curr &&` mid-crawl guard.
- [ ] **Step 4:** Run `popup-state.test.ts`, then the full suite and typecheck via Docker. Expected: zero failures, typecheck clean.
- [ ] **Step 5:** Commit `fix: loaders report a drop once per null streak`.

---

### Task 4: Docs, version, changelog

- [ ] **Step 1:** In `CLAUDE.md`, in the "drop debounce is day-based" bullet, add one sentence: a confirmed drop is reported once per unbroken null streak; further null days are `'ongoing'` (`classifyDrop` fourth argument) and produce no event, and later same-day null samples never re-emit.
- [ ] **Step 2:** `manifest.json` -> `0.44.2`. `CHANGELOG.md` `## [0.44.2] - 2026-11-08`, `### Fixed`: an extension that dropped out of the top 30 (or autocomplete) was reported "Out" again every day for up to 14 days, and once per scan slot on the confirming day. It is now reported once, when first confirmed; a later recovery and new drop reports again. `### Notes`: the Overview and competitor page recompute rank changes on load, so the repeats vanish there with no data change; **"Out" events already stored by the service worker are not rewritten, so old duplicates remain on the project Events tab** (see decision 1).
- [ ] **Step 3:** Full test suite + typecheck + `npm run build:only` via Docker. Commit `chore: bump to 0.44.2`.

---

## Decisions to confirm

1. **Already-stored duplicate "Out" events.** The service worker persisted them in `events`. `OverviewTab.vue` and `CompetitorExtensionPage.vue` filter persisted `rank_change` rows out (`e.type !== 'rank_change'`) and show the loader-computed ones instead, so those two views are fixed retroactively. Only the project **Events tab** (`EventsTab.vue`) renders the stored rows, so old repeats stay visible there after the upgrade. Recommended: leave them (events are history; new ones stop appearing). Alternative: a one-time cleanup that deletes a `rank_change` "dropped out" event when the same keyword and extension has an earlier unbroken-null "dropped out" event. It is riskier and needs its own tests, so it would be a separate change.
2. **`classifyDrop` 4th parameter optional** (chosen) vs required. Optional keeps existing callers and tests valid, at the cost that a forgotten call site silently keeps the old behaviour; the three `classifyDrop` callers (`detectRankChanges`, `loadRecentRankChanges`, `loadAllChanges` rank loop) are all in Tasks 2-3. The autocomplete loaders do not call `classifyDrop`; they use their own one-line rule.
3. **AC deliberately gets no debounce.** Only the repeat is removed; the first null still reports "Out" immediately, as today.

## Known, accepted divergences

- **Intraday flap, SW vs loaders.** The service worker records every intraday transition (S2c, S2d: "improved to #4" then "Out" again). The loaders collapse each date to its latest sample, so the same day reads as one null day and shows no second "Out". This is the existing intraday difference between persisted events and the day-level UI, not new.
- **`useRankings.ts` table cell.** `unstable` at `useRankings.ts:~402` marks the *first* null after a ranked day in the Rankings table. It is a separate, cell-level computation and already shows only the first null, so it needs no change.

## Out of scope

- The 2000-row cap in `loadRecent*` versus the 14-day lookback at high `scansPerDay` (follow-up #2 of the previous plan).
- Widening the SW's unbounded `prevDay` vs the loader's 14-day bound.

## Self-review

- Coverage: both repeat axes (days: S1/R1/AC-1; slots: S2), recovery (S3, AC-4), gap day (S4, AC-3), regression of provisional/confirmed (Task 1 tests, existing suites).
- Consistency: `classifyDrop` signature in Task 1 matches Task 2 and Task 3 usage; `findPriorDaySnapshot` is used unchanged.
- Proportion: bodies are left to the implementer except the one-sentence rules for the guard and query.
