# Changelog

All notable changes to CWS Tracker will be documented in this file.

## [0.45.3] - 2026-12-04

### Fixed
- **A sustained drop was reported "Out" again every day.** Once an extension dropped out of the top 30 (or out of autocomplete) and stayed out, the 14-day lookback kept finding its old ranked position, so every later null day looked like a fresh confirmed drop for up to 14 days. With several scans per day it was also re-reported once per scan slot on the confirming day. A drop is now reported once, when first confirmed (the 2nd consecutive null day for rank, the first null for autocomplete). Recovering and dropping again starts a new streak and reports again.

### Notes
- The Overview and competitor pages recompute rank changes on load, so the repeats disappear there with no data change. **"Out" events the service worker already stored are not rewritten**, so old duplicates remain on the project Events tab; new ones stop appearing.
- The first null after a ranked day still shows "Unstable"; the Rankings table cell flag is unchanged.
- Within one day the service worker still records each real transition (for example null, then #4, then null again), while the day-level views show the latest sample per day.

## [0.45.2] - 2026-12-04

### Fixed
- **False "New" label after a missing scan row.** An extension that was #1 on Nov 4, had no scan row on Nov 5 (partial or failed scan, or a job removed from the queue) and was #1 again on Nov 6 was labelled "New" (autocomplete) or "entered top 30" (rank). The dashboard and popup compared against the adjacent scan date only, so a pair absent from that date had nothing to look back from. They now take the pair's last snapshot on any earlier day, as the service-worker detector already did, and then apply the existing 14-day lookback.

### Notes
- Events are recomputed on load, so existing false "New" labels disappear with no data change or migration.
- A gap day followed by a drop now shows "Out" (autocomplete) or a confirmed drop (rank). Before, it showed nothing, or an "Unstable" hint where the service worker had already confirmed the drop.
- A genuine first appearance, or a return after more than 14 days, still reads as "New".

## [0.45.1] - 2026-12-04

### Fixed
- **Extensions Overview: a long extension name no longer pushes the date columns off-screen.** The name column was meant to truncate long names but grew to fit the whole name instead (a table cell widens to its content, so the truncation never kicked in), forcing horizontal scrolling to see the last days of the 7-day view. The name column is now capped at 240px and long names end in "…"; hover shows the full name.

## [0.45.0] - 2026-11-23

### Added
- **Removed reviews are detected.** When a review that we stored earlier disappears from the Chrome Web Store (the reviewer deleted it, or CWS moderated it), the next review scan now notices. A new **Review Removed** event shows who left it, the star rating and the start of the text, and the Reviews tab keeps the review in the list with a red "Removed <date>" badge and its full original text. Previously a deleted review was silently kept as if it were still live.

### Notes
- Removed reviews are left out of the average rating, rating distribution, keyword analysis and the AI audit's review signals, since they no longer count on CWS. They are never deleted from the database.
- Absence only counts as removal when the scan could have seen the review. A scan fetches the newest `reviewFetchLimit` reviews, so an older stored review outside that window is not flagged. The list counts as complete (any unseen stored review is removed) only when CWS returned fewer reviews than the limit and no continuation token, i.e. CWS itself says there are no more. Both of a review's timestamps must be inside the window, because it is not known whether CWS orders by posted or updated time.
- Safeguards against false alarms: an empty fetch flags nothing (an upstream failure also returns empty), a windowed fetch containing a review with an unreadable timestamp flags nothing, and a scan that would flag most of the in-window reviews at once is treated as a fetch anomaly and flags nothing.
- The event's time window runs from the last scan that saw the review to the scan that noticed it was gone. A review that reappears loses its removed mark. No schema change; the next review scan after updating also catches deletions that happened earlier, as long as they are inside the fetched window.
- CWS does not say why a review disappeared, so a reviewer deleting it and a moderation removal look identical.

## [0.44.0] - 2026-11-06

### Added
- **Queue details page (`#/queue`).** Lists every job in the queue: what is running now (with heartbeat age), the pending jobs in the exact order the processor will pick them (type, target, scheduled time or "retrying in Xm", attempts, last error, cycle/slot), and a collapsible list of jobs finished this cycle. Reachable from a "See details" link in the scan progress strip and from a new "Queue" entry in the sidebar. Refreshes on scan messages and every 5 seconds.
- **Reorder and remove pending jobs.** Per-job Move up, Top, Bottom and Remove. The running job is read-only.

### Notes
- Reordering rewrites `priority` only (pending jobs are renumbered 0..N-1); `scheduledAt` is never touched, so retry backoff and the stale-cycle purge behave as before. A job waiting to retry keeps its wait even when moved to the top.
- "Refresh Now" rebuilds the queue and discards manual ordering.
- Removing the last job of a cycle (with nothing running) finishes the cycle: the alarm is cleared, the slot is stamped and the scan-complete message is sent. Unlike Cancel, the slot key is kept, so the watchdog does not re-run the slot.
- `dequeueNext` and the page share one comparator (`shared/utils/queue-order.ts`: priority, then `scheduledAt`, then id). No schema change.

## [0.43.1] - 2026-10-20

### Changed
- Raised Scans Per Day from 4 to 10 in Settings, validation, and scheduling. Scan times support intervals rounded to the nearest minute, and stale queue cleanup follows the configured cadence.

## [0.43.0] - 2026-09-30

### Added
- **Date-range selector on the Overview tab and competitor pages.** Users & Reviews, Keyword Positions and Autocomplete Positions were hard-wired to the last 30 days, even though the history behind them goes back much further. A `7d / 30d / 90d / 365d / All` toggle above the charts now drives all three together, so they always show the same date window. The default stays at 30 days. The chart headings follow the selection ("Last 90 Days", "All Time").

### Notes
- Only the selected range is loaded, not the whole history with a zoomed-in viewport. Each chart plots one point per day (intraday samples are rolled up), so even "All" is a few hundred points per series. ApexCharts' own zoom and pan still work within the loaded range.
- Switching ranges quickly cannot leave a stale view: a slower, wider query that lands after a narrower one is discarded.
- The Data Retention setting still does not prune anything, so "All" means everything ever scanned.

## [0.42.0] - 2026-09-19

### Changed
- **Own extensions are scanned before any competitor.** Phase 1 of the cycle (see 0.41.0) put the tracked extensions in a random order, which meant your own extension could be scanned after three competitors. It is now pinned ahead of them. Order within each group - owns, then competitors - is still shuffled, so with several projects no one extension is permanently last among the owns and no competitor is permanently last overall.
- **A cycle's leftovers are now cleared an hour before the next scan slot, rather than an hour after it.** `purgeExpiredCycleJobs` judged a job stale purely by age: one slot interval plus an hour. At `scansPerDay: 4` that meant a cycle still holding jobs at 16:00 kept them until 17:00 - but the 16:00 slot had already been skipped by the "previous cycle still running" guard, so the stale jobs cost a scan before being discarded for being stale. The purge now also fires whenever the next slot is within an hour, so every slot starts from an empty queue. In practice a cycle gets its slot interval minus one hour to drain; whatever is left loses to the fresher scan about to replace it.

### Notes
- A job queued within that same one-hour lead is never discarded by the new rule - the shortest slot interval is 6 hours, so nothing that young can be a leftover from a superseded cycle. This is what keeps a "Refresh Now" started shortly before a scheduled scan from being wiped out by it.
- The old age cutoff stays as a backstop. The lead-time rule can only fire while the browser is running inside that one-hour window, so on its own it would miss a machine woken at noon with a three-day-old cycle still queued - exactly the history-corrupting case the purge exists to prevent.
- Combined with the stats-first order in 0.41.0, a cycle that cannot drain within its slot interval minus an hour will now consistently lose its keyword and autocomplete scans rather than a random mix of job types. At the default 60s request delay that needs a very large keyword set; if it happens, lower `scansPerDay` or the request delay.

## [0.41.0] - 2026-09-19

### Changed
- **A scan cycle now collects every extension's stats before it searches a single keyword.** The cycle runs in two phases: first each tracked extension's `listing_scan` (users, rating, review count, listing text) immediately followed by its `review_scan`, extension by extension; then all `keyword_scan` and `autocomplete_scan` jobs. Previously the whole cycle was shuffled into one flat sequence, so with 20 keywords a competitor's install count could land hours after the cycle started and behind a run of keyword searches. The headline numbers are now in hand early, and a cycle cut short by a worker death or a re-schedule loses rank positions rather than stats.
- Each extension's listing and review jobs are adjacent, so its numbers are one measurement rather than two taken hours apart, and an interrupted cycle leaves whole extensions finished instead of every extension half-finished.
- Randomization is kept where it still applies: the extension order within phase 1 and the keyword/autocomplete interleaving within phase 2 are both shuffled, so no extension or keyword is pinned to the same position in the cycle every day.
- Review scans are unchanged in *which* slots they run: the day's first slot, plus any manual full refresh regardless of slot. On later slots phase 1 is just the listing scans, back to back.

### Notes
- Trade-off, accepted deliberately: the shuffle introduced in an earlier version existed because a fixed lag between an extension's metadata sample and its rank sample makes the change log show metadata changes consistently preceding rank changes, which reads as a causal latency the data does not contain. With stats-first ordering that lag is back by design - read lead-lag between a listing change and a rank change as an artifact of scan order, not as a signal.
- No change to request volume, pacing, or the number of jobs a cycle enqueues - only the order in which they drain.

## [0.40.3] - 2026-09-08

### Fixed
- **A scan slot whose alarm arrived hours late stole the next slot and filed its data under the previous day.** `chrome.alarms` delivers an overdue alarm the moment the machine wakes, so with `dailyScanTime: 10:00` and `scansPerDay: 4` the 04:00 slot's alarm was delivered at 09:41 — 19 minutes before slot 0. It started a full cycle for the *stale* slot, that cycle was still draining when 10:00 arrived, and the in-flight guard skipped the real slot ("Scan slot 2026-09-08#0 skipped: the previous cycle is still running"). Because the 04:00 slot belongs to the previous slot-day, every snapshot it wrote was stamped `2026-09-07` — so a full day of scanning appeared under yesterday and today's column stayed empty. `isDailyScanDue` has always refused a catch-up this close to the next slot, but that rule guarded only the watchdog and startup paths; a late alarm reached `handleDailyScanAlarm` directly and walked past it. The same lead-time rule now applies there, and the refusal is logged with the slot it declined and why. Only the lead-time rule is reused — not the whole predicate, whose "occurred today" check would permanently drop any slot whose jitter carries its alarm past midnight.
- **Every service-worker termination cost the queue ~20 minutes, and the job restarted from page 1.** A job is `running` for its whole execution, including the pagination waits between search pages, so the watchdog could not tell a paced multi-page scan from one a dead worker abandoned — it inferred abandonment from age alone, which forced a 15-minute window just to avoid re-queueing a live job. MV3 kills workers freely, and each death then cost that window plus the watchdog's 5-minute period. Observed on 2026-09-08: one cycle drained 2 jobs in 80 minutes, and job #11558 ran twice 20 minutes apart, reaching page 2 the first time and page 3 the second. Jobs now record a `heartbeatAt` — stamped when the job is dequeued and refreshed on every keep-alive tick of a pagination wait — so silence is unambiguous and the window drops from 15 minutes to 3. A termination now costs ~8 minutes, and a legitimately slow paced scan is never disturbed no matter how long it runs. Jobs queued before heartbeats existed fall back to the old age rule.

### Notes
- `heartbeatAt` is a new unindexed field on queue rows; no schema version bump (Dexie only needs a version for index changes).
- The staleness window is now bounded by the longest legitimate silence — a single fetch, capped at `FETCH_TIMEOUT_MS` (90s) — rather than by the longest legitimate *job*. The keyword scan's page loop is the only place a job issues more than one CWS request, and it beats throughout every wait between pages.

## [0.40.2] - 2026-09-06

### Fixed
- **Search pagination ignored the Request Delay: pages 1, 2 and 3 of a keyword went out ~2 seconds apart.** A keyword scan fetches up to three search pages, and the gap between them was a hardcoded 2s ± 1s that predated the setting — so a configured 30s delay produced three CWS requests in about three seconds, then waited 30s before the next keyword. Every extra page is an ordinary CWS request, so pagination is now paced by the same `queueDelayMs` ± `queueJitterMs` as the queue itself, which is what the Settings copy ("Minimum 30 seconds between CWS requests") has always promised.
- The pagination wait is capped at 2 minutes. Unlike the gap between jobs — a `chrome.alarms` delay with nothing running — this one is slept *inside* a job that stays `running` for its whole duration, and the scheduler re-queues a job still `running` after 15 minutes as one a dead worker abandoned. At the slider's slowest setting (5m + jitter) a three-page scan would have crossed that line and run the same search twice. The default 60s and the 30s minimum pass through untouched.
- The wait no longer risks the service worker being reclaimed mid-scan. A pending `setTimeout` is not activity, and Chrome kills an idle MV3 worker after 30 seconds — the shortest delay this now waits. The wait is split into sub-30s chunks with a trivial `chrome.*` call between them, which is what resets Chrome's idle timer.

### Changed
- The Settings request-budget estimate counts pagination. It assumed one request per keyword search; those extra pages used to be nearly free and now each costs a full delay, so the estimate (and the "a single round takes longer than the gap between scans" warning that depends on it) counted up to two-thirds of a keyword scan's real cost as zero. It now counts the worst case — under-stating it means the warning stays silent for a schedule that really does skip slots — and reads "Up to N requests/day".

## [0.40.1] - 2026-09-06

### Fixed
- **The Request Delay setting was silently doubled: 30s produced one request every 61 seconds.** Chrome's alarm floor is `delayInMinutes: 0.5` — "Chrome limits alarms to at most once every 30 seconds… setting `delayInMinutes` or `periodInMinutes` to less than `0.5` will not be honored and will cause a warning." The scheduler's `MIN_ALARM_DELAY_MINUTES` was `1`, twice that, so every configured delay below a minute was clamped up to one. `queueDelayMs` accepts 30s and the Settings slider offers it, so the setting was accepted, displayed, and then overridden. The floor now matches Chrome's actual limit, and the dashboard's "next request in Ns" countdown (`MIN_ALARM_DELAY_MS`) and the Settings request-budget estimate were both carrying the same wrong minute and now agree with it. At 30s a manual "Refresh Now" also starts in 30 seconds instead of 60.

## [0.40.0] - 2026-09-06

### Fixed
- **The scan queue could stall permanently, and every later slot was then silently skipped.** Three separate faults, each of which stopped scanning on its own; together they explain missing user/review columns on later days and a "Scanning…" state that never ends.
  - **Jobs waiting out a retry backoff were mistaken for an empty queue.** `dequeueNext` only returns jobs whose `scheduledAt` has arrived, so once every remaining job was in backoff (a CWS 429 is enough — and more frequent at `scansPerDay: 4`) the processor reported "no more work". The scheduler then stamped the slot as complete, broadcast SCAN_COMPLETE and stopped re-arming — abandoning those jobs as `pending` forever. Those orphans then tripped the "previous cycle still running" guard on **every** subsequent slot, every subsequent day. `processNextJob` now distinguishes "queue empty" from "nothing due yet" and asks to be woken when the earliest backoff expires.
  - **Nothing recovered a broken processing chain.** `processQueue` is a one-shot alarm re-armed by the handler that consumes it, so an MV3 worker termination mid-fetch broke the chain for good: the job stayed `running`, no alarm was armed, and only a browser restart ever noticed. A new periodic **watchdog alarm** (`queueWatchdog`, every 5 minutes) re-queues jobs abandoned by a terminated worker, re-arms the processing alarm when work is pending and nothing is in flight, and re-arms a missing `dailyScan` alarm.
  - **A stalled cycle blocked all later slots indefinitely.** The in-flight guard had no upper bound, so leftovers from a dead cycle deferred the current slot, and the next, forever. It now checks whether the queue is actually moving (a recent cycle start, a recently completed job, or a job scheduled recently/in the future) and, when it is not, discards the dead cycle's jobs and takes the slot. A slow-but-healthy cycle still defers as before.
- **A missed scan slot was only caught up on browser startup.** The catch-up ran from `chrome.runtime.onStartup` / extension update alone, so on a machine that stays awake a slot whose alarm never arrived (worker killed between fires, machine asleep past the fire time, alarm lost on a reload) was simply never made up. The watchdog now runs the same catch-up check every 5 minutes: a 10:00 slot missed and noticed at 12:00 runs at 12:00, and the next slot still fires on schedule.
- **After-midnight slots could never be caught up.** `isDailyScanDue` gated on the slot's *slot-day*, but with `dailyScanTime: 10:00` and `scansPerDay: 4` the 04:00 slot fires today while belonging to yesterday's slot-day — so it was rejected as "yesterday's" and skipped every single day. The check now uses the slot's own occurrence (`currentSlotOccurrence`). At `scansPerDay: 1` behaviour is unchanged: a slot missed before midnight still stays missed.
- **A stranded cycle drained days later and wrote today's data into a past date.** Every job carries the `cycleDate` and `slot` its snapshots are recorded under, so a cycle crossing midnight still reports as one day — but with no expiry, a cycle stranded by a broken alarm chain ran whenever the queue was next kicked and recorded *today's* measurements against its original date. What you saw was a rank-change event stamped "Sep 6, 1:12 PM (within ~2.6d)", the Sep 4 column growing a second intraday sample (`#5-6`), and nothing at all in the Sep 5 / Sep 6 columns. Queued cycle jobs are now discarded once a later slot has superseded them (one slot interval plus an hour's grace), on startup and on every watchdog tick: their slot is already being re-scanned at the right time, so the only thing running them could still do is misattribute data. A cycle that is merely crossing midnight, or working through a retry backoff, is untouched; `translation_audit` jobs are exempt entirely.
- **A queued translation audit suppressed the startup catch-up.** `handleBrowserStartup` treated any pending job as an unfinished cycle, and an audit of 150 locale pages sits in the queue for hours — so for as long as it ran, every missed slot was skipped. Audit jobs are excluded from that check (the daily cycle already ignored them); the audit still resumes.

### Notes
- **CWS/proxy requests now time out after 90 seconds.** `fetchPage` was a bare `fetch` with no ceiling, so a stalled proxy or a dropped connection could hang for minutes — and an in-flight fetch keeps the MV3 worker alive, leaving the job `running` with nobody to end it. That breaks the assumption the new recovery rests on (a job `running` past 15 minutes is one a dead worker abandoned): against a *live* slow fetch, re-queuing it means the same job executing twice at once. A timeout makes "running for a quarter of an hour" mean what the scheduler assumes it means. Timeouts are retriable, like any other transport error.
- **The stale-cycle window is derived from the configured pace**, not fixed at 30 minutes: `max(30 min, 3 x (queueDelayMs + queueJitterMs))`. Those settings have a validated minimum but no maximum — only the Settings UI caps them, and a restored backup does not go through the UI — so a fixed window would have made every cycle at a slower configured pace look dead and discard its jobs.
- The watchdog never attempts catch-up while a cycle is draining. `lastScanSlotKey` is stamped only when a cycle *finishes*, so the slot running right now reads as "not run" for its whole duration — without that guard every watchdog tick of a healthy 45-minute scan would have logged "Scan slot … skipped … Lower scansPerDay or queueDelayMs", nine false alarms per scan telling you to undo a setting that works.

### Added
- **Later slots now pick up new reviews the same day.** Scheduled review scans still run only on the day's first slot — refetching the whole review list four times a day multiplies request volume for nothing — but the listing scan that runs on *every* slot already reports the review count for free. When a later slot sees that count rise, a `review_scan` is queued for just that extension, so a review left at 11:00 is captured within the hour instead of waiting for the next day's first slot. No extra request when the number has not moved, and never more than one follow-up queued per extension at a time.

## [0.39.2] - 2026-09-03

### Fixed
- **Translation audit: honest translations were flagged as a "Different extension name".** The name check treated every non-stop-word of the English title as a brand word, so "Pinterest Pin Stats - Sort Pins" translated faithfully into Spanish ("Estadísticas de pines de Pinterest - Ordenar pines") lost "stats", "sort" and "pins" and was flagged. The check now flags only **brand loss** or a competitor's name, never wording. Which words are the brand is inferred from evidence (`identifyBrandTokens`): words that look coined (digit or inner capital: "uBlock", "1Password") or that most of the *other* audited locales kept verbatim (or that appear inside a non-Latin-script title). Untranslated copies of the English title carry no evidence. "AdBlock Plus - 広告ブロッカー" still passes, "広告ブロッカー" is still flagged, and the finding now names the missing brand word.
- **Translation audit: "Keyword stuffing inside description" did not say what it caught.** The keyword detectors now report why they fired ("6 comma-separated short phrases (2 words each on average) in one line", "5 short lines (under 50 chars, no bullets) after a 4-newline gap", "4 near-identical sentences (the same sentence repeated with a keyword swapped)") and return the offending text verbatim instead of a trimmed fragment. The expanded locale row lists the findings under **What was flagged** and highlights the flagged text inside the full description; the breakdown findings show the same explanation above the excerpt.

### Changed
- **Translations tab shows extensions with the same icon + name + link template as the Extensions tab** (extension picker, summary cards, report header): a competitor's name opens its dashboard detail page with a small "open in Chrome Web Store" icon, the project's own extension links to its store listing and carries the "Own" badge. Extracted as the reusable `ExtensionNameLink.vue`.

## [0.39.1] - 2026-09-03

### Fixed
- **Logs chart dropped older days.** The 7-day request chart was aggregated from the same 500-row list query as the log table, so a couple of busy days (a translation audit is 100+ requests plus their summary rows) filled the cap and every older day silently charted as zero even though its logs were still stored. The chart now aggregates a separate, uncapped query over the whole window (`getScanLogsSince` on the `timestamp` index); the table keeps its 500-row cap.
- **Duplicate date headers / off-by-one days near midnight.** Log timestamps are UTC ISO strings, but the page renders local times and the chart's day buckets are local dates. Grouping used the UTC date prefix, so in any non-UTC zone a request between local midnight and UTC midnight landed under the wrong day: the same local day rendered as two "Sep 3, 2026" headers and the chart shifted counts across midnight. Both the table grouping and the chart now bucket by the local calendar date (`localDateOf`), and the header is rendered from the bucket key. Tests now run these paths in Tokyo and Los Angeles as well as UTC.

## [0.39.0] - 2026-09-02

### Added
- **Translation manipulation detection (translation audit).** A new **Translations** tab on the project page fetches each selected extension's Chrome Web Store listing in each selected locale (`?hl=<locale>` through the proxy) and checks the localized title, short description and full description for the tricks used to game store search through translations:
  1. **Different extension name** - Latin-script locales by edit distance / brand-word retention, non-Latin locales by whether the English brand words survive ("AdBlock Plus - 広告ブロッカー" passes, "広告ブロッカー" is flagged), plus competitor names in the title. *High.*
  2. **Different short description** - empty, replaced by a keyword list, left in English but different from the English listing, or padded far beyond the English length. *Medium.*
  3. **Competitor names in text** - whole-phrase matches and one-edit fuzzy matches (8+ chars, first letter must agree) against the other extensions tracked in the project. *High.*
  4. **Considerably longer description** - more than 2x the median length of the *other* locales. *High.*
  5. **Keyword list at end of description** - 3+ newlines followed by 5+ short non-bullet lines, or a trailing comma-separated keyword line. *High.*
  6. **Keyword stuffing inside description** - runs of comma-separated short phrases, or the same sentence repeated with one keyword swapped. *Medium.*
  7. **Unrelated description** - cognate-aware overlap of the Latin-script terms (brand names, tech terms) shared with the English listing. *High.*
  8. **Untranslated English** - share of Latin letters (non-Latin locales) or English vs. target-language function words (Latin locales) above 70%. *Medium.*
  - Each locale gets a weighted **0-100 manipulation score**; the extension's overall score is its worst locale plus 5 per further flagged locale. The tab shows a summary card per extension, a breakdown by trick with severity badges and expandable per-locale findings (with the flagged excerpt), a locale-vs-locale comparison table (title, short description, description length, detected language, flags; click a row for the full text), a date picker for past audits, and **Export JSON** for evidence.
  - **Manual only, never scheduled.** Pick extensions and locales (defaults from Settings → Translation audit), see the request count and time estimate, and run. Jobs are appended to the queue without cancelling a scan in progress and never claim a scan slot. One CWS request per extension x locale at the normal queue delay: 15 locales x 10 extensions is ~150 requests, about 2.5 hours at the default 60s delay.
  - Flags are recomputed for every locale of an extension each time another locale lands, so the report fills in while the audit runs. The English baseline is the `en` locale when it is in the selection, otherwise the latest regular listing snapshot.
  - **Locales the extension does not ship are not audited.** CWS serves the default listing for an unsupported locale, so its text is the developer's default copy, not a translation; auditing it would flag every unlocalized locale as "untranslated English" and inflate an honest single-language developer's score. The listing's own locale list decides (`isLocalized` on the snapshot); such rows show as "default listing / not audited" in the table and are counted separately in the summary and the JSON export.
  - A running audit does not block the scheduled scan: the daily cycle's "previous cycle still running" guard ignores pending `translation_audit` jobs (cycle jobs sort ahead of them and the audit resumes afterwards), and a manual "Refresh Now" no longer discards a pending audit.

### Notes
- These are **text heuristics, not semantic judgements** - every detector is deliberately conservative, and the tab says so. A fluent, same-length translation that describes a different product cannot be told apart from an honest one without reading it (the PRD's optional AI-assisted comparison is not part of this release).
- Uses the existing `translation_snapshots` table (present since schema v1) and the existing `translation_audit` job type and `translationLocales` setting; **no schema bump**. Snapshots are upserted per extension + date + locale. Included in export/backup and in extension deletion / retention pruning as before.
- **Proxy:** the detail endpoint is called with an `hl` query parameter (`GET /detail?id=&hl=`), which the companion proxy already documents. Detail pages have the same structure in every locale, so the `listing-v1` parser reads them unchanged (verified against the saved `es` and `ja` fixtures).
- New: `shared/utils/translation-checks.ts` (detectors, scoring), `shared/utils/locales.ts` (locale list shared by Settings and the tab), `dashboard/composables/useTranslationAudit.ts`, `components/translation/{AuditReport,LocaleComparisonTable}.vue`, `components/project/TranslationsTab.vue`; `TRIGGER_TRANSLATION_AUDIT` message; `buildTranslationAuditJobs` / `triggerTranslationAudit`.

## [0.38.4] - 2026-09-02

### Fixed
- **Home page "Next:" scan time ignored `scansPerDay`.** The project cards computed the next scan from `dailyScanTime` alone, so with 2-4 scans a day they showed "Tomorrow ~10:00 AM" all day even though the scheduler had further slots armed for later today. They also treated "already scanned today" (`lastDailyScanDate`) as a reason to roll over to tomorrow - the same date/slot conflation fixed in the scheduler in 0.38.1 - so a manual "Refresh Now" pushed the label a day ahead as well. The home page and the project Overview "Next Scan" stat now share one helper (`describeNextScan`) built on the same slot arithmetic the scheduler uses to arm its alarm.
- The Settings schedule preview and the scheduler itself were already slot-aware and are unchanged.

## [0.38.3] - 2026-09-02

### Changed
- **Scan Logs: Simple/Advanced toggle removed.** The button's label named the *current* mode while its styling suggested an action, so it was never clear whether Advanced was on. Expanding a request now always shows the request method + URL, the query-parameter table, and the full response body - there is no Simple mode to switch out of, and the "Switch to Advanced" hint is gone.

## [0.38.2] - 2026-09-01

### Fixed
- **Developer website/domain is no longer discarded.** The listing parser already read the developer website from the CWS listing, but `ListingSnapshot` had no field for it and `mapListingDataToSnapshot` dropped it, so every scan parsed the value and threw it away. It is now stored and shown on the extension listing card (own extensions and competitors) as a linked domain, e.g. `wizardstool.com`.
  - The value comes from the listing's **developer website** field, which CWS stores verbatim — some listings hold a full URL (`https://www.joinhoney.com/`), others a bare domain (`wizardstool.com`). Snapshots keep the raw value; the card displays the hostname with any `www.` stripped. Note this field is present on some listings where CWS itself does not render a website next to the title, so the domain may appear here for extensions whose Chrome Web Store page shows only a publisher name.
  - The website is untrusted third-party input that ends up in an `href`, so it is rendered only when it parses as an `http(s)` URL with a dotted hostname and no embedded credentials; `javascript:`/`data:` values and shapes like `https://trusted.com@evil.com` are dropped rather than linked (new `shared/utils/website.ts`).
  - Existing snapshots are unaffected and keep rendering without a domain — the field is optional, so no DB migration or schema bump was needed. The domain appears for each extension after its next scan.

### Changed
- `listing-v1` parser docblock corrected: `card[7]` (developer website) and `card[8]` were documented as always `null`, which was only true of the uBlock Origin fixture used to write it. Also documents that `card[8]` flags "has a website" and is **not** the verified-publisher badge — sampled listings carry `card[8] === 1` with no badge, so `developerVerified` remains `false` until a real source for it is found.

## [0.38.1] - 2026-08-31

### Fixed
- **`scansPerDay` never fired more than once a day.** Reported from the field: set to 4 with Daily Auto-Scan on, still one scan a day. A guard meant to stop the 0.38.0 upgrade itself triggering a redundant rescan was suppressing every slot after the first. It inferred "this install predates slots" from `lastScanSlotKey === null` — but that key is written *only* when a **scheduled** cycle drains, so it stayed null indefinitely, while `lastDailyScanDate` is set to today by *any* drain. On upgrade day the pre-upgrade scan had already stamped the date, so every remaining slot returned early, silently. Worse, because a manual "Refresh Now" deliberately claims no slot, hitting Refresh before the day's first scheduled scan re-entered the trap **every day, indefinitely**. Legacy state is now converted once, up front (`migrateLegacyScanState`, run before any scheduling decision), and the inferred guard is gone — `lastScanSlotKey` is the single authority for whether a slot has run.
- **A catch-up scan could cost a scan rather than add one.** Starting Chrome shortly before a slot was due ran the *previous* missed slot, whose cycle was still draining when the real slot fired — so the in-flight guard skipped it. A missed slot is now left alone when the next one is under 30 minutes away.

### Added
- **The scan schedule is now visible.** Settings lists the computed slot times with the next one highlighted ("Scans at **03:00**, 09:00, 15:00, 21:00 — each within 20 minutes of that time. Next: today 15:00."), and says plainly when Daily Auto-Scan is off and the setting is therefore inert.
- **"Scans Today" stat** on the project overview, showing `2 of 4` — how many of the day's scheduled scans actually produced data. A slot that fired but failed is not counted, since the honest measure is samples recorded.
- **Scan-log entries for slot lifecycle.** A slot cycle now logs when it starts, alongside the existing entry for a slot skipped because the previous cycle was still running. The Logs page shows which slots ran, which were skipped, and why.

### Notes
- **This was invisible by construction, which is why it reached a user.** Charts show one point per day *by design*, `lastDailyScanDate` carries no time, and nothing displayed the schedule — so a schedule that had collapsed to one scan looked identical to a working one. The three additions above exist to close that gap, not as decoration.
- **The test gap that let it ship:** every scheduler test either started from clean state or set `lastScanSlotKey` explicitly, so the "upgraded install, mid-day" state was never exercised. That exact scenario is now a regression test, along with the manual-refresh variant that made the bug permanent.
- Existing installs are repaired automatically on the next browser start or extension update — no action needed, and no data is affected.
- No database schema change.

## [0.38.0] - 2026-08-31

### Fixed
- **The change log was manufacturing a causal signal.** Every scan cycle enqueued all listing (metadata) jobs before any keyword (rank) job, and the processor runs roughly one job a minute — so metadata was sampled a near-constant interval before rank, in the same direction, every day, for every tracked extension. Rendering each change at a single timestamp turned that scheduling artifact into what looked like a tight, consistent latency between a listing edit and a ranking response. Nobody publishes how fast CWS reacts to a listing change, which makes a plausible-looking number here especially easy to believe. Two changes address it: changes are now recorded and displayed as intervals, and job order within a cycle is randomized.
- **A same-day re-scan no longer destroys the earlier scan's data.** `saveListingSnapshot`, `saveRankSnapshots` and both autocomplete upserts deleted every row for the date before inserting. That was correct when a day held one scan; it silently discarded the first sample of any day that held two. They now replace only the matching scan slot.
- **The AI audit was shown an arbitrary sample.** `formatRankHistory` and `formatAutocompleteHistory` collapsed snapshots to one per day with a plain last-write-wins map and no `scannedAt` tiebreak, so with several samples the number fed to the model was whatever IndexedDB happened to return last. Both now use the shared rollup. The audit cache key also gains a sample fingerprint — keyed on the date alone, a re-audit after the day's second scan returned the result built from the first.
- **A cycle running past local midnight no longer splits across two dates.** Each job called `today()` when it executed, so a long cycle wrote its early snapshots under one date and its later ones under the next. The cycle's date is now fixed when its jobs are built.
- **Rank-change events were deduplicated by matching the note text** (`note.includes('for "<keyword>"')`), which broke if that wording ever changed. Events now carry `keywordId` and `slot` and are keyed on those.
- **Three lists could render duplicate Vue keys** once a day could hold more than one change for the same extension/keyword pair (`RecentRankChanges`, `OverviewTab`, `CompetitorExtensionPage` keyed on the date). They now key on the scan timestamp, matching `RankChangesPage`.
- **A manual refresh could mark a scheduled scan slot as already done.** The drain handler stamps whichever slot key the in-flight cycle marker holds; a manual refresh set the cycle marker without clearing that key, so it inherited the previous scheduled cycle's — suppressing that slot's real scan. Worst with a scoped refresh, which only touched one job type. A manual refresh now explicitly claims no slot, and a cancelled scan clears the key it left behind.
- **Changing `scansPerDay` did not move the armed alarm.** `handleSettingsChange` re-armed only on `dailyScanTime` / `dailyScanEnabled`, so raising the cadence would not take effect until the next day. The Settings page's explicit reschedule message covered the UI path; this fixes every other one, such as restoring a backup.
- Window widths under an hour were computed from an already-rounded hour value, so 45 minutes displayed as 48.

### Added
- **Changes are recorded as intervals.** `EventRecord` gains `lastSeenOldAt` and `firstSeenNewAt` — the last observation where the old value still held, and the first carrying the new one. A change found by polling is never observed happening; all that is known is that it had not happened at one scan and had at the next. The log now shows that window and its width ("Jul 10 11:47 → Jul 13 14:49, somewhere in ~75h"), and rank-chart event annotations are shaded bands spanning the window rather than a line at midnight. Records written before this have no window and fall back to the old single timestamp, explicitly marked as imprecise rather than silently rendered as if bounded.
- **`scansPerDay` setting (1–4, default 1).** Slot 0 fires at `dailyScanTime` and each later slot follows 24/N hours after, with up to 20 minutes of jitter so the sampling times are not themselves perfectly regular. More samples narrow the interval above — three scans a day bound a change to about 8 hours instead of 24. Settings shows the resulting per-day request estimate and warns when a round cannot finish before the next slot is due.
- **Intraday view.** Charts and tables still show **one point per day: the day's last sample**, which is identical to previous behaviour and keeps multi-sample days comparable with existing history. Where a day's samples disagreed, the chart adds a faint best/worst marker pair, the tooltip lists each sample with its time, and table cells carry a sample-count superscript. An "Intraday" toggle switches cells to the day's range; it appears only when the visible range actually contains a multi-sample day, and days whose samples agreed render exactly like single-sample days.
- New `daily-rollup` module holding the "day's value" rule and per-day statistics, replacing five drifted copies of the same logic across the dashboard, popup, charts and audit.

### Changed
- **Job order within a scan cycle is randomized** (Fisher–Yates), so the metadata-to-rank offset varies in both size and sign across days instead of being fixed. The per-type `PRIORITY_*` constants still order the single-type scoped builders. Accepted cost: the own extension is no longer guaranteed to be scanned first, so an interrupted cycle may not have covered it — snapshots record when they were taken, so partial cycles stay interpretable.
- **Review scans run only on the day's first slot.** They are the most expensive job type and are already tracked as entities with their own first/last-seen timestamps, so intraday resolution adds nothing.
- Rank comparisons now use the previous *sample*, so an intraday move is reported when it happens. The drop debounce deliberately does **not** follow: "two consecutive nulls confirm an Out" still means two consecutive *days*. Keying it on samples would make `scansPerDay: 4` confirm a drop four times as fast, redefining what an "Out" means as a side effect of an unrelated setting.
- Scan slot arithmetic lives in `shared/utils/scan-slots.ts` so the dashboard's "next scan" estimate uses the same logic as the scheduler.

### Notes
- **No database schema version bump** — every new field (`slot`, `cycleDate`, `lastSeenOldAt`, `firstSeenNewAt`, `keywordId`) is non-indexed, so Dexie needs no migration and existing records keep their meaning. `slot` is deliberately kept **out** of the compound indexes: IndexedDB omits records missing an indexed key, so indexing it would have hidden every pre-existing row and forced a backfill of the entire snapshot history. It is matched in JS instead, where a day holds at most four rows per key.
- **Data safety on upgrade is covered by tests**, since the upsert change is the part that could silently destroy history: a slot-0 scan replaces an untagged pre-upgrade snapshot rather than duplicating it, a later slot leaves it alone, lowering `scansPerDay` does not delete the extra samples already recorded, and re-running one slot leaves the others — and other extensions and keywords — untouched.
- A malformed `scansPerDay` (0, `NaN`, a non-integer) reaching the slot arithmetic is clamped rather than producing an alarm time of `NaN`, which would have stopped scanning permanently and silently. Validation already rejects such values on write; this covers the path where `getWithDefaults` merges stored values without re-validating.
- Slot times are computed as local wall-clock times rather than by adding milliseconds, so they stay put across DST boundaries. Capping `scansPerDay` at 4 keeps `24/N` a whole number of hours.
- A slot skipped because the previous cycle is still draining now writes a scan-log entry naming the cause, rather than silently producing no sample.

## [0.37.1] - 2026-08-22

### Fixed
- **A failed database read no longer looks like data loss.** `useProjects` caught IndexedDB errors into `error`, but `HomePage.vue` never rendered it — so any read failure showed the "No projects" empty state, indistinguishable from every project actually being gone. The dashboard now shows an explicit error with the message, a Retry button, and a warning not to import a backup before checking.
- **Import no longer silently overwrites live settings.** Restoring a backup also restored its `settings` blob, writing the proxy URL, proxy API key, OpenAI key and scan schedule that were current *when the export was taken* over the working ones — breaking scans with stale credentials in a way that is hard to trace back to the import. Restoring settings is now an explicit opt-in checkbox, **off by default**; table data is restored either way.
- **Exports were losing all reviews.** The `reviews` table (schema v5) was absent from `ExportTables`/`EXPORT_TABLE_NAMES`, so every backup silently dropped it. Reviews are now exported and imported, and `meta.schemaVersion` is corrected from `4` to `5`.
- **Review timestamps would have round-tripped as strings.** `firstSeenAt`, `lastSeenAt` and `lastChangedAt` were missing from the import reviver's `DATE_FIELDS`. Added — deliberately *without* `postedDate`/`devReplyDate`, which are indexed `YYYY-MM-DD` strings that reviving into `Date` objects would have broken the `[extensionId+postedDate]` index. A round-trip test now asserts both halves.
- **`importData`'s transaction scope is derived from the table list** instead of being a second hand-maintained array. Adding a table to the export while forgetting the scope array would have made `clear()` throw `NotFoundError` and abort every import.

### Added
- **`unlimitedStorage` permission.** Without it the extension's IndexedDB sits in Chrome's best-effort storage bucket, which Chrome may evict wholesale under disk pressure — destroying the database while `chrome.storage.local` (a separate store) survives, so settings look intact and all tracking data is gone. This was observed in the field: a user's `CWSTrackerDB` LevelDB was recreated from scratch on 2026-08-19 (fresh `MANIFEST-000001`, auto-increment generators reset to 1) while the settings store dated from 2026-02-06.
- **Guard rails before a destructive import.** Import replaces all data wholesale; validation now warns when the file is more than 7 days old (reporting its exact age and export date) and when it contains **no projects** — the case that erases every project while reporting success. The export date is shown in the confirmation panel.
- Backward compatibility for pre-v5 export files: a missing `reviews` table is a warning treated as empty, not a validation error.

### Notes
- **Known gap (unchanged):** `dataRetentionDays` is configurable in Settings but `pruneOldSnapshots` has no production caller, so snapshot retention is never enforced. Left as-is deliberately — wiring it up starts deleting data, which is not a change to make in a fix release.

## [0.37.0] - 2026-07-07

### Added
- AI keyword audit now includes a compact "Review Signals" block (review velocity, recent rating trend, version-correlated rating, developer-reply rate, language spread, and keyword-in-reviews for both extensions). Injected into all prompt variants only when reviews have been captured, and framed as diagnostic + keyword-discovery context (a recent sample, not the full rating population; not a causal ranking factor).
- **Review-signals hardening (post-review fixes):** future-dated reviews (clock skew) no longer count as "recent"; markdown table cells are escaped so review text/keywords can't break the table; the hedged review-interpretation note is now attached even to custom system prompts; the audit cache key now incorporates a review-set fingerprint so a same-day re-audit picks up newly captured reviews instead of returning a stale cached result; and `AuditTool.vue` now lazy-loads reviews only for the own extension + selected competitor (not every tracked extension) on mount and on competitor change.

### Fixed
- Audit cache key now distinguishes the primary keyword, is collision-proof for keywords with separators, and busts on review-content or custom-prompt changes; review fingerprint keys on review content rather than timestamps; future-dated reviews no longer skew the recent-rating trend.

## [0.36.0] - 2026-07-03

### Added
- **Extension reviews: parsing, change tracking, and a Reviews tab.** Every scan now captures an extension's user reviews — reviewer name, star rating, message text, posted/updated dates, "found helpful" count, developer replies ("answers"), the reviewed version, and language — for your own extension **and** tracked competitors. Reviews are stored as entities keyed by their stable CWS review ID and upserted on each scan.
  - **Change detection.** New reviews, edited reviews (detected via a content hash of rating/text/helpful/reply, robust to CWS's ambiguous timestamps), and new developer replies surface as events in the Events timeline (`review_new` / `review_edited` / `review_reply`) and in the Reviews tab.
  - **Analytics.** The Reviews tab shows average rating, an exact **text-vs-empty** split (reviews with text vs. rating-only, using the CWS-reported text-review count against the total rating count), a rating distribution, and **keyword analysis** of review text filterable by positive (4–5★) / negative (1–2★) bands — plus a sortable review list (by date, rating, or helpfulness) with expandable developer replies and an extension selector to switch between your own extension and competitors.
  - **Configurable depth.** A new **"Max reviews per extension per scan"** setting (`reviewFetchLimit`, default 50, range 10–500) controls how many reviews each scan captures. The proxy fetches up to that many in a single request.
  - **Manual refresh.** A "Refresh reviews" button in the tab triggers an on-demand review scan (`reviews` scan type); review scans also run as part of the daily scan.

### Notes
- **Schema v5:** adds a `reviews` table (indexes: `&reviewId`, `extensionId`, `[extensionId+postedDate]`, `[extensionId+rating]`), threaded into `deleteExtensionData` and `pruneOldSnapshots`. The `Extension` record gains an optional `reviewTextCount`. New `review_scan` queue job type (priority after autocomplete, one per tracked extension).
- **Parser:** new versioned `reviews-v1` parser for the CWS reviews `ds:1` / `x1DgCd` RPC payload, tested against a saved fixture.
- **Proxy:** requires the companion proxy's new `GET /reviews?id=&limit=` endpoint (reviews `x1DgCd` batchexecute RPC — CWS returns up to the requested page size in one call, no token pagination). Deploy the updated proxy before using this feature.

### Fixed
- **Reloading/updating the extension after the scheduled time now runs the missed scan.** 0.35.0 added catch-up on `chrome.runtime.onStartup`, but that event only fires on a real browser launch — **not** when you reload the extension at `chrome://extensions` or when it auto-updates. Those paths fire `onInstalled('update')`, which previously only re-armed the alarm for the *next* occurrence (tomorrow if the time had passed), so a reload at, say, 11:30 with an 11:00 scan time would silently wait until the next day. `onInstalled('update')` now runs the same catch-up as startup (`handleBrowserStartup`), so a missed scan kicks off within ~1 minute of the reload.
- **Saving scan settings now re-arms the alarm reliably.** The service worker re-armed the alarm via a `chrome.storage.onChanged` listener, but that is not a guaranteed wake signal for a terminated MV3 worker — so changing the scan time or toggling auto-scan could fail to take effect until the next browser restart. The dashboard now also sends a `RESCHEDULE_DAILY_SCAN` message on save (`onMessage` *does* reliably wake the worker), guaranteeing the new schedule is armed immediately.
- **Interrupted scans now resume instead of doubling up.** If the browser closes or the extension reloads mid-scan, the leftover jobs are resumed on the next startup, and a second cycle is **not** enqueued on top of them — previously a cycle interrupted on one day could be joined by a fresh cycle the next day, doubling the queued CWS requests.

### Changed
- **Duplicate-cycle guard hardened.** The day's jobs can no longer be enqueued twice when the `onStartup`/`onInstalled` catch-up and a past-due `dailyScan` alarm fire together. Two layers now prevent it: a synchronous in-flight lock serialises concurrent triggers within a worker, and `runDailyScanCycle` refuses to start when any scan jobs are already pending/running. `lastDailyScanDate` stamping and the proxy/empty-project handling are unchanged.

## [0.35.0] - 2026-06-24

### Fixed
- **The daily scan now actually runs at the configured "Scan Time".** Previously the `dailyScanTime` setting (e.g. *11:00*) was purely cosmetic: the background `dailyScan` alarm was created with a fixed `delayInMinutes: 1` / `periodInMinutes: 1440`, so it fired **one minute after the extension was last installed/updated and then every 24 hours from that point** — drifting around the clock and ignoring the time you picked. The dashboard's "next scan ~11:00 AM" label read from `dailyScanTime`, so the UI promised a time the scheduler never honored. The scan now arms a one-shot alarm at the **next real occurrence** of your configured time (computed via `nextDailyScanTimestamp`) and re-arms for the following day after each run, so an 11:00 setting fires at ~11:00 (within Chrome's ~1-minute alarm granularity).
- **Changing the scan time (or toggling auto-scan) now takes effect immediately.** A `chrome.storage.onChanged` listener in the service worker re-arms (or clears) the `dailyScan` alarm whenever `dailyScanTime` or `dailyScanEnabled` changes, instead of the edit only applying after the next extension reinstall/update.

### Added
- **Catch-up on browser startup.** If the browser was closed at your scheduled scan time, opening it later now notices that today's scan was missed and runs it right away, instead of waiting until tomorrow. A new `chrome.runtime.onStartup` handler checks `isDailyScanDue` — auto-scan enabled, no scan completed today, and the scheduled time already passed — and kicks the missed scan; otherwise it just (re)arms the next alarm. Opening the browser *before* the scheduled time does not scan early; it waits for the configured time as expected.

### Notes
- No schema or settings migration: this is purely scheduling behavior in `src/background/scheduler.ts` + `src/background/index.ts`. The one-shot `dailyScan` alarm replaces the old 24h-periodic alarm; `handleDailyScanAlarm` re-arms the next day in a `finally` so the schedule survives skipped runs (already-scanned / no-proxy / no-projects) and errors. The `today()`/`daysAgo()` date helpers now share an exported `toDateString(date)` so the catch-up logic can derive "today" from an injectable clock.
- **Duplicate-cycle guard:** on browser startup the catch-up trigger and a past-due `dailyScan` alarm can both fire. The daily cycle now stamps `scanCycleStartedAt` *before* building jobs and skips if a cycle is already marked as started today, so the day's jobs are never enqueued twice (which would double CWS requests). The marker is cleared on queue drain and on `CANCEL_SCAN` so a cancelled scan never blocks the next day's run.

## [0.34.0] - 2026-06-19

### Added
- **Proxy is now required before scanning, with a one-click setup path.** A proxy is no longer "optional" — because the Chrome Web Store blocks direct extension-origin requests (CORS), scans cannot work without one. Until a proxy URL is saved, scanning is now guarded:
  - **Dashboard:** an amber *"A proxy is required to scan"* banner appears on the Projects and project pages, and every scan trigger ("Refresh All", per-project "Scan Now", keyword-positions "Scan", and the unstable-rank "Re-scan") is disabled with an explanatory tooltip. Saving a proxy URL in Settings unlocks them instantly (no reload) via a `chrome.storage.onChanged` listener.
  - **Popup:** shows a *"Proxy not configured — scanning is disabled"* warning with a **Configure Proxy** button (opens Settings), and disables **Refresh Now**.
  - **Service worker (safety net):** `triggerManualRefresh`, `triggerKeywordRescan`, and the scheduled daily scan all bail out when no proxy is configured — manual triggers broadcast a `SCAN_ERROR` so the UI can explain why; the daily alarm logs a skip and does **not** stamp `lastDailyScanDate`, so it retries automatically once a proxy is set.
- **"Deploy to Cloudflare" one-click button.** The Proxy Settings section now leads with a callout to deploy your own free proxy in one click (`github.com/shapito27/cws-tracker-proxy`), plus a link to self-host instructions. The same Deploy button appears in the setup banner.

### Notes
- "Configured" means a non-empty proxy URL is saved; the API key remains optional (a missing/incorrect key still surfaces via the existing *Test Connection* button and at scan time). Shared `isProxyConfigured()` helper in `src/shared/utils/settings.ts` is the single source of truth, consumed by the SW guard, the dashboard `useProxyStatus` composable, and the popup. No schema or settings migration required.

### Distribution
- **Prebuilt extension now committed to the repo** ([`dist/`](./dist), this 0.34.0 build). Users can install without Node/npm: clone or **Download ZIP** → unzip → `chrome://extensions` → Developer mode → **Load unpacked** → select `dist/`. See the new [Install](./README.md#install) section. `.gitignore` now tracks `dist/` (only Vite's `dist/.vite/` build-metadata folder stays ignored); refresh it with `npm run build:only` before committing a new release.

## [0.33.0] - 2026-06-19

### Removed
- **LemonSqueezy license key / Pro tier scaffolding.** Removed the non-functional "License Key" input and subscription-status badge from Settings, along with the entire `subscriptionStatus` / Pro-tier concept that depended on it. This deletes the `lemonSqueezyLicense` and `subscriptionStatus` settings fields (and the `SubscriptionStatus` type), the validation for them, the popup header **Pro** badge, and the subscription gate in the popup's scan-nudge logic (the nudge now keys solely on whether a scan has run in the last 7 days). No data migration is required: any `lemonSqueezyLicense` / `subscriptionStatus` values already in `chrome.storage.local` are simply ignored. Monetization remains a future roadmap item in the PRD/TODO — only the dead UI/scaffolding was removed.

## [0.32.0] - 2026-06-19

### Added
- **"Test Connection" button for Proxy Settings.** Next to *Save Proxy Settings* there is now a **Test Connection** button that probes the currently-entered proxy URL + API key (before saving) and reports the result inline, mirroring the existing OpenAI *Test Connection* UX. It fetches a stable extension's `/detail` page through the proxy — the exact path scans use — and maps the HTTP status to a plain-language message so a URL problem is distinguishable from a key problem at a glance: success, **401** ("no API key — add your Proxy API Key"), **403** ("API key was rejected"), **429** ("rate limited"), **502/504** ("proxy + key OK, but couldn't reach the Chrome Web Store"), **404** ("not a CWS Tracker proxy"), and timeout / network / invalid-URL cases. Implemented as `testProxyConnection(url, apiKey)` in the `useSettings` composable (a direct dashboard fetch with a 12s `AbortController` timeout); no service-worker or proxy changes.

## [0.31.0] - 2026-06-08

### Changed
- **Scan Logs page redesigned around scan jobs.** Previously a paginated keyword scan wrote *two* near-identical rows per page — the real HTTP fetch (`Search: "kw"`, with timing + response body) and a synthetic per-page diagnostic (`Page N for "kw": X results, Y/Z tracked found, …`, hard-coded `0ms`, empty body) — interleaved in reverse-chronological order with no visual link between rows belonging to the same job. The two were impossible to tell apart and the `0ms` rows looked broken. The page now groups consecutive logs from the same queue job into a single titled card (e.g. a keyword scan and its 1–3 page requests), and **folds each per-page diagnostic into its request row** — the success result (`30 results · 4/5 tracked · continuing`) or a page-2+ failure note (fetch/HTTP/parse) — so there is exactly **one row per page**, never two. One-request jobs (listing / autocomplete scans) render as a single compact row. The misleading `0ms` is shown as `—`.
- **Stats now count real requests only.** The request total, warning/error counts, average-duration figure in the stats bar, and the 7-day Request Stats chart previously counted the synthetic `0ms` summary rows as requests — roughly doubling the keyword-scan request count and dragging the average duration toward zero. They now exclude summary entries, so the numbers reflect actual CWS requests.

### Added
- **Verbose Advanced view.** Expanding a request in Advanced mode now shows the full ISO timestamp (with milliseconds), level, job type, job ID, page, status, and duration in a field grid, the folded per-page result, the request method + URL, the query-parameter table, and the response body. The stored response preview was raised from **300 → 2000 characters** and is now rendered in a scrollable, wrapped, monospace block instead of a single truncated line. **Copy** buttons were added for the request URL and the response body.

### Notes
- New optional `kind: 'request' | 'summary'` discriminator on `ScanLog` distinguishes real requests from the synthetic per-page diagnostics so the UI can fold them robustly. It is **not indexed**, so no Dexie schema bump is required; pre-0.31.0 logs (no `kind`) fall back to a body-pattern heuristic and fold correctly until they age out of the 7-day retention window.

## [0.30.0] - 2026-06-03

### Added
- **Unstable-rank detection + one-click Re-scan.** CWS search rankings fluctuate between identical queries (verified: an extension oscillating between #10, #20, and >29 within minutes), so a single scan that misses a borderline extension previously surfaced a misleading red **"Out"** badge and fired a "dropped out of top 30" event. A drop off the captured top-30 is now treated as **unconfirmed ("Unstable")** on its first occurrence and only escalates to a real "Out" / `rank_change` event once a **second consecutive null** scan confirms it — mirroring the existing entering-side debounce. Implemented via a shared pure helper `classifyDrop` in `src/shared/utils/rank-history.ts`, consumed by the SW event detector (`detectRankChanges`) and the UI loaders (`loadRecentRankChanges`, `loadAllChanges`, `loadKeywordPositionTable`).
- The "Your Rank Changes" widget and the Rank Changes page now render an amber **"Unstable"** badge (instead of "Out") for unconfirmed drops, with a **"Re-scan"** button to immediately re-check that keyword. The project Keyword Positions table flags the latest unstable cell with an amber marker + per-row "Re-scan".
- New `RESCAN_KEYWORD` service-worker message + `triggerKeywordRescan(keywordId)` enqueue a single `keyword_scan` job **without** clearing the rest of the pending queue (non-destructive). Exposed in the dashboard via `useServiceWorker().requestKeywordRescan(keywordId)`. Note: MV3's 1-minute alarm floor means a re-scan runs within ~1 minute.

### Notes
- Scope is search rank. The recorded `position: null` snapshot is unchanged (data is preserved); only the event/badge presentation is debounced. A sustained 2-day absence still produces a real "Out". Autocomplete "disappeared" debouncing is a possible follow-up.

## [0.29.1] - 2026-04-30

### Fixed
- Rank Changes page (`#/changes`), the popup's recent-changes list, the project Overview tab's rank widgets, and the SW-side `rank_change` event detector no longer emit a spurious "New" pill when an extension rebounds across a gap day. Previously, if a scan ran on day D, did not run (or ran partially) on D+1, then ran again on D+2, every keyword whose tracked extensions weren't found on D+1 wrote `position: null` snapshots — and the next day's comparison treated those nulls as "extension was below top 30 yesterday," surfacing a misleading `change=31` (rank) or `change=AC_APPEARED_SENTINEL` (autocomplete) for every pair, even when the extension had been at #1 two days prior. The four call sites (`loadRecentRankChanges`, `loadRecentAutocompleteChanges`, `loadAllChanges`, `detectRankChanges`) now share a new `findEffectivePrevious` helper in `src/shared/utils/rank-history.ts` that, when the immediately-prior snapshot is `position: null`, walks back through the same pair's history for the most recent non-null snapshot within a 14-day window and uses it as the basis for change calculation. First-time appearances (no non-null history at all) and genuine re-entries after long absences (>14 days) still emit the correct "New" sentinel; "Out" detection (curr=null, prev=non-null) is unchanged. Historical `rank_change` events already in the events table from prior scans are not rewritten — they age out naturally.

## [0.29.0] - 2026-04-28

### Added
- Project page extension cards now display three additional listing facts next to the version: **last updated date**, **package size**, and **developer email** (rendered as a `mailto:` link). All three are guarded behind `v-if`, so older snapshots that pre-date the field render cleanly with no empty separators.
- New `size_change` event type fires when an extension's package size changes between scans (e.g. `1.5MiB` → `2.1MiB`). Rendered with the existing gray neutral-metadata styling, included in chart annotations on the Rankings tab, and filterable in the Events tab.
- `developerEmail` is now persisted on `ListingSnapshot`. The parser already extracted this field from CWS detail pages, but it was previously dropped during the parser-to-snapshot mapping. No schema bump required (no new index).



### Fixed
- Logs page no longer throws `Uncaught (in promise) Error: Element not found` from ApexCharts on first load. The daily stats chart was wrapped in `v-if="!loading"`, so when the initial `loadLogs()` promise resolved and `loading` flipped to `false`, Vue mounted the chart container and ApexCharts initialized in parallel, occasionally racing to find its mount node. The `v-if` gate is dropped — `weeklyStats` is always a full 7-bucket array (empty or populated) and `RequestStatsChart` already handles the empty case via its built-in `noData: "No requests in the last 7 days"` text. A separate "Loading logs…" block above the log list still shows during the initial fetch.

## [0.28.1] - 2026-04-21

### Changed
- Removed the "Scan in progress" banner from the Projects (home) page. It was the third duplicate surface for scan status (alongside the sidebar footer and the per-project counter, both removed in 0.28.0) and is now fully covered by the global `ScanProgressStrip`. The unused `formatTime` helper on `HomePage.vue` is also removed. The "Refresh All" button behaviour is unchanged.

## [0.28.0] - 2026-04-21

### Changed
- Scan progress indicator relocated to a global sticky strip at the top of the dashboard's main content area. Previously, scan status was shown in three places — a footer block at the bottom of the sidebar, a bare `X/Y` counter on every project's Overview tab, and a "Next job at HH:MM:SS" line. The counter and "Next job" line on the Overview tab and the entire sidebar scan footer (including the idle "Last scan: …" line) are now removed. The new `ScanProgressStrip` component shows the phase label, current job description, progress bar, `completed/total` counter (hidden when total ≤ 1), and a live "next in Ns" countdown during the `waiting` phase. The strip is `sticky top-0` so it stays visible while scrolling long project pages, and is not rendered at all when no scan is running — zero visual footprint in the idle state. The per-project "Scan Now" button on the Overview tab and the "Refresh All" button on Home are unchanged. The 1Hz countdown ticker moved from `App.vue` into the new component.

## [0.27.3] - 2026-04-20

### Fixed
- Competitor extension overview page (`#/project/:id/extension/:extId`) now correctly displays the user count in the "Users" status tile instead of `--`. The previous template expression only rendered a value when `userCountNumeric >= 1000`, so every competitor was falling through to `--`. Template now matches the three-branch logic used by `OverviewTab.vue` and `ExtensionsTab.vue`: `null` → `--`, `>= 1000` → formatted bucketed value (e.g. `1,000,000+`), `< 1000` → raw number via `toLocaleString()`. Data pipeline was already parsing and persisting both `userCount` and `userCountNumeric` correctly — this was a display-only bug.

## [0.27.2] - 2026-04-20

### Fixed
- Scan progress counts no longer include jobs from prior scan cycles. Completed jobs are retained in the queue table for 7 days, so a fresh 2-keyword scan could previously display misleading totals like "360/361 jobs" while the sidebar said "Waiting for next job". Each scan cycle now records its start time (new `scanCycleStartedAt` runtime setting), and `db.getQueueStats()` accepts an optional `cycleStartedAt` filter so `completed`/`failed` counts include only jobs that finished within the current cycle. `pending`/`running` counts stay global since those are always current-cycle by construction. Both the pre-execute and post-completion `SCAN_PROGRESS` broadcasts now use the filtered stats, and the final `SCAN_COMPLETE` message reports cycle-scoped totals before clearing the marker.

## [0.27.1] - 2026-04-20

### Fixed
- Scan progress UI in the dashboard sidebar and popup is no longer confusing during small scans (previously showed a static "Scanning... 0/1 jobs" even for single-job scans that were either still queued or actively fetching):
  - A `SCAN_PROGRESS` broadcast is now emitted the moment a job *starts* (not only after it completes), so single-job scans no longer appear frozen at "0/1 jobs".
  - The UI now distinguishes four lifecycle phases — "Queued", "Scanning", "Waiting for next job", and "Finishing up" — each with its own label and animation (pulsing dot during active CWS fetch, spinner while waiting for the next alarm).
  - The `currentJob` description (e.g. `Listing: uBlock Origin (id)`) is now shown in the dashboard sidebar, matching the popup.
  - During the inter-job delay, a live countdown ("Next in Ns") is shown when the next processing time is known.
  - Single-job scans now show "Single job" instead of the confusing "0/1 jobs", and the progress bar advances to 50% while the job is in flight (0% → 50% → 100%) so users always see visible movement.

### Changed
- `ScanProgressMessage` gains an optional `phase: 'queued' | 'running' | 'waiting' | 'completing'` field. Older messages without `phase` default to `'running'` in all consumers, so any in-flight service worker during an upgrade continues to work.

## [0.27.0] - 2026-04-20

### Added
- Competitor extension overview page at `#/project/:id/extension/:extId`. Competitor extension names are now clickable in Recent Events (Overview tab), the Events tab, the Competitors tab, and rank change lists — clicking a competitor opens a dedicated overview scoped to that competitor with its listing details, users/reviews chart, keyword rank history, autocomplete history, position tables, and recent events. Own-extension names remain static (their data is already on the main project page). Routing to the own extension id is guarded and redirects back to the project page.

### Changed
- Renamed composables for clarity now that they support any extension id, not only the user's own: `loadOwnExtensionRankHistory` → `loadExtensionRankHistory`, `loadOwnExtensionAutocompleteHistory` → `loadExtensionAutocompleteHistory`. `KeywordPositionTable` and `AcPositionTable` prop `ownExtensionId` renamed to `extensionId`.
- Extracted a shared `ExtensionListingCard` component so the Overview tab and the new Competitor overview page render the listing header (icon, title, rating, version, badges, CWS link) from a single template.

## [0.26.2] - 2026-04-20

### Changed
- Project page "Users" display now drops the `+` suffix for sub-1,000 counts. CWS returns exact numbers below 1,000 and bucketed values (`1,000+`, `10,000+`, …) at or above that threshold, so the `+` was misleading for small values — e.g. an extension with exactly 317 users previously rendered as `317+`, now renders as `317`. Bucketed values (`1,000+` and up) still display with the `+`. Applies to the Overview tab status bar, Extensions tab Users column, and Listing Compare Users row. Parser output, historical snapshots, and the trend chart are unchanged.

## [0.26.1] - 2026-04-20

### Fixed
- Logs page daily stats chart:
  - Error and warning columns were visually swamped by the info column on busy days. A compact text label (e.g., `2 err · 5 warn`) now appears above each day's bar whenever errors or warnings are non-zero, so small counts are readable regardless of scale.
  - The avg-duration line no longer dips to 0ms on zero-request days — it emits a gap instead.
  - Legend items (Info, Warnings, Errors, Avg duration) now render on a single row instead of wrapping to two lines, via tighter item spacing and a `nowrap` rule on the legend container.

## [0.26.0] - 2026-04-20

### Added
- Section-scoped `Scan` buttons next to the `Keyword Positions` and `AC Positions` tables on the project Overview tab. Clicking `Scan` next to `Keyword Positions` enqueues only `keyword_scan` jobs for the project's keywords; clicking `Scan` next to `AC Positions` enqueues only `autocomplete_scan` jobs. Useful for targeted rescans without paying the cost of a full listing + keyword + autocomplete scan. Buttons are disabled while any scan is running to preserve the single-queue model.
- `TRIGGER_REFRESH` message accepts an optional `scanType: 'full' | 'keywords' | 'autocomplete'` field (default `'full'`, backward compatible).

## [0.25.0] - 2026-04-20

### Added
- Logs page: daily request stats chart at the top of the page. A stacked-column + line mixed chart summarizes the last 7 days — per-day counts of info/warnings/errors alongside the average request duration on a secondary axis — so day-over-day trends and latency/error correlations are visible at a glance before drilling into individual log rows.

## [0.24.0] - 2026-04-19

### Added
- Extensions Overview table now has a Daily/Weekly step toggle. In Weekly mode, columns are spaced 7 days apart and deltas show week-over-week change. The range options swap from `7d / 14d / 30d` to `4w / 12w / 26w` to match. Toggling Daily↔Weekly preserves the range "position" (e.g., 30d ↔ 26w).

## [0.23.1] - 2026-04-16

### Fixed
- Featured badge no longer appears for non-featured extensions on the Overview tab. The listing and search parsers now require both card[12] and card[13] to be `1` before flagging an extension as Featured — previously card[12] alone was trusted, which produced false positives for newly published or low-traffic extensions. On the next scheduled scan, each affected extension will emit one corrective `badge_change` event reflecting the flag transitioning from true to false.

## [0.23.0] - 2026-03-31

### Improved
- Chart Y-axis labels now rotate properly instead of stacking characters vertically
- Rank chart event annotations consolidated: overlapping labels replaced with dots and counts to reduce clutter
- Rank Changes page title simplified from "All Rank & AC Changes" to "All Rank Changes" for consistency with sidebar
- "AC" badge in RankChangeItem now has tooltip "Autocomplete" for clarity
- Autocomplete chart Y-axis label spelled out as "Autocomplete Position"
- Events tab: rank change badges now color-coded green for improvements, red for drops (was all violet)
- Extension IDs truncated to 8 chars with tooltip in Compare view and Extensions tab (was showing full 32-char ID)
- Scan Logs page: added Simple/Advanced toggle — hides raw URLs, query params, and response previews by default
- Project cards show "No keywords yet" instead of "0 keywords" to guide new users
- Extensions Overview table dashes now show "No scan data for this date" tooltip
- Translation audit locale buttons: unselected state uses hover highlight instead of looking disabled
- Settings page: warns before navigating away with unsaved changes

## [0.22.0] - 2026-03-31

### Added
- Autocomplete position history chart on Overview tab ("My Autocomplete Positions" last 30 days)
- Autocomplete position history table on Overview tab with 7d/14d/30d date range, deltas, and color-coded positions

## [0.21.3] - 2026-03-31

### Fixed
- Autocomplete keywords no longer falsely show as "Out" during active crawls — only report disappeared when the keyword has actually been scanned today
- Autocomplete positions now match CWS visual dropdown order (extensions first, then text suggestions) instead of raw API array order

## [0.21.2] - 2026-03-24

### Fixed
- Scan logs now save 300-char response previews (up from 100) for better debugging
- Scan log job descriptions enriched: listing scans show extension name, keyword/AC scans show keyword ID
- Autocomplete scan logs now show "Autocomplete" label instead of raw `autocomplete_scan`
- Autocomplete scans now save "not found" snapshots (position: null) for tracked extensions not in AC results, enabling proper appeared/disappeared change detection on rank-changes page

### Added
- Type filter (All / Rank / Autocomplete) on rank-changes page with counts

## [0.21.1] - 2026-03-24

### Fixed
- Autocomplete parser now handles CWS format changes: relaxed strict `entry[0] === null` check to detect extensions by valid 32-char ID instead, and added per-entry array unwrapping for new wrapped response format (`[[null, [...]]]` → `[null, [...]]`)
- Added diagnostic logging for unrecognized autocomplete entry formats

## [0.21.0] - 2026-03-11

### Added
- Import/export data feature in Settings > Data Management
  - Export all projects, extensions, keywords, snapshots, events, and settings as JSON
  - Import from previously exported JSON file with full data replacement
  - Validation summary with record counts before import confirmation
  - Progress indicator during import showing current table
  - Date fields properly serialized/deserialized for round-trip fidelity
  - Excludes transient tables (queue, scan_logs) from export
  - Atomic import via single Dexie transaction — rolls back on any failure

## [0.20.0] - 2026-03-03

### Added
- A/B test variants for keyword audit prompts
  - **Chain-of-Thought (CoT)** variant: adds `scratchpad` reasoning field, few-shot example, reordered data layout (positions/trends first), temperature 0.4
  - **Rubric-Scored** variant: quantitative 1-5 scoring rubric with explicit weights, pre-computed comparison deltas, keyword occurrence counts, temperature 0.3
  - Variant selector dropdown in Settings > AI Audit Prompts section
  - 14 new pre-computed delta placeholders: `positionGap`, `userRatio`, `ratingDelta`, `reviewRatio`, `qualityDelta`, `screenshotDelta`, `translationDelta`, `permissionDelta`, keyword occurrence counts
  - `countKeywordOccurrences()` helper for case-insensitive whole-word matching
  - Variant-specific cache keys to prevent cross-variant cache hits
  - `auditPromptVariant` setting (`default` | `cot` | `rubric`)
  - Variant-aware model parameters (temperature, maxTokens) per variant
  - Changing variant in Settings auto-updates displayed prompt to variant defaults

### Fixed
- Rubric template Reviews row was showing rating data instead of review counts — added `ownReviewCount`/`compReviewCount` placeholders
- `positionGap` sign inversion: now embeds direction text ("6 positions behind", "3 positions ahead", "Same position") instead of raw signed number with hardcoded "positions behind" suffix. Also distinguishes "own ranked, comp not" from "both unranked" cases.
- `resetAuditPrompts` now persists `auditPromptVariant` and calls `syncLocalState()` to prevent state desync between UI and storage
- Removed unused `DEFAULT_AUDIT_SYSTEM_PROMPT` and `DEFAULT_AUDIT_USER_PROMPT_TEMPLATE` imports from SettingsPage.vue
- `ratingDelta` returns 'N/A' when either extension has no rating instead of treating null as 0 (which produced misleading deltas like +4.7)
- Deduplicated `calculateQualityScore()` calls in `buildPlaceholderValues` — now computed once per listing and reused
- Strengthened tests: pinned cache key format for backward compatibility, added missing edge cases (own ranked/comp null for positionGap, comp null rating for ratingDelta, comp zero users for userRatio), exact keyword occurrence counts, rubric placeholder substitution verification
- Version bump to 0.20.0 (MINOR) per project convention for new feature

## [0.18.0] - 2026-02-14

### Added
- Search autocomplete tracking (Phase 5.1): track whether CWS recommends extensions in search suggestions
  - New `autocomplete-v1` parser for CWS `QcU9bc` batchexecute RPC responses
  - Two suggestion types: extension suggestions (with ID, name, icon, position) and text suggestions (keyword discovery)
  - `autocomplete_scan` job type in queue builder (priority 40, runs after keyword scans)
  - Proxy `/autocomplete?q={query}&hl={locale}` endpoint (no auth required from CWS)
  - DB schema v4: `autocomplete_snapshots` and `autocomplete_keyword_suggestions` tables
  - `useAutocomplete.ts` dashboard composable with position tracking, history, and coverage data
  - Spike results documented in `SPIKE_RESULTS.md`

## [0.17.0] - 2026-02-11

### Enhanced
- Scan Logs page: richer request details and clearer pagination UX
  - HTTP method badge (GET) displayed in each log row header
  - Page number tracking for paginated keyword scan requests (page 1/2/3)
  - Pagination requests visually indented with "Page N" pill badge in indigo
  - Request parameters shown in structured key-value table in expanded details
  - New optional `httpMethod` and `pageNumber` fields on `ScanLog` (non-indexed, backwards compatible)

## [0.16.0] - 2026-02-08

### Added
- Scan logging: persist request/response details for every CWS fetch during scanning
  - New `scan_logs` IndexedDB table (schema v3) with `timestamp` and `jobId` indexes
  - `ScanLog` type captures: timestamp, request URL, HTTP status, 100-char response preview, duration, job type/detail, error info
  - Log levels: `info` (success), `warn` (HTTP 4xx), `error` (failures/network errors)
  - Proxy API keys automatically redacted (`[REDACTED]`) in logged URLs
  - DB methods: `saveScanLog()`, `getRecentScanLogs()`, `getScanLogsByJob()`, `cleanupOldScanLogs()`
  - Automated 7-day retention cleanup in daily scan alarm
  - 21 new tests (895 total passing, zero type errors)

## [0.15.2] - 2026-02-07

### Fixed
- Listing parser crash when CWS returns `null` for rating/ratingCount fields on extensions with no ratings yet. Parser now gracefully handles `null` values, setting `rating` to `null` and `ratingCount` to `0`.
- Duplicate scan data when scanning multiple times per day: same-day rescans now overwrite previous snapshots instead of accumulating duplicates
  - `saveRankSnapshots()` deletes existing records for same `keywordId+extensionId+date` before inserting
  - `saveListingSnapshot()` deletes existing record for same `extensionId+date` before inserting
  - Defensive read-time dedup in `transformSnapshots()`, `getLatestRankForKeyword()`, `loadRankDeltas()`, and `getLatestListingSnapshot()` handles pre-existing duplicate data
  - Extracted `deduplicateByDate()` shared utility to `src/shared/utils/snapshot-dedup.ts`
- 858 total tests passing, zero type errors

## [0.15.1] - 2026-02-07

### Fixed
- Rank chart not drawing lines between data points: switched x-axis from `category` to `datetime` type and converted date strings to UTC timestamps so ApexCharts properly connects points with lines and spaces dates correctly on the time axis

## [0.15.0] - 2026-02-06

### Added
- Phase 3.1: OpenAI API Client
  - `src/shared/utils/openai.ts`: OpenAI API client wrapper
    - `OpenAIClient` class with constructor accepting API key
    - `chat(messages, options)` method wrapping `/v1/chat/completions` endpoint, defaults to GPT-4o model
    - `estimateTokens(text)` static method: approximates token count (~4 chars per token)
    - `estimateCost(inputTokens, outputTokens)` static method: calculates cost using GPT-4o pricing ($2.50/1M input, $10.00/1M output)
    - `OpenAIError` class with typed error codes: `invalid_api_key`, `rate_limited`, `no_credits`, `connection_failed`, `api_error`
  - Error handling for HTTP 401 (invalid API key), 429 (rate limited), 402 (insufficient credits), `insufficient_quota` error code, and network failures
  - `optional_host_permissions` added to manifest for `https://api.openai.com/*` (requested at runtime when user enters API key)
  - `chrome.permissions` mock added to test infrastructure
  - 23 new tests: successful completion, custom options, missing usage data, empty choices, 401/429/402/quota/network/generic errors, token estimation (empty/short/long/rounding), cost calculation (zero/typical/1M tokens)
- Phase 3.2: Keyword Audit - "Why Is Competitor Higher?"
  - `src/shared/utils/keyword-audit.ts`: Audit logic and prompt construction
    - `buildAuditPrompt(input)`: Constructs system + user messages including both listings' data, keyword, positions, metrics, quality scores, permission risk
    - `estimateAuditTokens(input)`: Pre-execution cost estimate shown to user
    - `parseAuditResponse(raw)`: Parses structured JSON response with relevance analysis, metric comparison, and prioritized recommendations; graceful fallback for non-JSON responses
    - `buildCacheKey(keyword, ownExtId, compExtId, date)`: Deterministic daily cache key
    - `runKeywordAudit(client, input)`: Orchestrates prompt building, API call, response parsing, and cost calculation
  - `src/dashboard/components/ai/AuditTool.vue`: Full audit UI component
    - Keyword selector dropdown showing current positions
    - Competitor selector dropdown
    - Cost estimate display before execution
    - "Run Audit" button with loading state
    - Results display: relevance analysis, metric comparison, color-coded prioritized recommendations (high/medium/low)
    - Cache indicator for previously-run audits
    - Error handling: no API key, API errors, missing listing data
  - Updated `RankingsTab.vue`: Current positions table with contextual "Why higher?" button
    - Shows all extensions' current positions for selected keyword
    - Purple "Why higher?" button appears next to competitors ranked higher than user's extension
    - Opens AuditTool pre-populated with selected keyword and competitor
  - Database v2 migration: `audit_cache` table with `cacheKey` index for storing audit results
    - `getCachedAudit(cacheKey)`, `saveAuditResult(result)`, `clearAuditCache()` methods
    - Daily cache key prevents redundant API calls for same inputs on same day
  - 23 new keyword audit tests: prompt field inclusion (both listings, keyword, positions, metrics, quality scores), null positions/rating/quality score handling, description truncation, JSON format, token estimation, response parsing (valid JSON, markdown fences, invalid JSON fallback, empty response, missing fields, invalid priority, malformed recommendations), cache key determinism/uniqueness, audit execution, DB cache CRUD
  - 809 total tests passing, zero type errors

## [0.14.0] - 2026-02-05

### Added
- Phase 2.6: Database Migration v2 Assessment
  - Verified no v2 database migration is needed: all Phase 2 features (quality score, comparison view, keyword analysis, diff view, event annotations) compute data on-the-fly from existing v1 schema
  - `listingQualityScore` field was forward-declared in v1 types to avoid migration
  - No new stores, indexes, or schema changes required
  - `tests/unit/db/migration-v2.test.ts`: 13 new verification tests confirming v1 schema supports all Phase 2 query patterns
    - Quality score queries: `listingQualityScore` field stored and retrievable, `getLatestListingSnapshot` returns all fields needed for calculation
    - Comparison view queries: multiple extension snapshots retrievable in parallel, permissions/descriptions available without new indexes
    - Event annotation queries: `getEvents` returns events with dates/types/notes for chart annotations, multi-extension parallel loading
    - Keyword analysis queries: listing snapshots provide text data for frequency matrix, rank snapshots provide position data for difficulty estimation
    - Diff view queries: events store old/new values for text diff, permission change events store JSON arrays
    - Schema validation: all 8 v1 stores present, version is 1, populated data fully usable for all Phase 2 features
  - 763 total tests passing, zero type errors

## [0.13.0] - 2026-02-05

### Added
- Phase 2.5: Change Diff View
  - `src/shared/utils/diff.ts`: Word-level text diff algorithm
    - `computeTextDiff(oldText, newText)`: Computes word-level diff using LCS (Longest Common Subsequence) algorithm
    - `DiffSegment` interface with `type: 'equal' | 'added' | 'removed'` and `text` fields
    - Tokenizes text preserving whitespace, merges consecutive same-type segments
    - Reconstruction invariant: removed + equal = old text, added + equal = new text
    - Handles edge cases: both empty (empty array), one empty (all added/removed), identical (all equal)
  - `src/dashboard/components/comparison/DiffView.vue` (2.5.2): Text diff display component
    - Props: `oldText` and `newText`
    - Color-coded rendering: green background for added text, red background with strikethrough for removed text, normal text for equal segments
    - "No differences found" message when texts are identical
  - `src/dashboard/components/comparison/PermissionsDiff.vue` (2.5.3): Permission change display component
    - Props: `oldPermissions` and `newPermissions` string arrays
    - Added permissions shown in green with `+` prefix and install warning text
    - Removed permissions shown in red with `-` prefix and install warning text
    - Unchanged permissions shown in gray badges
    - Uses `getPermissionWarning()` from permissions utility
  - Updated `EventsTab.vue`: Expandable event detail with diff views
    - Click-to-expand on events that have old/new values
    - Chevron indicator rotates when expanded
    - Permission change events: shows `PermissionsDiff` component (parses JSON arrays)
    - Title/description change events: shows `DiffView` component with word-level diff
    - Other event types: shows generic old/new value display with colored backgrounds
  - 23 new diff tests: identical strings, completely different strings, single word change, empty inputs (both/old/new), multi-paragraph text, word additions/removals, segment merging, whitespace preservation, special characters, long identical prefix, newline handling, reconstruction invariant
  - 722 total tests passing, zero type errors
- Phase 2.4: Keyword Analysis
  - `src/shared/utils/keyword-analysis.ts`: Keyword analysis utility functions
    - `buildKeywordFrequencyMatrix(keywords, snapshots)`: Builds a matrix showing how often each tracked keyword appears in each extension's title, short description, and full description
    - `hasLowerDensity(row, ownExtensionId)`: Checks if the user's extension has lower keyword density than any competitor for a given keyword
    - `analyzeKeywordGaps(ownSnapshot, competitorSnapshots, trackedKeywords, maxResults?)`: Identifies keywords competitors use that the user's extension doesn't, with filtering of already-tracked and already-used keywords, sorted by competitor count and frequency
    - `estimateKeywordDifficulty(keywordRankings, snapshots, topN?)`: Estimates keyword difficulty based on average rating (40%), user count log-scaled (40%), and quality score (20%) of top-ranking extensions, producing a 0-100 difficulty score per keyword
  - `src/dashboard/components/tables/KeywordAnalysis.vue`: Keyword analysis component with three sections:
    - **Frequency Matrix** (2.4.2): Table with rows = tracked keywords, columns = extensions (sub-columns: Title/Short/Full), cells = occurrence counts with green highlighting for non-zero, yellow row highlight when user's extension has lower density than competitors
    - **Gap Analysis** (2.4.3): Table of suggested keywords from competitor descriptions not used by the user's extension, showing competitor count and total frequency, sorted by relevance
    - **Difficulty** (2.4.4): Table of tracked keywords with difficulty score (0-100, color-coded Easy/Medium/Hard), average rating, average user count, average quality score, and sample size from top-ranking extensions
  - Added "Analysis" tab to ProjectPage.vue tab navigation
  - 27 new tests: 6 frequency matrix (counts, multiple keywords/extensions, empty snapshots, edge cases), 4 hasLowerDensity, 7 gap analysis (competitor identification, tracked keyword filtering, own keyword filtering, sorting, maxResults, null own snapshot), 10 difficulty estimation (zero difficulty, null positions, metric averaging, topN limit, missing snapshots, null rating/quality, popular vs niche comparison, multiple keywords, score clamping)
  - 732 total tests passing, zero type errors

## [0.12.0] - 2026-02-05

### Added
- Phase 2.3: Event Detection Enhancement
  - `src/shared/utils/event-colors.ts`: Event type color scheme constants
    - `EVENT_TYPE_COLORS`: Hex color for each of the 9 event types (red: permission_change, blue: version_change, green: milestones, orange: title/description changes, gray: screenshot/translation/badge changes)
    - `EVENT_TYPE_LABELS`: Human-readable labels for each event type
    - `ALL_EVENT_TYPES`: Complete list of event types in display order
  - Updated `RankChart.vue` (2.3.1): Added event annotation support
    - New props: `events` (EventRecord[]) and `visibleEventTypes` (Set<string>)
    - Builds ApexCharts `xaxis.annotations` as color-coded vertical lines at event dates
    - Labels show event type name with matching background color
    - Only shows annotations for dates present in chart data
  - Updated `RankingsTab.vue` (2.3.2): Event type filter toggles
    - Loads events for all project extensions in parallel with rank data
    - Toggle pill buttons for each event type, styled with the event's color when active
    - Toggling a type shows/hides its annotations on the chart
    - All types visible by default
  - Refactored `EventsTab.vue` to use shared `EVENT_TYPE_LABELS` and `ALL_EVENT_TYPES` from event-colors utility (DRY)
  - 23 new tests: 11 event-colors constants, 12 rank chart annotation logic (correct dates, color per type, filter toggle, multiple events same date, empty events, empty series, multi-series dates)
- Task 4.5: Settings Page
  - `src/dashboard/composables/useSettings.ts`: Settings management composable
    - `loadSettings()`: Loads all settings from chrome.storage.local with defaults
    - `saveSetting(key, value)`: Saves individual setting with validation, returns boolean success
    - `saveMultipleSettings(partial)`: Batch save with validation
    - `testOpenAIConnection()`: Tests OpenAI API key by calling /v1/models endpoint, reports success/failure/network error
    - Reactive state: settings, loading, saving, error, successMessage, testingOpenAI, openAITestResult
  - `src/dashboard/pages/SettingsPage.vue`: Full settings page replacing placeholder
    - **Scan Settings section** (4.5.1): Daily auto-scan toggle, scan time picker (HH:MM), request delay slider (30s-5m with display), jitter slider (0-60s)
    - **API Keys section** (4.5.1, 4.5.3): OpenAI API key input with Save and Test Connection buttons, LemonSqueezy license key input, subscription status badge (Free/Pro/Expired)
    - **Data Management section** (4.5.1): Data retention slider (7-730 days) with save button
    - **Proxy Settings section**: Proxy URL and API key inputs with save button
    - **Translation Audit section** (4.5.1): 20 locale toggle buttons with visual selection state, save button
    - **About section** (4.5.1): Extension version (from manifest), parser version, last daily scan date
    - All settings validated on change via SettingsManager (4.5.2): delay >= 30s, retention >= 7 days, scan time HH:MM format, API key sk- prefix, locales non-empty
    - Success/error toast messages with auto-dismiss
  - 21 new tests: load defaults, load stored settings, save valid/invalid individual settings (queueDelayMs, dailyScanTime, dataRetentionDays, openaiApiKey, translationLocales), batch save, OpenAI connection test (no key, HTTP 200, HTTP 401, network error)
- 699 total tests passing, zero type errors

## [0.11.0] - 2026-02-05

### Added
- Phase 2.2: Listing Comparison View
  - `src/shared/utils/comparison.ts`: Comparison utility functions for side-by-side listing analysis
    - `highlightKeywords(text, keywords)`: Split text into segments with whole-word, case-insensitive keyword highlighting with merged overlapping ranges
    - `computePermissionDiff(extensionPermissions)`: Diff permissions across 2-4 extensions, identifying shared and unique-per-extension permissions
    - `computeKeywordDensityMatrix(keywords, snapshots)`: Keyword occurrence counts (title, short desc, full desc) and density per keyword per extension
    - `fleschReadingEase(text)`: Flesch Reading Ease readability score (0-100) with syllable counting heuristic
    - `readabilityLabel(score)`: Human-readable labels (Very Easy to Very Difficult)
    - `computeTextMetrics(text)`: Character count, word count, and readability score in one call
    - `countSyllables(word)` / `countSentences(text)`: Helper functions for readability calculation
  - `src/dashboard/components/comparison/ListingCompare.vue`: Full comparison view component
    - Extension selector: pick 2-4 extensions from project with color-coded indicators
    - **Title comparison** (2.2.2): Side-by-side with character count and keyword highlighting (yellow marks)
    - **Short description comparison** (2.2.2): Side-by-side with character count out of 132 limit and keyword highlighting
    - **Full description comparison** (2.2.3): Word count, character count, Flesch Reading Ease readability score with label, keyword density per tracked keyword, truncated preview
    - **Permissions comparison** (2.2.4): Risk score horizontal bar chart with color coding (green/yellow/red), shared permissions list, unique permissions per extension with warning indicators
    - **Metrics comparison** (2.2.5): Horizontal bar charts for rating (out of 5), review count, user count, screenshot count, and translation count with relative scaling
    - **Keyword density matrix** (2.2.6): Table with rows = tracked keywords, columns = extensions, cells = occurrence count in title/short desc/full desc with green highlighting for non-zero values
  - Added "Compare" tab to ProjectPage.vue tab navigation
  - 47 new tests covering keyword highlighting, permission diff, keyword density matrix, syllable/sentence counting, Flesch readability, text metrics, and integration scenarios (compare 2 extensions, self-comparison, missing data)
  - 655 total tests passing, zero type errors

## [0.10.0] - 2026-02-05

### Added
- Phase 0.3: Quality Score Calibration
  - `QUALITY_SCORE_THRESHOLDS.md`: Calibrated thresholds for all quality score components based on CWS extension analysis across productivity, developer tools, ad blockers, and VPN/security categories. Documents P25/Median/P75/P90 for title length, short description length, full description word count, screenshot count, translation count, rating, review count, and update freshness.
- Phase 2.1: Listing Quality Score
  - `src/shared/utils/quality-score.ts`: Composite 0-100 listing quality score calculator with 9 weighted components
  - **Title optimization (15%)**: Scores based on character length in optimal range (20-60 chars), penalizes empty, too short, or keyword-stuffed titles
  - **Short description (10%)**: Scores utilization of the 132-char CWS limit, optimal at 80+ chars
  - **Full description (15%)**: 70% word count scoring (optimal 150-1000 words) + 30% structure detection (paragraphs, bullet points, sections)
  - **Visual assets (15%)**: 80% screenshot count (optimal 3-5) + 20% promo video bonus
  - **Ratings & reviews (15%)**: 60% star rating quality (excellent >= 4.5, good >= 4.0) + 40% review quantity (excellent >= 100, good >= 50)
  - **Translations (10%)**: 60% locale count (excellent >= 20, good >= 10) + 40% major market coverage (16 key locales)
  - **Update freshness (10%)**: Tiered scoring from fresh (<=30d, 100pts) to abandoned (>365d, 0pts)
  - **Permissions (5%)**: Inverse of permission risk score (low risk = high quality)
  - **Developer profile (5%)**: Verified developer = 100, unverified = 40, missing = 0
  - `QualityThresholds` interface with `DEFAULT_THRESHOLDS` constant for configurable calibration
  - `QualityScoreResult` with total score, per-component breakdown (score, weight, weightedScore), and actionable recommendations
  - Recommendations generated for components scoring below 80, with priority levels (high/medium/low) and specific actionable messages (e.g., "Add 2 more screenshots to reach the optimal count of 3-5")
  - 72 new tests covering all 9 components individually, integration tests for perfect/empty listings, edge cases (null rating, unparseable dates, custom thresholds), recommendation generation and priority
  - 584 total tests passing, zero type errors

## [0.9.0] - 2026-02-05

### Added
- Phase 1.10: Integration Testing
  - `tests/integration/scan-cycle.test.ts`: 12 end-to-end integration tests covering the complete scan pipeline with mock fetch responses
  - **1.10.1** Full scan cycle: create project, add extensions/keywords, trigger scan, verify listing_snapshots saved, rank_snapshots saved, no events on first scan
  - **1.10.2** Second scan cycle: trigger second scan with changed data, verify new snapshots saved, change events detected (title_change, version_change, user_milestone)
  - **1.10.3** Queue resilience: simulate service worker restart mid-scan, verify running jobs reset to pending, scan resumes and completes
  - **1.10.4** Error handling: simulate fetch failures with retry and exponential backoff, verify terminal failure after max retries (3), SCAN_ERROR messages sent
  - **1.10.5** Extension removal: simulate 404 response, verify extension marked 'removed', job completed (not failed), historical data preserved
  - **1.10.6** Data retention: insert old snapshots, run pruning, verify old data deleted and recent data preserved; cleanup old completed/failed jobs
  - **1.10.7** Multiple projects: 2 projects sharing a competitor, verify only 1 listing_scan for shared extension (deduplication), all jobs complete
  - **1.10.8** Manual refresh: trigger refresh while scan running, verify old pending jobs cleared and new fresh jobs enqueued; project-specific refresh
  - 12 new tests, 512 total passing

## [0.8.0] - 2026-02-05

### Added
- Phase 1.7: Service Worker Entry Point
  - `src/background/index.ts`: Full service worker wiring with `chrome.runtime.onInstalled` (sets up alarms on install/update, triggers initial scan on install), `chrome.alarms.onAlarm` (dispatches `dailyScan` to `handleDailyScanAlarm()` and `processQueue` to `handleProcessQueueAlarm()`), `chrome.runtime.onMessage` (handles `TRIGGER_REFRESH`, `PAUSE_SCAN`, `RESUME_SCAN`, `CANCEL_SCAN` from Dashboard/Popup)
  - `src/background/messaging.ts`: `sendToUI(message)` wraps `chrome.runtime.sendMessage` with try/catch for silent failure when no Dashboard or Popup is listening
  - `CANCEL_SCAN` handler: deletes all pending queue jobs and clears the `processQueue` alarm
  - Unknown alarm names and unknown message types ignored gracefully
  - Async error handling with `.catch()` for all alarm dispatch calls
  - 16 new tests (11 service worker entry point, 5 messaging), 500 total passing

## [0.7.0] - 2026-02-05

### Added
- Phase 1.9: Popup
  - `usePopupState()` composable: reactive scan status, rank changes, badge management, and quick actions
  - `loadRecentRankChanges(limit)`: compares two most recent scan dates, returns top rank changes sorted by magnitude
  - `updateBadgeCount(count)` / `clearBadge()`: extension icon badge management via `chrome.action` API
  - `openDashboard()`: opens dashboard in new tab via `chrome.tabs.create`
  - `requestRefresh()` / `requestPause()` / `requestResume()`: sends messages to service worker (fail silently if no listener)
  - Full popup UI: scan status indicator (idle/running with progress bar), top 5 rank changes with up/down arrows, "30+" display for position: null, "Open Dashboard" / "Refresh Now" / "Pause/Resume" action buttons
  - Tier-aware nudge: free tier shows prominent refresh prompt when last scan > 7 days ago or no scan yet
  - Badge clears automatically when popup opens
  - 37 new tests (rank changes, badge, actions, message validation)
- Phase 1.8: Dashboard - Project Management
  - `useProjects` composable: create/delete projects, add/remove competitors with CWS URL and raw ID parsing, extension projectRef tracking, cleanup on delete
  - `useExtensions` composable: get extensions by project, get latest listing snapshot
  - `useKeywords` composable: add/remove keywords with duplicate detection (case-insensitive), project keywordIds sync
  - `useServiceWorker` composable: reactive scan progress/status/queue stats, message listening, requestRefresh/pause/resume/cancel commands
  - `useRankings` composable: load rank history and transform to ApexCharts series format with date filtering
  - `parseExtensionId()` utility: extracts 32-char IDs from CWS URLs (old and new format) or raw IDs
  - App.vue with sidebar navigation (Projects, Settings) and scan progress indicator
  - HomePage: project card grid, empty state, create project modal with URL/ID input
  - ProjectPage: tab navigation (Overview, Rankings, Extensions, Keywords, Events) with breadcrumb
  - Overview Tab: metric cards (extensions, keywords, last scan, status), recent events list, scan trigger
  - Extensions Tab: extension table with rating/users/version/updated/risk score, add/remove competitor modals
  - Keywords Tab: keyword table with rank positions per extension (color-coded), add/remove with inline form
  - Events Tab: chronological event timeline with type/extension filters, color-coded event type badges
  - Rankings Tab: keyword selector, date range picker (7/30/90/365d), ApexCharts line chart integration
  - RankChart component: inverted Y-axis (position 1 at top), multi-extension series with colors, null positions as 30+, smooth curves
  - 41 new tests (useProjects, useKeywords, useRankings)
- Phase 1.6: Queue System — persistent job queue for CWS data collection
  - **Queue Builder** (`src/background/queue-builder.ts`): `buildDailyScanJobs(projects, extensions, keywords)` creates `listing_scan` (1 per unique extension, deduplicated across projects) and `keyword_scan` (1 per keyword) jobs. Priority ordering: own extension listing (10) < competitor listing (20) < keyword scan (30). Cross-project deduplication for shared competitor extensions.
  - **Queue Processor** (`src/background/queue-processor.ts`): `processNextJob()` dequeues and executes the highest-priority pending job. Listing scans fetch CWS detail pages, parse with versioned parsers, calculate permission risk scores, save snapshots, detect events via snapshot comparison, and update extension metadata. Keyword scans fetch search results and save rank snapshots (position or null) for all tracked extensions in a single transaction. Injectable dependencies for testability.
  - **Event Detection** (`src/background/event-detector.ts`): `detectChanges(previous, current)` compares consecutive listing snapshots and generates EventRecord entries for title, description, version, permission, translation count, screenshot count, badge, rating milestone (floor change), and user milestone (1K/5K/10K/50K/100K/500K/1M thresholds) changes. Ignores whitespace-only description changes and permission reordering.
  - **Scheduler** (`src/background/scheduler.ts`): `setupAlarms()` creates recurring dailyScan alarm (24h). `handleDailyScanAlarm()` checks conditions (enabled, not scanned today), cleans up old jobs (completed >7d, failed >30d), builds and enqueues jobs. `handleProcessQueueAlarm()` resets interrupted running jobs, processes one job, schedules next alarm with delay. `triggerManualRefresh(projectId?)` clears pending jobs and starts fresh scan. `pauseScanning()`/`resumeScanning()` toggle daily scan setting.
  - Error handling: HTTP 429/5xx/network/parser errors → retriable with exponential backoff (2min, 4min, 8min, max 10min). HTTP 404 on listing → marks extension 'removed', job completed. Max retries (3) exceeded → terminal failure. Delay between jobs: configurable base (60s) +/- random jitter (10s).
  - 67 new tests (10 queue builder, 23 event detector, 21 queue processor, 13 scheduler)

## [0.6.0] - 2026-02-05

### Added
- Phase 1.5: Utility Functions
  - `calculatePermissionRiskScore(permissions, hostPermissions)`: 0-100 risk score using PRD-defined weights (all_urls: 30, history: 25, tabs: 20, bookmarks/webRequest/cookies: 15, activeTab: 5, storage/alarms/notifications: 0). Broad host permissions treated as all_urls, narrow hosts get low weight (5). Score clamped to 100.
  - `getPermissionWarning(permission)`: returns install warning text for a permission, or null
  - `categorizePermissions(permissions)`: groups permissions by risk level (high/medium/low/none)
  - `levenshteinDistance(a, b)` and `levenshteinSimilarity(a, b)`: edit distance and 0-1 normalized similarity
  - `countKeywordOccurrences(text, keyword)`: whole-word, case-insensitive occurrence count
  - `keywordDensity(text, keyword)`: keyword occurrences divided by total word count
  - `extractKeywords(text, minLength?)`: extract word frequencies excluding English stop words
  - `today()`, `daysAgo(n)`, `isToday(dateStr)`, `daysBetween(dateA, dateB)`: YYYY-MM-DD date helpers
  - 86 new tests (30 permissions, 36 text-analysis, 20 dates), 339 total passing

## [0.5.0] - 2026-02-05

### Changed
- Phase 1.4: CWS Parsers formalized with full ListingData interface and factory
  - `ListingData` interface updated to align with `ListingSnapshot`: added `fullDescription`, `rating` nullable for no-review extensions, `userCount` (formatted string) + `userCountNumeric`, `lastUpdated` as YYYY-MM-DD string, `permissions`/`hostPermissions` (extracted from manifest JSON), `screenshotCount`, `translationCount`, `availableLocales`, `developerName`, `developerVerified`, `badgeFlags`, `hasPromoVideo`, `reviewCount`
  - `parseUserCount()` helper: converts display strings ("9,000+", "1K+", "5M+") to numeric values
  - `parseManifestPermissions()`: extracts `permissions` and `host_permissions` arrays from manifest JSON
  - Parser factory (`getListingParser()`, `getSearchParser()`): selects correct parser version by string, with `getAvailableListingParsers()`/`getAvailableSearchParsers()` discovery
  - Updated `ListingSnapshot` field mapping table in types/index.ts to reflect direct field alignment
  - 40 new tests (parseUserCount, permissions extraction, badge flags, factory, edge cases), 253 total passing

## [0.4.0] - 2026-02-05

### Added
- Phase 1.3: Settings Manager
  - `SettingsManager` class wrapping `chrome.storage.local` with `get`, `set`, `setMultiple`, `getAll`, `getWithDefaults`
  - `DEFAULT_SETTINGS` constant with all defaults from PRD Section 4.2 / 5.3.6
  - Settings validation: `queueDelayMs` >= 30000, `dataRetentionDays` >= 7, `queueJitterMs` >= 0, `dailyScanTime` HH:MM format, `translationLocales` array check
  - `SettingsValidationError` for clear error reporting
  - 15 default translation locales (en, es, fr, de, pt_BR, ja, zh_CN, ko, ru, ar, hi, it, nl, pl, tr)
  - 25 new tests covering defaults, get/set, setMultiple, validation edge cases

## [0.3.0] - 2026-02-05

### Added
- Phase 1.2: Dexie.js Database Layer
  - `CWSDatabase` class extending Dexie with typed tables for all 8 stores
  - Version 1 schema with compound indexes: `[extensionId+date]`, `[keywordId+extensionId+date]`, `[status+scheduledAt]`
  - Project CRUD: `getProject`, `getAllProjects`, `saveProject`, `deleteProject`
  - Extension CRUD: `getExtension`, `saveExtension`, `deleteExtension`, `getOrphanedExtensions`
  - Keyword methods: `getKeywordsByProject`, `saveKeyword`, `deleteKeyword`
  - Listing snapshot methods: `getListingSnapshots` (date range), `getLatestListingSnapshot`, `saveListingSnapshot`
  - Rank snapshot methods: `getRankSnapshots` (date range), `getLatestRankForKeyword`, `saveRankSnapshots` (atomic batch)
  - Event methods: `getEvents` (date range), `getRecentEvents` (limit), `saveEvent`
  - Queue methods: `enqueueJobs`, `dequeueNext` (priority + scheduledAt), `updateJobStatus`, `getRunningJobs`, `resetRunningJobs`, `getPendingCount`, `getQueueStats`, `cleanupOldJobs`
  - Bulk data management: `deleteExtensionData` (transactional), `pruneOldSnapshots`
  - Singleton `db` export for app-wide use
  - 69 new tests (schema, CRUD verification, domain queries, edge cases)

## [0.2.0] - 2026-02-05

### Added
- Phase 1.1: TypeScript types and interfaces
  - Core data models: Project, Extension, Keyword, ListingSnapshot, RankSnapshot, EventRecord, QueueJob, TranslationSnapshot
  - ManipulationFlags interface for translation audit detection (8 trick types)
  - Service Worker ↔ Dashboard message types with discriminated unions
  - Settings interface for chrome.storage.local configuration
  - Queue job payload types (ListingScanPayload, KeywordScanPayload, TranslationAuditPayload)
  - String literal union types for EventType, QueueJobType, QueueJobStatus, ExtensionStatus, SubscriptionStatus

## [0.1.0] - 2026-02-05

### Added
- Phase 0.1: CWS response format investigation - documented parsing strategy in SPIKE_RESULTS.md
- Phase 0.2: Prototype parsers for CWS listing detail and search results pages
- Phase 0.4: Project scaffolding and test infrastructure
  - Vue 3 + Vite + CRXJS v2.3.0 build pipeline
  - Chrome MV3 manifest with popup and service worker entry points
  - Dashboard Vue app with Vue Router (Home, Project, Settings pages)
  - Popup Vue app with placeholder status UI
  - Tailwind CSS v4 for styling
  - Vitest + fake-indexeddb test infrastructure
  - Chrome API mocks (storage, alarms, runtime, action, tabs) with call recording
  - Dexie.js integration verified with fake-indexeddb
  - ApexCharts + vue3-apexcharts installed
  - 103 tests passing, zero type errors
