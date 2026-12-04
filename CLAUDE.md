# CLAUDE.md - CWS Tracker

Chrome extension (MV3) for ASO and competitive intelligence on Chrome Web Store. Tracks keyword rankings, monitors competitor listings, detects translation manipulation, and offers AI-powered optimization.

## Key Documents

Read before starting any feature:
- `CWS_Tracker_PRD_v2.md` / `CWS_Tracker_TODO.md` - Full product requirements and the 517-task implementation plan. **Removed from the tree in June 2026** (commit `dd50231`); recover the last versions with `git show dd50231^:CWS_Tracker_PRD_v2.md` / `git show dd50231^:CWS_Tracker_TODO.md`. The TODO predates autocomplete UI, reviews, export/backup and the translation audit, all of which have since shipped.
- `docs/superpowers/specs/` and `docs/superpowers/plans/` - Per-feature design specs and plans written since the PRD was removed
- `docs/SPIKE_RESULTS.md` - Phase 0 CWS response format findings
- `docs/QUALITY_SCORE_THRESHOLDS.md` - Calibrated quality score thresholds

## Tech Stack

- **Framework:** Vue 3 (Composition API, `<script setup>`) + TypeScript (strict, ES2022)
- **Bundler:** Vite 5 + @crxjs/vite-plugin (MV3 HMR)
- **Styling:** Tailwind CSS v4 (uses `@tailwindcss/vite` plugin, NOT the PostCSS-based v3 setup)
- **Charts:** ApexCharts via `vue3-apexcharts`
- **Database:** Dexie.js v4 for IndexedDB (schema v5; DB version bumps only on schema change, independent of `manifest.json`)
- **Storage:** `chrome.storage.local` for user settings (proxy URL, API keys, scan config)
- **Testing:** Vitest + fake-indexeddb + jsdom. `@vue/test-utils` for component tests.
- **Payments:** none yet — LemonSqueezy/Pro-tier scaffolding was removed in 0.33.0; monetization remains a PRD roadmap item
- **AI:** OpenAI API (user-provided key) for keyword audit and optimization
- **State management:** Vue composables (`ref`/`reactive`/`computed`). No Pinia.
- **Routing:** Vue Router with hash history (`createWebHashHistory`) - required for chrome-extension:// URLs

## Project Structure

```
src/
  background/             # Service worker - CWS scraping, queue, alarms. NO DOM/Vue imports.
    index.ts              # SW entry point - registers chrome.* listeners synchronously
    scheduler.ts          # chrome.alarms scheduling with jitter
    queue-builder.ts      # Creates queue jobs from projects/keywords
    queue-processor.ts    # Main queue loop - one job at a time
    event-detector.ts     # Detects listing/ranking change events
    messaging.ts          # chrome.runtime.onMessage handler
    pagination-diagnostic.ts  # Debug tool for CWS pagination
    parsers/
      types.ts            # ListingParser / SearchParser / AutocompleteParser / ReviewsParser interfaces
      parser-factory.ts   # Selects correct parser version
      listing-v1.ts       # Parses CWS extension detail pages
      search-v1.ts        # Parses CWS search results
      autocomplete-v1.ts  # Parses CWS search autocomplete suggestions (QcU9bc RPC)
      reviews-v1.ts       # Parses CWS review lists (upserted by stable review UUID)
      extract.ts          # Shared extraction utilities
  dashboard/              # Full-page Vue app - main UI
    index.html            # Dashboard SPA entry
    main.ts               # Vue app init
    App.vue               # Root component with layout
    router.ts             # Hash routes: /, /project/:id, /project/:id/extension/:extId, /queue, /logs, /settings, /rank-changes
    composables/          # State management (replaces Pinia)
      useProjects.ts      # Project CRUD
      useExtensions.ts    # Extension management
      useKeywords.ts      # Keyword management
      useRankings.ts      # Ranking data queries
      useAutocomplete.ts  # Autocomplete position tracking and keyword suggestions
      useExtensionSnapshots.ts  # Snapshot data
      useReviews.ts       # Review queries and review-signal aggregation
      useTranslationAudit.ts  # Translation audit report building, loaders, JSON export
      useScanLogs.ts      # Scan log queries
      useQueueJobs.ts     # Queue details page: reads queue from Dexie, mutates via SW messages
      useProxyStatus.ts   # Reactive proxy-configured state (gates scan UI)
      useDataTransfer.ts  # Export/import all data (backup/restore)
      useServiceWorker.ts # SW message communication
      useSettings.ts      # Settings via chrome.storage.local
    components/
      charts/             # ApexCharts wrappers (RankChart, RankHeatmap, KeywordScatterPlot, etc.)
      comparison/         # ListingCompare, DiffView, PermissionsDiff
      project/            # Tab components (OverviewTab, RankingsTab, KeywordsTab, ReviewsTab, TranslationsTab, EventsTab, etc.)
      translation/        # AuditReport (score + per-trick breakdown), LocaleComparisonTable
      tables/             # Data tables (ExtensionsOverviewTable, KeywordPositionTable, etc.)
      ai/                 # AuditTool.vue - OpenAI integration
    pages/                # HomePage, ProjectPage, SettingsPage, LogsPage, QueuePage, RankChangesPage, CompetitorExtensionPage
  popup/                  # Lightweight Vue mini-app - quick status view
    composables/
      usePopupState.ts
  shared/                 # ONLY code importable by multiple contexts
    db/
      database.ts         # CWSDatabase class (extends Dexie) - schema, migrations, all queries
    types/
      index.ts            # Core types: Project, Extension, Keyword, ListingSnapshot, RankSnapshot, AutocompleteSnapshot, Review, EventRecord, QueueJob
      messages.ts         # Chrome.runtime message types (SW <-> UI)
      settings.ts         # Settings interface for chrome.storage.local
    utils/                # Pure functions only
      permissions.ts      # Chrome permission parsing
      quality-score.ts    # Quality score calculation
      text-analysis.ts    # Sentiment, keyword extraction
      diff.ts             # Diff calculation for change detection
      comparison.ts       # Compare extension listings
      dates.ts            # Date manipulation (YYYY-MM-DD)
      keyword-analysis.ts # Keyword position analysis
      keyword-audit.ts    # AI-powered keyword audit (with caching)
      openai.ts           # OpenAI API wrapper
      event-colors.ts     # Color mapping for event types
      snapshot-dedup.ts   # Dedup logic for snapshots
      settings.ts         # Settings retrieval helpers (incl. isProxyConfigured)
      queue-order.ts      # Run-order comparator shared by dequeueNext and the queue page; reorderJobs
      queue-job-label.ts  # Human-readable job type/target labels for the dashboard
      rank-history.ts     # Drop debounce (classifyDrop) + findEffectivePrevious across gap days
      scan-phase.ts       # Scan lifecycle phase labels (queued/running/waiting/completing)
      scan-slots.ts       # Slot math for scansPerDay (currentSlot, nextSlotOccurrence, slotKey)
      daily-rollup.ts     # Collapse intraday samples to one per day (rollupByDate, positionStats)
      event-window.ts     # Render an EventRecord's lastSeenOld..firstSeenNew interval
      review-analysis.ts  # Review sentiment / signal extraction
      review-hash.ts      # Stable hash for review change detection
      review-removal.ts   # Detects stored reviews that vanished from CWS (window-aware, conservative)
      website.ts          # Sanitize untrusted CWS developer-website values for display/href
      translation-checks.ts  # Translation manipulation detectors (8 tricks), scoring, analyzeLocaleSet
      locales.ts          # CWS audit locale list + display names (Settings and Translations tab)
      chart-colors.ts     # Shared chart color palette
      data-export.ts      # Serialize/deserialize DB for backup/restore
tests/                    # See tests/CLAUDE.md for patterns
  mocks/chrome.ts         # Chrome API mock (storage, alarms, runtime, action, tabs, permissions)
  fixtures/               # Saved CWS responses (HTML detail/search + autocomplete JSON) for parser tests
  unit/                   # Mirrors src/ structure
  integration/            # End-to-end scan cycle tests
```

> **Proxy moved:** the Cloudflare Worker proxy is now its **own repository** at
> `~/Projects/cws-tracker-proxy` (public mirror: `github.com/shapito27/cws-tracker-proxy`).
> It is a standalone package that shares no code with the extension — see that repo's `CLAUDE.md`.

## Architecture Rules

Three isolated contexts - never cross boundaries:
- **Service Worker** (`src/background/`): All CWS fetching, queue processing, chrome.alarms scheduling. No DOM, no Vue, no `window`.
- **Dashboard** (`src/dashboard/`): Vue app, reads IndexedDB via Dexie, receives messages from SW via `chrome.runtime.onMessage`.
- **Popup** (`src/popup/`): Lightweight status view. Shares composable pattern with dashboard but separate Vue app.
- **Shared** (`src/shared/`): Types, DB wrapper, pure utilities only. No browser-specific APIs except IndexedDB.

Communication: `chrome.runtime.sendMessage` between contexts. Message types defined in `src/shared/types/messages.ts`. `sendMessage` fails silently if no listener (e.g., dashboard closed) - always wrap in try/catch.

**Import alias:** `@/` resolves to `src/`. Use `@/shared/...` for cross-context imports, `@/background/...` within SW only, etc.

**Build output:** `npm run build` builds to `dist/` AND copies to Windows desktop (`${CWS_DIST_DIR:?}/`). Use `npm run build:only` to build without copying. Chunk splitting: ApexCharts is in a separate `apexcharts` chunk.

**`dist/` is gitignored** (untracked since 0.43.1) — build output is local only; run `npm run build` to produce it.

## Critical Rules

**Queue system:**
- One job at a time. Never parallel CWS requests.
- Queue lives in IndexedDB (`queue` table), NOT memory. Service workers die anytime.
- Alarm AFTER processing completes, never before.
- On SW startup: reset `status='running'` jobs to `'pending'` via `db.resetRunningJobs()`.
- User reordering (queue page) rewrites `priority` only (dense renumber within the moved job's group: cycle jobs from 0, `translation_audit` jobs kept behind them — the in-flight guard relies on audits sorting after cycle jobs); never `scheduledAt`, which retry backoff and `purgeExpiredCycleJobs` depend on. Mutations go through `REORDER_QUEUE_JOB` / `REMOVE_QUEUE_JOB` to the SW, never direct Dexie writes from the UI. Removing the last job finalizes the cycle but must NOT clear `scanCycleSlotKey` (that is the `cancelScan` hazard).
- **Removed reviews are marked, never deleted.** `findRemovedReviews` (`review-removal.ts`) flags a stored review only when the scan could have seen it: a fetch is the complete list only when shorter than `reviewFetchLimit` AND CWS returned no continuation token (`moreAvailable`); a full fetch is a window, so both timestamps must be newer than its oldest. An empty fetch, a windowed fetch with an unreadable (0) timestamp, and a mass disappearance flag nothing. The row stays with `removedAt` set and a `review_removed` event is emitted; a reappearing review clears the mark. Stats/keywords/AI-audit inputs exclude removed rows.
- Job types: `listing_scan`, `keyword_scan`, `translation_audit`, `autocomplete_scan`, `review_scan`.
- Keyword scan = 1 request per keyword (not per keyword-per-extension). One search returns positions for ALL extensions.
- Delay includes randomized jitter. Never flat delays. Base delay and jitter configured in Settings.

**IndexedDB (via Dexie.js):**
- All DB access through `CWSDatabase` class in `src/shared/db/database.ts`. Never use raw `indexedDB.open()`.
- Singleton instance exported as `db` from `@/shared/db/database`.
- Dexie handles migrations via `db.version(N).stores({...})` - define schema per version, Dexie diffs automatically.
- Currently at schema version 5: v1 = core tables, v2 = audit_cache, v3 = scan_logs, v4 = autocomplete_snapshots + autocomplete_keyword_suggestions, v5 = reviews.
- `reviews` is the one table keyed by a **stable CWS UUID** (`&reviewId` unique index), not by a date compound key. Reviews are upserted entities with change detection (`review-hash.ts`), not append-only snapshots.
- Never `await` external work (fetch, API calls) inside a `db.transaction()` - it auto-closes.
- Dates in indexes: `string` (YYYY-MM-DD). `Date` objects only for non-indexed metadata (e.g., `scannedAt`, `startedAt`).
- DB version increments only on schema changes (separate from manifest version).
- Upsert pattern: snapshot save methods delete existing records for same compound key before inserting.

**Events are intervals, not instants:**
- An `EventRecord` bounds *when* a change happened with `lastSeenOldAt` / `firstSeenNewAt` — the change occurred somewhere between them. `detectedAt` is when the scan noticed, which is NOT when it happened; never present it as the change time.
- Both fields are optional and absent on legacy records — always handle the missing case. Render with `event-window.ts` (`describeEventWindow` / `describeEventWindowCompact`) rather than formatting the dates ad hoc.

**Translation audit (PRD 5.3.6):**
- **Manual only.** `translation_audit` jobs are built by `buildTranslationAuditJobs(extensionIds, locales)` and enqueued by `triggerTranslationAudit` on a `TRIGGER_TRANSLATION_AUDIT` message - never by the daily cycle. They are *appended* (no clearing of pending jobs) and never claim a scan slot (`scanCycleSlotKey` stays null). They are invisible to the cycle machinery: the daily "previous cycle still running" guard and the manual-refresh queue clearing both skip `translation_audit` jobs, so a multi-hour audit neither costs the day its scan nor gets silently cancelled by "Refresh Now".
- A locale the extension does not ship (not in the listing's `availableLocales`) is served the default listing. Its snapshot is stored with `isLocalized: false`, excluded from the analysis, and shown as "default listing" - never flag it as untranslated English.
- One request per extension x locale: the regular detail page with `hl=<locale>`. The page structure is locale-independent, so `listing-v1` parses it; there is no separate translation parser. The proxy must forward `hl`.
- `TranslationSnapshot` rows are upserted per extension + date + locale (`db.saveTranslationSnapshot`). All jobs of one audit share a `cycleDate`, so an audit crossing midnight still reports as one date.
- `manipulationFlags` are **recomputed for every locale of the extension+date after each job lands** (`recomputeTranslationFlags`), because most tricks are relative to the English baseline and to the other locales. Baseline = the `en` locale snapshot if captured, else the latest listing snapshot. Competitor names = the other extensions tracked in the same project(s), minus names equal to / contained in the audited extension's own name.
- Detectors live in `shared/utils/translation-checks.ts` and are deliberately conservative heuristics (documented per function). Do not "fix" them by lowering thresholds to a raw Levenshtein cutoff: an honest translation shares ~30% of its characters with the English source, so that flags everything.
- The name check flags **brand loss**, never wording. Which title words are the brand is *inferred* by `identifyBrandTokens`: coined-looking words (digit / inner capital) plus words most of the other audited locales kept verbatim (or that sit inside a non-Latin-script title); untranslated copies of the English title are not evidence. This is why `detectDifferentName` receives the other locales' titles and why flags must be recomputed across all locales when one lands. Don't fall back to "every non-stop-word is the brand" - that flagged honest translations of descriptive titles ("Pinterest Pin Stats - Sort Pins").
- Every flag should carry a human-readable `details` (why it fired) and, for text-block detectors, a **verbatim** `excerpt` - the comparison table highlights the excerpt inside the full description by exact substring match, so don't normalize or reflow the excerpt text.

**Untrusted CWS input:**
- Values scraped from CWS are third-party input. Anything that reaches an `href` (developer website, and by the same argument privacy-policy / support URLs) must be sanitized first: `shared/utils/website.ts` links a value only when it parses as an `http(s)` URL with a dotted hostname and no embedded credentials, so `javascript:`/`data:` and `https://trusted.com@evil.com` shapes are dropped rather than linked. Store the raw CWS value; sanitize at render time.

**Parsers:**
- Must implement `ListingParser`, `SearchParser`, `AutocompleteParser`, or `ReviewsParser` interface (see `src/background/parsers/types.ts`).
- Versioned. CWS breaks a parser -> create new version, don't modify old.
- `ParserFactory` in `parser-factory.ts` selects the correct version based on settings.
- Tested against saved HTML fixtures in `tests/fixtures/`, never mock parser internals.
- Fail loudly with `ParserError` if required fields missing.

**Service Worker:**
- No `setTimeout`/`setInterval` - use `chrome.alarms` (survives SW termination). Chrome's floor is **`delayInMinutes: 0.5`** (30s) - below that it refuses and warns; it may also fire later than asked, so treat the value as a floor, not a promise. `MIN_ALARM_DELAY_MINUTES` was `1`, twice the real limit, which silently overrode `queueDelayMs`: the Settings slider offers 30s but every request went out 61s apart. A floor stricter than Chrome's own is a bug, not caution. The one exception is `paginationDelay`, a `setTimeout` inside a single job execution, and the `AbortController` timer behind `FETCH_TIMEOUT_MS`. `paginationDelay` waits the *configured* `queueDelayMs` ± `queueJitterMs` — pages 2 and 3 of a search are CWS requests like any other, and a hardcoded 2s gap ignored the pace the user set — so it can no longer lean on "the fetch keeps the worker alive": it sleeps in sub-30s chunks with a `chrome.*` call between them, the only thing that resets Chrome's idle timer. It is also capped (`MAX_PAGINATION_DELAY_MS`), because that sleep happens *inside* a job that stays `running`. Each keep-alive tick of that sleep also refreshes the job's `heartbeatAt` — see the abandoned-job rule below.
- **Abandoned jobs are detected by silence, not age.** A job carries `heartbeatAt` (unindexed; stamped by `dequeueNext`, refreshed on every keep-alive tick of a pagination wait); `requeueStaleRunningJobs` measures from it, falling back to `startedAt` for pre-heartbeat jobs. This is what lets `STALE_RUNNING_JOB_MS` be **3 minutes** instead of 15: the window no longer has to exceed the longest legitimate *job* (a three-page keyword scan pacing itself), only the longest legitimate *silence* (one fetch, bounded by `FETCH_TIMEOUT_MS`). Keep it that way — the window is pure loss on every worker death (the job idles through it, then restarts from page 1), and MV3 kills workers freely. If you add a job type that issues several CWS requests without a paced wait between them, make it beat too.
- **A late-firing `dailyScan` alarm must not run its slot.** `chrome.alarms` delivers an overdue alarm on wake, so a 04:00 slot's alarm can arrive at 09:41. `handleDailyScanAlarm` applies `CATCH_UP_MIN_LEAD_MS` (`lateSlotRefusal`) and declines when the next slot is under 30 minutes out: the late cycle would still be draining when the real slot fires, the in-flight guard would eat that slot, and its snapshots carry the *previous* slot-day's `cycleDate` — a full day of scanning filed under yesterday with today's column empty. Reuse only the lead-time rule, never `isDailyScanDue` wholesale: its "occurred today" check would permanently drop any slot whose jitter carries its alarm past midnight. The refusal falls through to the `finally` that re-arms, or one late delivery ends the alarm chain.
- Never rely on in-memory state. Read from IndexedDB every time.
- `position: null` in rank snapshots = "not in top 30", NOT "unranked". Display as "30+". A *first* drop off top-30 is "Unstable" (unconfirmed); only a 2nd consecutive null escalates to a real "Out"/`rank_change`. Debounce + gap-day logic lives in `shared/utils/rank-history.ts` (`classifyDrop`, `findEffectivePrevious`) and is shared by the SW event detector and UI loaders.
- The drop debounce is **day-based, not scan-based** — "2nd consecutive null" means a second consecutive *date*, not a second consecutive scan. With `scansPerDay > 1` the samples must be rolled up to one per day first (`daily-rollup.ts`: `rollupByDate` / `pickLatestPerDate`) or an extension flapping within a single day confirms an "Out" it should not. A gap day with no prior snapshot stays `'provisional'` — the safe choice. A confirmed drop is reported **once per unbroken null streak**: the 3rd+ consecutive null day is `'ongoing'` (`classifyDrop`'s fourth argument, the day-level sample before the immediate previous) and produces no event/entry, since the 14-day lookback would otherwise re-report it daily; within one day a null whose nearest lower slot is already null never re-emits either (keyed on slot order, not `scannedAt`, so re-running slot 0 after slot 1 still replaces its own event), and any ranked reading resets the streak.
- Scans are **slot-based**, not once-a-day. `scansPerDay` (1/2/4) divides the day into evenly spaced slots anchored at `dailyScanTime`; `scan-slots.ts` computes them (`currentSlot`, `nextSlotOccurrence`, `slotKey`, `slotDateFor`). At `scansPerDay: 1` this is exactly the old one-a-day behaviour.
- The `dailyScan` alarm is **one-shot** — armed at the next slot occurrence and re-armed in a `finally` after each run (NOT a periodic alarm). `chrome.runtime.onStartup` runs a missed slot via `isDailyScanDue`; a `scanCycleStartedAt` marker stops the startup catch-up and a past-due alarm double-enqueuing.
- **`lastScanSlotKey` is the single authority on whether a slot has run.** Never infer "this install predates slots" from it being `null`, and never gate a slot on `lastDailyScanDate` — that key is set by *any* drain (including a manual "Refresh Now", which deliberately claims no slot), whereas `lastScanSlotKey` is written only when a *scheduled* cycle drains. Conflating them shipped 0.38.1: every slot after the first returned early, silently, every day. Legacy state is converted once up front by `migrateLegacyScanState`, which must run before any scheduling decision.
- **Every scheduling mechanism here is a self-re-arming chain, and MV3 breaks chains.** `processQueue` is a one-shot alarm re-armed by the handler that consumes it, so a worker terminated mid-fetch stalls the queue for good. The periodic `queueWatchdog` alarm (5 min) is the only thing that reconnects it: it re-queues jobs abandoned in `running`, re-arms `processQueue` when work is pending and nothing is in flight, runs a missed slot via `isDailyScanDue`, and re-arms a missing `dailyScan` alarm. Anything new that depends on an alarm chain must be recoverable from it.
- **An empty `dequeueNext()` is not an empty queue.** It returns only jobs whose `scheduledAt` has arrived, so every remaining job may just be in retry backoff. Reporting that as "cycle finished" stamps the slot, stops the alarm chain and abandons those jobs — whose leftovers then trip the in-flight guard on every later slot. `processNextJob` must keep `hasMore` true and ask to be woken when the earliest backoff expires.
- **A queued job is only valid for its own slot.** Jobs carry `cycleDate`/`slot` so a cycle crossing midnight reports as one day, which also means a stranded job drained days late writes today's measurements into a past date (and leaves today empty). `purgeExpiredCycleJobs` discards pending/running cycle jobs older than one slot interval + 1h grace, on startup and every watchdog tick; `translation_audit` is exempt.
- The "previous cycle still running" guard needs an escape hatch: `isQueueMakingProgress` decides whether the queue is actually moving (recent cycle start / recent completion / a job scheduled recently or in the future). Without it one dead cycle blocks every future slot forever.
- Catch-up (`isDailyScanDue`) gates on the slot's **own occurrence** (`currentSlotOccurrence`), not its slot-day: with `dailyScanTime: 10:00` and `scansPerDay: 4` the 04:00 slot fires today but belongs to yesterday's slot-day, and gating on the slot-day made it permanently uncatchable.
- Scheduled `review_scan` jobs run only on slot 0. Later slots get new reviews via the listing scan's free review count: when it rises, `queueReviewFollowUp` queues one review scan for that extension (deduplicated against a pending/running one).
- A missed slot is skipped when the next one is under 30 minutes away — otherwise the catch-up cycle is still draining when the real slot fires and the in-flight guard eats it, costing a scan rather than adding one.
- All chrome.* event listeners must be registered synchronously at top level of `index.ts`.

**MV3 constraints:**
- No `eval()`, `new Function()`, or inline scripts (CSP). Some libraries break silently - verify before adding.
- CRXJS Vite Plugin is in long-running beta. If it breaks on a Chrome update, `vite-plugin-web-extension` is the fallback.

**Settings:**
- Stored in `chrome.storage.local`, NOT IndexedDB. Type definition in `src/shared/types/settings.ts`.
- Dashboard reads via `useSettings` composable. SW reads via `@/shared/utils/settings.ts`.
- Key settings: `proxyUrl`, `proxyApiKey`, `queueDelayMs`, `queueJitterMs`, `dailyScanTime`, `dailyScanEnabled`, `scansPerDay`, `reviewFetchLimit`, `intradayView`, `parserVersion`.
- Some keys are **SW bookkeeping, not user preferences** — `lastDailyScanDate`, `lastScanSlotKey`, `scanCycleStartedAt`, `scanCycleSlotKey`. They live in the same store but are written by the scheduler; don't surface them in Settings UI or reset them casually (see the scan-slot rules above).
- **A non-empty `proxyUrl` is required to scan** — CWS blocks extension-origin requests (CORS). The SW guard, dashboard (`useProxyStatus`), and popup all gate scan triggers on `isProxyConfigured()` (`src/shared/utils/settings.ts`).

**Post-implementation (every feature/fix):**
- Always bump `manifest.json` version (MINOR for features, PATCH for fixes) and add a `CHANGELOG.md` entry. Never skip this step.

## Common Commands

```bash
npm run dev            # Vite dev server with CRXJS HMR
npm run build          # Production build to dist/ + copy to Windows desktop
npm run build:only     # Production build to dist/ only
npm run build:dev      # Unminified + sourcemaps to dist/ + copy (for debugging)
npm test               # All tests (Vitest)
npm run test:watch     # Watch mode
npm run test:coverage  # Coverage report
npm run typecheck      # Type check (vue-tsc --noEmit, NOT plain tsc)
npx tsc --noEmit       # Type check (alternative, does not check .vue files)
```

Load in Chrome: `npm run build` -> chrome://extensions -> Load unpacked -> select `dist/`

**Proxy (Cloudflare Worker) — now its own repo at `~/Projects/cws-tracker-proxy`** (push directly; no monorepo sync needed):
```bash
cd ~/Projects/cws-tracker-proxy && npm test            # Run proxy tests
cd ~/Projects/cws-tracker-proxy && npx wrangler dev    # Local dev server on port 8787
cd ~/Projects/cws-tracker-proxy && npx wrangler deploy # Deploy to Cloudflare — always use npx, not bare wrangler
```

## Feature Workflow

For every feature (task group in TODO.md):

1. **Read** the task group in TODO.md + corresponding PRD section. Check dependency chain.
2. **Implement** with tests alongside (types first, then logic, then tests).
3. **Verify**: `npm test` (all pass, no regressions) + `npm run typecheck` (zero errors).
4. **Version bump**: increment `manifest.json` version (MINOR for features, PATCH for fixes). Add `CHANGELOG.md` entry.
5. **Update TODO**: mark all completed checkboxes in `CWS_Tracker_TODO.md` as done (`- [x]`). Commit the TODO update.
6. **Review agent**: run the checklist below. ALL must be "yes" before moving on.

### Review Agent Checklist

**Correctness:**
- [ ] All new + existing tests pass?
- [ ] Feature matches PRD spec? All TODO checkboxes checked?

**Edge cases:**
- [ ] Empty/null inputs handled?
- [ ] SW killed mid-operation - recovers?
- [ ] CWS returns 404/429/malformed response?
- [ ] Empty states for no projects/no data?

**Quality:**
- [ ] No `any` types or `@ts-ignore`?
- [ ] Async ops in try/catch? Errors human-readable?
- [ ] No context boundary violations (SW importing Vue, dashboard importing background)?
- [ ] Works at scale (365 days x 10 extensions x 20 keywords)?

**Versioning:**
- [ ] `manifest.json` version bumped?
- [ ] `CHANGELOG.md` entry added?
- [ ] DB migration added if schema changed? Version incremented?
- [ ] Extension loads in Chrome and basic smoke test passes?

## Conventions

- Components: `PascalCase.vue`. TS modules: `kebab-case.ts`. Composables: `useXxx.ts`. Tests: `[source].test.ts`.
- Interfaces: `PascalCase` nouns. Constants: `UPPER_SNAKE_CASE`. IndexedDB stores: `snake_case` plural.
- Always `<script setup lang="ts">`. No default exports except Vue components.
- No `any`. No `@ts-ignore`. All params and returns explicitly typed.
- Tailwind only for styling - no custom CSS. Follow color scheme in PRD section 7.2.
- Parser tests use saved fixtures. No real CWS network calls in tests ever.
- See TODO.md for specific test cases per task including edge cases.
- String literal unions preferred over enums (e.g., `EventType`, `QueueJobStatus`).
- Auto-increment IDs are `number`, optional when creating (`id?: number`). Extension IDs are `string` (CWS 32-char).
