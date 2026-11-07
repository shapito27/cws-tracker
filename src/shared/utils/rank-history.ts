/**
 * Rank/autocomplete history lookback helpers.
 *
 * When the queue processor records a `position: null` snapshot for a tracked
 * extension that wasn't found in the response, a single gap day with a
 * partial scan can poison the next day's comparison: prev=null, curr=#1
 * naively reads as "extension just entered top 30" even though the same
 * extension was at #1 two days ago. These helpers look back through the
 * pair's history within a bounded window to find the most recent non-null
 * snapshot to use as the effective previous.
 *
 * Pure functions — safe to import from both the service worker and Vue
 * contexts.
 */

/**
 * When the immediately-prior snapshot has `position: null`, look back this
 * many days for a non-null snapshot to use as the effective previous.
 * Beyond this window, an absence is considered a real "gone from top 30"
 * gap and the subsequent re-appearance generates a legitimate "New" event.
 */
export const RANK_NULL_LOOKBACK_DAYS = 14;

/**
 * Day-difference between two YYYY-MM-DD strings (a - b). Positive when a > b.
 * Uses UTC midnights to sidestep DST edges.
 */
export function dayDiff(a: string, b: string): number {
  const aMs = new Date(a + 'T00:00:00Z').getTime();
  const bMs = new Date(b + 'T00:00:00Z').getTime();
  return Math.round((aMs - bMs) / 86_400_000);
}

/**
 * Confirmation state for a current `position: null` (off-list) rank reading.
 * CWS search rankings fluctuate for borderline extensions, so a single null
 * draw is unreliable. We require two consecutive null scans before treating a
 * drop as real.
 */
export type DropState = 'none' | 'provisional' | 'confirmed' | 'ongoing';

/**
 * Classify a current `null` (off-list) position against prior history.
 *
 * - `'none'`        : not a drop — either the current position is ranked, or
 *                     there is no recent non-null rank to have dropped from.
 * - `'provisional'` : first null right after a ranked snapshot (likely
 *                     volatility) — suppress the hard "dropped out" event/badge
 *                     and show an "unstable" hint instead.
 * - `'confirmed'`   : the immediately-prior snapshot was ALSO null while a
 *                     non-null position exists within the lookback window — a
 *                     real, sustained drop. Reported once, on this 2nd null.
 * - `'ongoing'`     : the 3rd or later consecutive null. The drop was already
 *                     confirmed (and reported) on an earlier day, so this is not
 *                     a new transition. Needs `olderPrevPosition`: without it the
 *                     lookback — which keeps finding the old ranked position for
 *                     up to `RANK_NULL_LOOKBACK_DAYS` — made every later null day
 *                     look like a fresh confirmation.
 *
 * Callers pass the immediate-previous position and the effective-previous
 * position (the most recent non-null within lookback, e.g. via
 * `findEffectivePrevious`). An `undefined` immediate-previous (a gap day with
 * no prior-date snapshot) is treated as `'provisional'` — the safe choice.
 *
 * `olderPrevPosition` is the position of the sample before the immediate
 * previous one (day-level, like the immediate previous). Omit it when unknown:
 * an omitted value can never produce `'ongoing'`, so existing callers keep the
 * old behaviour.
 */
export function classifyDrop(
  currentPosition: number | null,
  immediatePrevPosition: number | null | undefined,
  effectivePrevPosition: number | null | undefined,
  olderPrevPosition?: number | null | undefined
): DropState {
  if (currentPosition !== null) return 'none';
  if (effectivePrevPosition === null || effectivePrevPosition === undefined) return 'none';
  // Current is null and the extension was ranked recently:
  // a null immediately-prior means this is the 2nd+ consecutive null; it is the
  // 2nd (confirm, report once) unless the sample before that was null too, in
  // which case the drop was already reported (ongoing).
  // Anything else (a ranked prior, or a gap with no prior) is the first null.
  if (immediatePrevPosition === null) {
    return olderPrevPosition === null ? 'ongoing' : 'confirmed';
  }
  return 'provisional';
}

/**
 * If `immediatePrev` has a non-null position, returns it unchanged. If it
 * is `position: null`, scans `pairHistory` (ascending by date, all entries
 * for a single keyword/extension pair) for the most recent snapshot before
 * `currentDate` with a non-null position, within `lookbackDays` of
 * `currentDate`. Returns `immediatePrev` unchanged when no qualifying
 * snapshot exists.
 */
export function findEffectivePrevious<
  T extends { date: string; position: number | null; scannedAt?: Date }
>(
  pairHistory: readonly T[],
  immediatePrev: T | undefined,
  currentDate: string,
  lookbackDays: number = RANK_NULL_LOOKBACK_DAYS,
  currentScannedAt?: Date
): T | undefined {
  if (!immediatePrev || immediatePrev.position !== null) return immediatePrev;
  for (let i = pairHistory.length - 1; i >= 0; i--) {
    const candidate = pairHistory[i];
    if (candidate.position === null) continue;
    if (candidate.date > currentDate) continue;
    if (candidate.date === currentDate) {
      // Same-day candidates only exist when scanning more than once a day, and
      // only count when the caller says which sample we are comparing against —
      // otherwise "earlier today" is undefined. Callers that omit
      // `currentScannedAt` keep the original whole-day exclusion.
      if (!currentScannedAt || !candidate.scannedAt) continue;
      if (candidate.scannedAt.getTime() >= currentScannedAt.getTime()) continue;
      return candidate;
    }
    if (dayDiff(currentDate, candidate.date) > lookbackDays) break;
    return candidate;
  }
  return immediatePrev;
}

/**
 * The pair's most recent snapshot on any date before `currentDate`, within
 * `lookbackDays`. This is the UI-side equivalent of the service worker's
 * `prevDay` (queue-processor `detectRankEvents`): it keys on the *pair's own*
 * history, not on the adjacent project-wide scan date.
 *
 * Why the loaders need it: the previous project-wide date can exist (other
 * keywords were scanned that day) while this pair has no row on it at all — a
 * failed or removed job, a partial scan. Looking the pair up on that date alone
 * yields `undefined`, which `findEffectivePrevious` cannot look back from, so
 * an extension ranked #1 two days earlier was reported as brand new.
 *
 * `pairHistory` is one pair's snapshots, ascending by date, one per day
 * (`buildPairHistory` output); entries on or after `currentDate` are ignored.
 * A `position: null` entry is returned as-is — callers feed the result to
 * `findEffectivePrevious` / `classifyDrop` as the immediate previous.
 * Returns `undefined` when nothing falls inside the window, so a genuine first
 * appearance (or a return after a long absence) still reads as "New".
 */
export function findPriorDaySnapshot<T extends { date: string }>(
  pairHistory: readonly T[],
  currentDate: string,
  lookbackDays: number = RANK_NULL_LOOKBACK_DAYS
): T | undefined {
  for (let i = pairHistory.length - 1; i >= 0; i--) {
    const candidate = pairHistory[i];
    if (candidate.date >= currentDate) continue;
    return dayDiff(currentDate, candidate.date) <= lookbackDays ? candidate : undefined;
  }
  return undefined;
}
