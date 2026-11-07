# Gap-day false "New" label Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop the dashboard/popup from labelling an extension "New" (autocomplete) or "entered top 30" (rank) when it was ranked within the last 14 days but the pair has no snapshot row at all on the adjacent scan date.

**Architecture:** The four UI loaders in `usePopupState.ts` derive `immediatePrev` from the *adjacent project-wide date* only. If the pair has no row on that date, `immediatePrev` is `undefined`, and `findEffectivePrevious` returns `undefined` without looking back (its first line is `if (!immediatePrev || ...) return immediatePrev`). Fix at the loader layer: derive `immediatePrev` from the pair's own history (last snapshot on an earlier date), which is exactly what the service-worker detector already does (`prevDay` in `queue-processor.ts`). `findEffectivePrevious` and `classifyDrop` stay untouched.

**Tech Stack:** TypeScript, Vitest + fake-indexeddb, Dexie.

**Spec:** none written. The bug report and investigation are in this conversation. Reference: commit `3e8ac80` ("suppress spurious New labels after a gap-day scan"), which fixed the *null-row* variant of the same bug and left this *missing-row* variant open. Reference: `src/shared/utils/rank-history.ts`, `src/background/queue-processor.ts:880-960`.

## Global Constraints

- No `any`, no `@ts-ignore`; explicit param and return types; no default exports.
- `src/shared/` stays pure functions (no browser APIs). Dates are `YYYY-MM-DD` strings.
- Lookback window stays `RANK_NULL_LOOKBACK_DAYS` (14). Beyond it a re-appearance is a legitimate "New" (documented contract of `rank-history.ts`).
- The day-based debounce must keep agreeing between the service worker and the UI loaders (CLAUDE.md, "Service Worker" section).
- `npm`/`npx` run only inside Docker (`docker compose`, user's global CLAUDE.md). No compose file exists in the repo root; the executor must locate the user's service before the first test run (Task 1, Step 0).
- PATCH bump of `manifest.json` (0.44.0 -> 0.44.1) and a `CHANGELOG.md` entry. `CWS_Tracker_TODO.md` no longer exists, so there is no TODO update.
- Tests use fixtures and fake-indexeddb only; no network.

## Review Focus

1. **Genuine first appearance** (pair never seen, or last seen more than 14 days ago) must still show "New". Pinned in Task 2 tests D and E.
2. **Missing row, then a different position** (#1 -> missing -> #3) must report the real delta (-2), not "New" and not nothing. Test B.
3. **Missing row, then null** (#1 -> missing -> null): AC shows "Out" (disappeared) with `previousPosition` 1. This is newly emitted, so the behaviour is stated explicitly. Test C.
4. **Rank drop confirmation parity with the SW**: #5, null, missing, null must be a *confirmed* drop (`unstable: false`), as the SW decides. Test G.
5. **Mid-crawl**: a pair with no row for today must still emit nothing (no false "Out"). Existing behaviour; keep the existing `curr &&` guard (Task 2, Step 3).

---

## File Structure

- Modify `src/shared/utils/rank-history.ts`: add `findPriorDaySnapshot` (pure helper).
- Modify `src/popup/composables/usePopupState.ts`: use the helper at four call sites (listed in Task 2).
- Modify `tests/unit/utils/rank-history.test.ts`: helper unit tests.
- Modify `tests/unit/popup/popup-state.test.ts`: loader tests (add a `makeAutocompleteSnapshot` factory next to `makeRankSnapshot`).
- Modify `manifest.json`, `CHANGELOG.md`.

---

### Task 1: `findPriorDaySnapshot` helper

**Files:**
- Modify: `src/shared/utils/rank-history.ts` (add after `findEffectivePrevious`)
- Test: `tests/unit/utils/rank-history.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function findPriorDaySnapshot<T extends { date: string }>(
    pairHistory: readonly T[],          // one pair, ascending by date, one entry per day (buildPairHistory output)
    currentDate: string,
    lookbackDays: number = RANK_NULL_LOOKBACK_DAYS
  ): T | undefined
  ```
  Returns the last entry whose `date < currentDate` and `dayDiff(currentDate, date) <= lookbackDays`, otherwise `undefined`. Null-position entries are returned as-is. They are what the caller feeds to `findEffectivePrevious`/`classifyDrop` as `immediatePrev`.

- [ ] **Step 0: Locate the Docker test command.** Look for the user's compose file (`docker-compose.yml` is absent from the repo root; check `~/projects`, `~/`, and ask the user if not found). Record the exact command for `npm test` and `npm run typecheck`. Expected: a working `docker compose run --rm <service> npx vitest run tests/unit/utils/rank-history.test.ts` that passes before any change.

- [ ] **Step 1: Write failing tests** in `rank-history.test.ts` (reuse the file's `snap(date, position)` factory), `describe('findPriorDaySnapshot')`:
  - `returns undefined for empty history`.
  - `returns the last entry strictly before currentDate`: history `[Nov2, Nov4]`, current `2026-11-06` -> the Nov 4 entry (a gap of one missing date).
  - `ignores entries on or after currentDate`: history `[Nov4, Nov6, Nov7]`, current `2026-11-06` -> Nov 4.
  - `returns a null-position entry unchanged`: history `[Nov3 #5, Nov4 null]`, current `2026-11-06` -> the Nov 4 null entry.
  - `returns undefined when the latest earlier entry is older than the window`: history `[2026-10-10]`, current `2026-11-06` (27 days) -> `undefined`.
  - `includes an entry exactly lookbackDays old`: current `2026-11-06`, entry `2026-10-23` (14 days) -> that entry.

- [ ] **Step 2: Run and confirm failure** (`findPriorDaySnapshot` is not exported): run the file's tests via Docker. Expected: FAIL.

- [ ] **Step 3: Implement** the helper. Scan from the end of `pairHistory`, skip `date >= currentDate`, return the first remaining entry if `dayDiff(currentDate, entry.date) <= lookbackDays`, else `undefined`. Add a doc comment explaining it mirrors the SW's `prevDay` (pair's last snapshot on any earlier date) and why the loaders need it (the adjacent project-wide date may lack the pair).

- [ ] **Step 4: Run tests.** Expected: the new tests and all existing `rank-history` tests PASS (`findEffectivePrevious` is unchanged; its `returns undefined when immediatePrev is undefined` test still holds).

- [ ] **Step 5: Commit** `git add src/shared/utils/rank-history.ts tests/unit/utils/rank-history.test.ts && git commit -m "feat: add findPriorDaySnapshot lookback helper"`

---

### Task 2: Use the helper in the four loader call sites

**Files:**
- Modify: `src/popup/composables/usePopupState.ts`:
  - `loadRecentRankChanges`: `immediatePrev` at ~L247 (`previous.find(...)`), `pairHistory` already built from `date < currentDate`
  - `loadRecentAutocompleteChanges`: `immediatePrev` at ~L399 (`previousMap.get(pair)`)
  - `loadAllChanges` rank loop: `immediatePrev` at ~L535 (`previousRank.find(...)`), uses `rankPairHistory`
  - `loadAllChanges` AC loop: `immediatePrev` at ~L601 (`previousACMap.get(pair)`), uses `acPairHistory`
- Test: `tests/unit/popup/popup-state.test.ts`

**Interfaces:**
- Consumes: `findPriorDaySnapshot` from Task 1. `findEffectivePrevious(history, immediatePrev, currentDate)` and `classifyDrop(...)` keep their current signatures and call shapes.
- Produces: nothing new. Behaviour only.

- [ ] **Step 1: Add a `makeAutocompleteSnapshot` factory** to `popup-state.test.ts` beside `makeRankSnapshot` (fields: `keywordId`, `extensionId`, `date`, `slot`, `position`, `suggestedName`, `scannedAt`). Follow the existing harness (`beforeEach` swapping the module's `db`, `makeExtension`/`makeKeyword`/`makeProject`). Every test project must list all used keyword ids in `keywordIds`.

- [ ] **Step 2: Write failing loader tests.** New `describe('missing-row gap (pair absent on the adjacent date)')`. Common shape: extension `ext-aaa`, keywords 1 and 2 in the project; the *other keyword* (2) has a row on the gap date so that date exists project-wide while keyword 1 has **no row** that day. Dates: Nov 4, Nov 5 (gap), Nov 6.
  - **A (AC repro of the reported bug):** kw1 AC `#1` Nov 4, kw2 AC `#2` Nov 5, kw1 AC `#1` Nov 6 (+ kw2 `#2` Nov 6). `loadRecentAutocompleteChanges()` returns no entry for keyword 1 (no `AC_APPEARED_SENTINEL`).
  - **B (AC delta):** same but kw1 Nov 6 `#3` -> exactly one change for kw1: `previousPosition` 1, `currentPosition` 3, `change` -2.
  - **C (AC disappeared):** kw1 Nov 6 `null` -> one change for kw1: `change === AC_DISAPPEARED_SENTINEL`, `previousPosition` 1. Behaviour pinned deliberately: before this fix no event was emitted here.
  - **D (first-ever stays New):** kw1 has no rows before Nov 6; kw1 Nov 6 `#1` -> `change === AC_APPEARED_SENTINEL`.
  - **E (beyond window stays New):** kw1 `#1` on `2026-10-10`, then as A -> `AC_APPEARED_SENTINEL`.
  - **F (rank sibling of A/B):** same data in `rank_snapshots`. `#1`, missing, `#1` -> `loadRecentRankChanges()` has no kw1 entry. `#1`, missing, `#4` -> one entry, `change` -3, `previousPosition` 1.
  - **G (SW parity on debounce):** rank kw1 Nov 3 `#5`, Nov 4 `null`, Nov 5 missing, Nov 6 `null` -> one entry, `change` -31, `unstable === false` (confirmed). Before the fix this returned `unstable: true`.
  - **H (`loadAllChanges`):** scenario A for both tables. Flatten all returned groups' changes; assert none has `change === AC_APPEARED_SENTINEL` for keyword 1. Add the rank variant (`#1`, missing, `#4` -> a `-3` change for kw1). Check the real `ChangesDateGroup` shape in `usePopupState.ts` before writing assertions.

- [ ] **Step 3: Run the new tests; confirm A, B, C, F, G, H fail** and D, E pass. Run via Docker, scoped to `tests/unit/popup/popup-state.test.ts`. Record which failed. If A does not fail, stop: the diagnosis is wrong, so go back to Phase 1 of `superpowers:systematic-debugging`.

- [ ] **Step 4: Implement.** At each of the four call sites replace the adjacent-date lookup with `findPriorDaySnapshot(pairHistoryForPair, currentDate)`, where `pairHistoryForPair` is the existing per-pair history (`pairHistory.get(pair) ?? []` etc.). Leave the following untouched: the `allPairs` construction, the `curr &&` guard on the disappeared branch, `previousDate` (still used to build the pair set), and `scannedAt: snap.scannedAt`. Note `previousScannedAt` already falls back via `(effectivePrev ?? immediatePrev)?.scannedAt`, so the "(within ~Nd)" window widens correctly with no extra change. Remove `previous` / `previousMap` / `previousRank` / `previousAC` / `previousACMap` variables that become unused (typecheck will flag them).

- [ ] **Step 5: Run the full file, then the whole suite and typecheck via Docker.** Expected: all A-H pass; existing `gap-day handling (null-prev lookback)` tests still pass; `npm test` and `npm run typecheck` show zero failures/errors.

- [ ] **Step 6: Commit** `git add src/popup/composables/usePopupState.ts tests/unit/popup/popup-state.test.ts && git commit -m "fix: look back past a missing pair row before labelling New"`

---

### Task 3: Version bump, changelog, smoke check

**Files:**
- Modify: `manifest.json` (`0.44.0` -> `0.44.1`), `CHANGELOG.md`

- [ ] **Step 1:** Bump `manifest.json` to `0.44.1`. Add a `## [0.44.1] - 2026-11-08` entry under `### Fixed`: "An extension that ranked #1 on Nov 4, had no scan row on Nov 5 (partial or failed scan, removed job) and ranked #1 on Nov 6 was labelled 'New'. The UI loaders now find the pair's last snapshot on any earlier day (matching the service-worker detector) before applying the 14-day lookback. Events are recomputed on load, so existing false 'New' labels disappear with no data change. A gap day followed by a drop now shows 'Out' (autocomplete) or a confirmed drop (rank), as the service worker already decided."
- [ ] **Step 2:** Run `/smoke-test` (or `npm run build:only` via Docker) and confirm the dashboard Overview no longer lists the Nov 6 "Sort Pins" AC "New" row. Expected: row gone, other events unchanged.
- [ ] **Step 3: Commit** `git add manifest.json CHANGELOG.md && git commit -m "chore: bump to 0.44.1"`

---

## Decisions and known divergences

- **Loader-level fix chosen over changing `findEffectivePrevious`.** Making the util look back on `undefined` closes the "New" bug, but `classifyDrop` would still receive an `undefined` immediate-previous at the call sites, so the rank debounce would say `provisional` where the SW says `confirmed` (test G). The loader fix gets SW parity and leaves the util's tested contract alone.
- **Helper is bounded to 14 days; the SW's `prevDay` is not.** A pair last seen 20 days ago at a non-null position: the loader reports "New", the SW compares against the old row. This matches the documented `rank-history.ts` contract; widening the SW is out of scope.

## Follow-ups (not in this PR)

1. **Sustained null re-emits "Out" daily** for up to 14 days, in both the AC loaders and the SW rank detector, because the lookback keeps finding the same old non-null snapshot. Needs its own design (an "already reported" marker, or lookback that stops at the first reported drop).
2. **Row cap vs lookback:** `loadRecentAutocompleteChanges` / `loadRecentRankChanges` read only the latest 2000 snapshot rows. At `scansPerDay` up to 10 with several keywords and extensions, 2000 rows can cover fewer than 14 days, so the lookback would silently fall short. Consider querying by date range or per-pair.
3. **Root cause of the missing Nov 5 row** (failed `autocomplete_scan`, purge, or a job removed on the 0.44.0 queue page) is unconfirmed. Check the Logs page for the Nov 5 autocomplete scan of "Sort Pins" or a backup export. The fix does not depend on the answer, but a systematic scan failure would be its own bug.

## Self-review

- Spec coverage: reported bug (A), rank sibling (F), disappeared side (C), debounce parity (G), loadAllChanges paths (H), unchanged genuine "New" (D, E). All 4 call sites are in Task 2 Step 4.
- Types: `findPriorDaySnapshot` signature is identical in Task 1 (Produces) and Task 2 (Consumes).
- Proportion: the plan describes signatures and assertions; the only bodies left to the implementer are the helper loop and four one-line swaps.
