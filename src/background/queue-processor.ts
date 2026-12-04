/**
 * Queue Processor (Phase 1.6.2).
 *
 * Dequeues and executes the next pending job from IndexedDB.
 * - listing_scan: fetch CWS detail page, parse, save snapshot, detect events.
 * - keyword_scan: fetch CWS search page, parse, save rank snapshots for all tracked extensions.
 *
 * Error handling:
 * - HTTP 429: retriable (rate limited)
 * - HTTP 404 (listing_scan): mark extension as 'removed', job completed
 * - HTTP 5xx: retriable
 * - Network error: retriable
 * - ParserError: retriable
 * - Max retries exceeded: terminal failure
 *
 * Delay calculation:
 * - Normal: queueDelayMs + randomJitter(-jitterMs, +jitterMs)
 * - Retry: min(baseDelay * 2^retryCount, 600000) with max 10 min cap
 */

import { db } from '@/shared/db/database';
import { SettingsManager } from '@/shared/utils/settings';
import { calculatePermissionRiskScore } from '@/shared/utils/permissions';
import { today, epochToDateString } from '@/shared/utils/dates';
import { findEffectivePrevious, classifyDrop, RANK_NULL_LOOKBACK_DAYS } from '@/shared/utils/rank-history';
import { findRemovedReviews } from '@/shared/utils/review-removal';
import {
  analyzeLocaleSet,
  baseLanguage,
  detectLanguage,
  emptyManipulationFlags,
  isLocaleSupported,
} from '@/shared/utils/translation-checks';
import { detectChanges } from '@/background/event-detector';
import { buildReviewScanJobs } from '@/background/queue-builder';
import { getListingParser, getSearchParser, getAutocompleteParser, getReviewsParser, ParserError } from '@/background/parsers/index';
import type { ListingData, SearchData, SearchResultEntry, AutocompleteData, AutocompleteSuggestionExtension, ParsedReview } from '@/background/parsers/types';
import type {
  QueueJob,
  ListingScanPayload,
  KeywordScanPayload,
  AutocompleteScanPayload,
  ReviewScanPayload,
  TranslationAuditPayload,
  ListingSnapshot,
  TranslationSnapshot,
  RankSnapshot,
  AutocompleteSnapshot,
  AutocompleteKeywordSuggestion,
  Review,
  EventRecord,
  EventType,
  Extension,
  Keyword,
  Settings,
  ScanLog,
  ScanLogLevel,
  ScanProgressMessage,
} from '@/shared/types';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ProcessResult {
  /** Whether there are more jobs to process after this one. */
  hasMore: boolean;
  /** Suggested delay in milliseconds before the next job. 0 if no more jobs. */
  delayMs: number;
}

/** Error classification for retry logic. */
export type ErrorKind = 'retriable' | 'terminal';

/** CWS base URL for fetching extension detail pages. */
const CWS_DETAIL_URL = 'https://chromewebstore.google.com/detail/';

/** CWS base URL for search. */
const CWS_SEARCH_URL = 'https://chromewebstore.google.com/search/';

/** Maximum backoff delay (10 minutes). */
const MAX_BACKOFF_MS = 600_000;

/** Base delay for retry backoff (2 minutes). */
const RETRY_BASE_DELAY_MS = 120_000;

/** Maximum length of response body preview stored in scan logs. */
const SCAN_LOG_PREVIEW_LENGTH = 2000;

/**
 * Chrome's floor for `chrome.alarms` delays, in ms. Mirrors
 * `MIN_ALARM_DELAY_MINUTES` in the scheduler — the two must agree, or the
 * "next request in Ns" countdown the dashboard shows disagrees with when the
 * alarm actually fires.
 */
const MIN_ALARM_DELAY_MS = 30_000;

/** Maximum number of search result pages to fetch per keyword scan. */
const MAX_SEARCH_PAGES = 3;

/**
 * Ceiling on one pagination sleep inside a keyword scan.
 *
 * Pagination is paced by the user's `queueDelayMs`/`queueJitterMs` like every
 * other CWS request (see {@link calculatePaginationDelay}), but unlike the
 * inter-job gap - a `chrome.alarms` delay with nothing running - this one is
 * slept *inside* a job that stays `running` for its whole duration. The
 * scheduler treats a job `running` past its stale window (15 min) as abandoned
 * by a dead worker and re-queues it, which against a live job means the same
 * search executing twice at once. The Settings slider goes to 300s, and jitter
 * on top of that would put a three-page scan (2 sleeps + 3 fetches of up to
 * `FETCH_TIMEOUT_MS`) past that window. At this cap the worst case is
 * 2 x 120s + 3 x 90s = 8.5 min - comfortably inside it - while the default 60s
 * and the 30s minimum pass through untouched.
 */
const MAX_PAGINATION_DELAY_MS = 120_000;

/**
 * How long to sleep between keep-alive pings while waiting inside a job.
 *
 * Chrome terminates an idle MV3 worker after 30s, and a pending `setTimeout`
 * is not activity - only an event or a `chrome.*` API call resets that timer.
 * Comfortably under 30s so a ping always lands before the worker is reclaimed.
 */
const KEEP_ALIVE_INTERVAL_MS = 20_000;

/**
 * Hard ceiling on a single CWS/proxy request.
 *
 * Without one, a bare `fetch` can hang indefinitely — a stalled proxy or a
 * dropped connection whose OS-level timeout is minutes away — and an in-flight
 * fetch keeps the MV3 worker alive, so the job stays `running` with nobody to
 * end it. That breaks the assumption the scheduler's recovery rests on: it
 * treats a job `running` past `STALE_RUNNING_JOB_MS` as abandoned by a dead
 * worker and re-queues it, which against a *live* slow fetch means the same job
 * executing twice at once — duplicate CWS requests and two writers racing on
 * one snapshot row. Bounding the request makes "running for a quarter of an
 * hour" mean what the scheduler assumes it means.
 *
 * Comfortably above a slow CWS response and comfortably below the 15-minute
 * staleness window, even for a keyword scan that fetches three pages.
 */
const FETCH_TIMEOUT_MS = 90_000;

// ---------------------------------------------------------------------------
// CWS Fetch (proxy-aware)
// ---------------------------------------------------------------------------

interface CWSFetchResult {
  html: string;
  cwsStatus: number;
}

/**
 * Fetch a CWS page, routing through the proxy when configured.
 *
 * When `settings.proxyUrl` is set, requests go to the proxy which returns
 * JSON `{ html, status, url, fetchedAt }`. The proxy handles CORS for
 * `chrome-extension://` origins.
 *
 * When no proxy is configured, falls back to direct fetch (works in tests
 * via mocked `fetchPage`, but blocked by Chrome CORS in production).
 */
/**
 * Query parameters for a CWS page fetch. `hl` selects the store locale of a
 * detail page (`?hl=ja` returns the Japanese listing) and is what translation
 * audits use; regular listing scans omit it and get the store default.
 */
interface CWSFetchParams {
  id?: string;
  q?: string;
  token?: string;
  hl?: string;
}

async function fetchCWSPage(
  type: 'detail' | 'search',
  params: CWSFetchParams,
  settings: Settings,
  fetchPage: (url: string) => Promise<Response>
): Promise<CWSFetchResult> {
  if (settings.proxyUrl) {
    const proxyUrl = new URL(`/${type}`, settings.proxyUrl);
    if (params.id) proxyUrl.searchParams.set('id', params.id);
    if (params.q) proxyUrl.searchParams.set('q', params.q);
    if (params.token) proxyUrl.searchParams.set('token', params.token);
    if (params.hl) proxyUrl.searchParams.set('hl', params.hl);
    if (settings.proxyApiKey) proxyUrl.searchParams.set('key', settings.proxyApiKey);

    const response = await fetchPage(proxyUrl.toString());
    if (!response.ok) {
      let errorDetail = response.statusText;
      try {
        const body = await response.json() as { error?: string };
        if (body.error) errorDetail = body.error;
      } catch {
        // Body not JSON - use statusText
      }
      throw new HttpError(response.status, errorDetail);
    }
    const data = await response.json() as { html: string; status: number };
    return { html: data.html, cwsStatus: data.status };
  }

  // Direct fetch fallback (works in tests via mocked fetchPage, blocked by CORS in Chrome)
  const response = await fetchPage(buildDirectUrl(type, params));
  // Only read body for successful responses or 404 (which listing_scan handles gracefully).
  // For other errors, avoid consuming the body — throw immediately.
  if (!response.ok && response.status !== 404) {
    throw new HttpError(response.status, response.statusText);
  }
  return { html: await response.text(), cwsStatus: response.status };
}

// ---------------------------------------------------------------------------
// Scan Logging
// ---------------------------------------------------------------------------

/**
 * Build the URL string that fetchCWSPage will request, for logging purposes.
 */
function buildRequestUrl(
  type: 'detail' | 'search',
  params: CWSFetchParams,
  settings: Settings
): string {
  if (settings.proxyUrl) {
    const proxyUrl = new URL(`/${type}`, settings.proxyUrl);
    if (params.id) proxyUrl.searchParams.set('id', params.id);
    if (params.q) proxyUrl.searchParams.set('q', params.q);
    if (params.token) proxyUrl.searchParams.set('token', params.token);
    if (params.hl) proxyUrl.searchParams.set('hl', params.hl);
    if (settings.proxyApiKey) proxyUrl.searchParams.set('key', '[REDACTED]');
    return proxyUrl.toString();
  }
  return buildDirectUrl(type, params);
}

/** The CWS URL a page would be fetched from without a proxy. */
function buildDirectUrl(type: 'detail' | 'search', params: CWSFetchParams): string {
  const baseUrl = type === 'detail' ? CWS_DETAIL_URL : CWS_SEARCH_URL;
  const path = type === 'detail' ? params.id! : encodeURIComponent(params.q!);
  const query: string[] = [];
  if (params.token) query.push(`token=${encodeURIComponent(params.token)}`);
  if (params.hl) query.push(`hl=${encodeURIComponent(params.hl)}`);
  return query.length > 0 ? `${baseUrl}${path}?${query.join('&')}` : `${baseUrl}${path}`;
}

/**
 * Persist a scan log entry to IndexedDB. Failures are swallowed so logging
 * never breaks the scan pipeline.
 */
async function writeScanLog(log: ScanLog): Promise<void> {
  try {
    await db.saveScanLog(log);
  } catch {
    // Logging must never break the scan pipeline
  }
}

/**
 * Fetch a CWS page with timing & logging. Wraps fetchCWSPage and records
 * request URL, response status, truncated body preview, and duration.
 */
async function fetchCWSPageWithLogging(
  type: 'detail' | 'search',
  params: CWSFetchParams,
  settings: Settings,
  fetchPage: (url: string) => Promise<Response>,
  job: QueueJob,
  httpMethod: string = 'GET',
  pageNumber: number | null = null
): Promise<CWSFetchResult> {
  const requestUrl = buildRequestUrl(type, params, settings);
  const jobDetail = await getJobDescription(job);
  const start = Date.now();

  try {
    const result = await fetchCWSPage(type, params, settings, fetchPage);
    const durationMs = Date.now() - start;
    const level: ScanLogLevel = result.cwsStatus >= 400 ? 'warn' : 'info';

    await writeScanLog({
      timestamp: new Date().toISOString(),
      jobId: job.id ?? null,
      jobType: job.type,
      level,
      requestUrl,
      responseStatus: result.cwsStatus,
      responsePreview: result.html.slice(0, SCAN_LOG_PREVIEW_LENGTH),
      durationMs,
      jobDetail,
      error: null,
      httpMethod,
      pageNumber,
    });

    return result;
  } catch (error) {
    const durationMs = Date.now() - start;
    const errorMessage = error instanceof Error ? error.message : String(error);
    const statusCode = error instanceof HttpError ? error.statusCode : null;

    await writeScanLog({
      timestamp: new Date().toISOString(),
      jobId: job.id ?? null,
      jobType: job.type,
      level: 'error',
      requestUrl,
      responseStatus: statusCode,
      responsePreview: '',
      durationMs,
      jobDetail,
      error: errorMessage,
      httpMethod,
      pageNumber,
    });

    throw error;
  }
}

// ---------------------------------------------------------------------------
// Dependencies (injectable for testing)
// ---------------------------------------------------------------------------

export interface ProcessorDeps {
  fetchPage: (url: string) => Promise<Response>;
  sendMessage: (message: unknown) => void;
  settings: SettingsManager;
  /**
   * Wait inside a running job (pagination pacing). Injectable for tests.
   *
   * `onKeepAlive` fires on each keep-alive tick of the wait, so the caller can
   * report that the job is still alive without knowing how the wait is chunked.
   */
  sleep: (ms: number, onKeepAlive?: () => void) => Promise<void>;
}

/**
 * `fetch` with {@link FETCH_TIMEOUT_MS} enforced via AbortController.
 *
 * The timer is a `setTimeout`, which is allowed here for the same reason
 * `paginationDelay` is: it lives entirely inside one job execution, during
 * which the worker is kept alive by the request itself. It is not scheduling —
 * nothing here has to survive a worker restart.
 */
async function fetchWithTimeout(url: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const defaultDeps: ProcessorDeps = {
  fetchPage: fetchWithTimeout,
  sendMessage: (message: unknown) => {
    try {
      chrome.runtime.sendMessage(message);
    } catch {
      // Dashboard may not be open - silently ignore
    }
  },
  settings: new SettingsManager(),
  sleep: paginationDelay,
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Process the next pending job from the queue.
 *
 * @returns ProcessResult indicating if there are more jobs and suggested delay.
 */
export async function processNextJob(
  deps: ProcessorDeps = defaultDeps
): Promise<ProcessResult> {
  const job = await db.dequeueNext();

  if (job === null) {
    // `dequeueNext` only returns jobs whose `scheduledAt` has arrived, so a null
    // here does NOT mean the queue is empty — every remaining job may simply be
    // sitting in its retry backoff (up to 10 minutes). Reporting that as "no
    // more work" ended the cycle early: the scheduler stamped the slot as done,
    // stopped re-arming the processing alarm, and the backed-off jobs stayed
    // pending forever — which then tripped the "previous cycle still running"
    // guard on every later slot, silently costing every subsequent scan.
    const nextAt = await db.getNextPendingScheduledAt();
    if (nextAt === null) {
      return { hasMore: false, delayMs: 0 };
    }
    return { hasMore: true, delayMs: Math.max(0, nextAt.getTime() - Date.now()) };
  }

  // Read the scan cycle start so stats only count jobs from the current cycle
  // (completed jobs from prior cycles are retained for 7d in the queue table).
  const cycleStartedAtIso = await deps.settings.get('scanCycleStartedAt');
  const cycleStartedAt = cycleStartedAtIso ? new Date(cycleStartedAtIso) : null;

  // Broadcast 'running' phase BEFORE executing so the UI reflects liveness
  // during the multi-second CWS fetch (not just after completion).
  try {
    const preStats = await db.getQueueStats(cycleStartedAt);
    const runningMessage: ScanProgressMessage = {
      type: 'SCAN_PROGRESS',
      completed: preStats.completed,
      // dequeueNext() has already set this job to 'running', so it's counted here.
      total: preStats.completed + preStats.pending + preStats.running,
      currentJob: await getJobDescription(job),
      phase: 'running',
    };
    deps.sendMessage(runningMessage);
  } catch {
    // Broadcast failures must never block the scan pipeline.
  }

  try {
    await executeJob(job, deps);
    await db.updateJobStatus(job.id!, 'completed');

    // Send progress message
    const stats = await db.getQueueStats(cycleStartedAt);
    const delayMs = await calculateNormalDelay(deps.settings);
    const hasPending = (await db.getPendingCount()) > 0;

    const progressMessage: ScanProgressMessage = {
      type: 'SCAN_PROGRESS',
      completed: stats.completed,
      total: stats.completed + stats.pending + stats.running,
      currentJob: await getJobDescription(job),
      nextProcessingAt: hasPending
        ? new Date(Date.now() + Math.max(delayMs, MIN_ALARM_DELAY_MS)).toISOString()
        : undefined,
      phase: hasPending ? 'waiting' : 'completing',
    };
    deps.sendMessage(progressMessage);

    return { hasMore: hasPending, delayMs };
  } catch (error) {
    return handleJobError(job, error, deps);
  }
}

// ---------------------------------------------------------------------------
// Job Execution
// ---------------------------------------------------------------------------

async function executeJob(
  job: QueueJob,
  deps: ProcessorDeps
): Promise<void> {
  switch (job.type) {
    case 'listing_scan':
      await processListingScan(job, deps);
      break;
    case 'keyword_scan':
      await processKeywordScan(job, deps);
      break;
    case 'autocomplete_scan':
      await processAutocompleteScan(job, deps);
      break;
    case 'review_scan':
      await processReviewScan(job, deps);
      break;
    case 'translation_audit':
      await processTranslationAudit(job, deps);
      break;
    default:
      throw new Error(`Unsupported job type: ${job.type}`);
  }
}

/**
 * The scan slot a job belongs to. Jobs queued before slots existed have none,
 * and the single daily scan they came from is slot 0.
 */
function jobSlot(job: QueueJob): number {
  return job.slot ?? 0;
}

/**
 * The date a job's snapshots should be recorded under.
 *
 * Prefers the date the cycle was built for, so a long cycle that runs past
 * local midnight still writes all its snapshots against one day instead of
 * splitting across two. Falls back to the execution-time date for legacy jobs.
 */
function jobDate(job: QueueJob): string {
  return job.cycleDate ?? today();
}

/**
 * Process a listing_scan job:
 * 1. Fetch CWS detail page
 * 2. Parse with listing parser
 * 3. Calculate permission risk score
 * 4. Save listing snapshot
 * 5. Compare with previous snapshot, create events if changes detected
 * 6. Update extension metadata
 */
async function processListingScan(
  job: QueueJob,
  deps: ProcessorDeps
): Promise<void> {
  const payload = job.payload as ListingScanPayload;
  const { extensionId } = payload;

  const settings = await deps.settings.getWithDefaults();
  const parser = getListingParser(settings.parserVersion);

  const { html, cwsStatus } = await fetchCWSPageWithLogging(
    'detail', { id: extensionId }, settings, deps.fetchPage, job
  );

  if (cwsStatus === 404) {
    // Extension removed from CWS - mark as removed, job completes successfully
    await markExtensionRemoved(extensionId);
    return;
  }
  if (cwsStatus >= 400) {
    throw new HttpError(cwsStatus, `CWS returned HTTP ${cwsStatus}`);
  }

  const listingData = parser.parse(html);

  // Calculate permission risk score
  const permissionRiskScore = calculatePermissionRiskScore(
    listingData.permissions,
    listingData.hostPermissions
  );

  // Build snapshot
  const dateStr = jobDate(job);
  const snapshot: ListingSnapshot = {
    ...mapListingDataToSnapshot(listingData, extensionId, dateStr, permissionRiskScore),
    slot: jobSlot(job),
  };

  // Get previous snapshot for event detection. Read before saving, since
  // saveListingSnapshot replaces this slot's row. getLatestListingSnapshot
  // already breaks same-date ties by scannedAt, so with several scans a day
  // this is the previous *sample*, which is what narrows the window.
  const previousSnapshot = await db.getLatestListingSnapshot(extensionId);

  // Save snapshot
  await db.saveListingSnapshot(snapshot);

  // Detect and save events
  const events = detectChanges(previousSnapshot ?? null, snapshot);
  for (const event of events) {
    const stamped: EventRecord = { ...event, slot: snapshot.slot ?? 0 };
    const savedId = await db.saveEvent(stamped);
    deps.sendMessage({
      type: 'NEW_EVENT',
      event: { ...stamped, id: savedId },
    });
  }

  // Update extension metadata
  await updateExtensionMetadata(extensionId, listingData);

  // Fetch the new reviews when the count moved (see queueReviewFollowUp).
  await queueReviewFollowUp(job, extensionId, previousSnapshot ?? null, snapshot);
}

/**
 * Queue a `review_scan` when a listing scan shows the review count has moved.
 *
 * Scheduled review scans only run on the day's first slot: they are the most
 * expensive job type and re-fetching the whole review list every slot would
 * multiply request volume for nothing. But the listing scan that runs on
 * *every* slot already reports the review count for free, so a later slot can
 * check that number and pull the reviews only when there is something new to
 * pull. Without this, a review left at 11:00 was not captured until the next
 * day's first slot.
 *
 * Deliberately conservative:
 * - Slot 0 already scans reviews as part of the cycle — skip.
 * - Needs a previous sample to compare against, and only a *rise* counts.
 *   A falling count means a review was deleted; there is nothing new to fetch
 *   and the next scheduled scan reconciles it.
 * - Never queues a second scan when one is already pending or running for this
 *   extension, so a run of slots each adding a review cannot pile up.
 */
async function queueReviewFollowUp(
  job: QueueJob,
  extensionId: string,
  previousSnapshot: ListingSnapshot | null,
  snapshot: ListingSnapshot
): Promise<void> {
  if (jobSlot(job) === 0) return;
  if (!previousSnapshot) return;
  if (snapshot.reviewCount <= previousSnapshot.reviewCount) return;

  try {
    const queued = await db.queue
      .where('status')
      .anyOf('pending', 'running')
      .toArray();
    const alreadyQueued = queued.some(
      (j) =>
        j.type === 'review_scan' &&
        (j.payload as ReviewScanPayload).extensionId === extensionId
    );
    if (alreadyQueued) return;

    const [followUp] = buildReviewScanJobs([extensionId], {
      slot: jobSlot(job),
      cycleDate: jobDate(job),
    });
    if (!followUp) return;
    await db.enqueueJobs([followUp]);
  } catch (error) {
    // A follow-up is an optimisation, never a reason to fail the listing scan.
    console.warn('[CWS Tracker] Failed to queue review follow-up:', error);
  }
}

/**
 * Process a keyword_scan job:
 * 1. Fetch CWS search pages (up to MAX_SEARCH_PAGES for coverage of top 30)
 * 2. Parse search results, merging across pages
 * 3. For each tracked extension in the project, record rank position
 * 4. Save all rank snapshots in a single transaction
 *
 * Pagination is best-effort: if page 1 succeeds but page 2+ fails, the
 * results from earlier pages are still saved. Extensions not found on
 * scanned pages get position: null ("30+").
 */
async function processKeywordScan(
  job: QueueJob,
  deps: ProcessorDeps
): Promise<void> {
  const payload = job.payload as KeywordScanPayload;
  const { keywordId, keyword } = payload;

  const settings = await deps.settings.getWithDefaults();
  const parser = getSearchParser(settings.parserVersion);

  // Find the keyword record to get its projectId
  const keywordRecord = await db.keywords.get(keywordId);
  if (!keywordRecord) {
    throw new Error(`Keyword ${keywordId} not found in database`);
  }

  // Get the project to find all tracked extensions
  const project = await db.getProject(keywordRecord.projectId);
  if (!project) {
    throw new Error(`Project ${keywordRecord.projectId} not found in database`);
  }

  // All tracked extension IDs for this project
  const trackedExtIds = [project.ownExtensionId, ...project.competitorIds];
  const dateStr = jobDate(job);
  const slot = jobSlot(job);

  // Fetch search results with pagination (up to MAX_SEARCH_PAGES pages).
  // Page 1 must succeed (errors propagate). Pages 2+ are best-effort:
  // failures are logged but partial results from earlier pages are saved.
  const allResults: SearchResultEntry[] = [];
  let nextToken: string | null = null;
  let totalCount = 0;

  for (let page = 0; page < MAX_SEARCH_PAGES; page++) {
    // Pace pagination like any other CWS request: the configured delay with
    // jitter, never a flat gap, and never before page 1. The wait happens while
    // the job is `running`, so it has to keep reporting in — otherwise the
    // watchdog reads the silence as a dead worker and re-queues the job on top
    // of the one still executing it.
    if (page > 0) {
      await deps.sleep(calculatePaginationDelay(settings), () => {
        if (job.id !== undefined) void db.touchJobHeartbeat(job.id);
      });
    }

    const params: { q: string; token?: string } = { q: keyword };
    if (nextToken) {
      params.token = nextToken;
    }

    let html: string;
    let cwsStatus: number;

    try {
      const result = await fetchCWSPageWithLogging(
        'search', params, settings, deps.fetchPage, job,
        'GET', page + 1
      );
      html = result.html;
      cwsStatus = result.cwsStatus;
    } catch (error) {
      // Page 1 failure: propagate (no partial data to save)
      if (page === 0) throw error;
      // Page 2+ failure: log and stop pagination, save what we have
      const errMsg = error instanceof Error ? error.message : String(error);
      await writeScanLog({
        timestamp: new Date().toISOString(),
        jobId: job.id ?? null,
        jobType: job.type,
        level: 'warn',
        requestUrl: buildRequestUrl('search', params, settings),
        responseStatus: null,
        responsePreview: '',
        durationMs: 0,
        jobDetail: `Page ${page + 1} fetch failed for "${keyword}": ${errMsg}`,
        error: errMsg,
        httpMethod: 'GET',
        pageNumber: page + 1,
        kind: 'summary',
      });
      break;
    }

    if (cwsStatus >= 400) {
      // Page 1 HTTP error: propagate (no partial data to save)
      if (page === 0) {
        throw new HttpError(cwsStatus, `CWS returned HTTP ${cwsStatus}`);
      }
      // Page 2+ HTTP error: log and stop pagination, save what we have
      await writeScanLog({
        timestamp: new Date().toISOString(),
        jobId: job.id ?? null,
        jobType: job.type,
        level: 'warn',
        requestUrl: buildRequestUrl('search', params, settings),
        responseStatus: cwsStatus,
        responsePreview: html.slice(0, SCAN_LOG_PREVIEW_LENGTH),
        durationMs: 0,
        jobDetail: `Page ${page + 1} HTTP ${cwsStatus} for "${keyword}"`,
        error: `CWS returned HTTP ${cwsStatus}`,
        httpMethod: 'GET',
        pageNumber: page + 1,
        kind: 'summary',
      });
      break;
    }

    let searchData: SearchData;
    try {
      searchData = parser.parse(html);
    } catch (error) {
      // Page 1 parse failure: propagate
      if (page === 0) throw error;
      // Page 2+ parse failure: log and stop pagination, save what we have
      const errMsg = error instanceof Error ? error.message : String(error);
      await writeScanLog({
        timestamp: new Date().toISOString(),
        jobId: job.id ?? null,
        jobType: job.type,
        level: 'warn',
        requestUrl: buildRequestUrl('search', params, settings),
        responseStatus: cwsStatus,
        responsePreview: html.slice(0, SCAN_LOG_PREVIEW_LENGTH),
        durationMs: 0,
        jobDetail: `Page ${page + 1} parse failed for "${keyword}": ${errMsg}`,
        error: errMsg,
        httpMethod: 'GET',
        pageNumber: page + 1,
        kind: 'summary',
      });
      break;
    }

    // Adjust positions: offset by number of results from previous pages
    const positionOffset = allResults.length;
    for (const result of searchData.results) {
      allResults.push({
        ...result,
        position: positionOffset + result.position,
      });
    }

    // Capture totalCount from page 1 only (CWS may report different values
    // on subsequent pages, but the first page's count is canonical)
    if (page === 0) {
      totalCount = searchData.totalCount;
    }
    nextToken = searchData.nextPageToken;

    // Stop early if all tracked extensions found or no more pages
    const foundExtIds = new Set(allResults.map((r) => r.extensionId));
    const allFound = trackedExtIds.every((id) => foundExtIds.has(id));
    const trackedFound = trackedExtIds.filter((id) => foundExtIds.has(id));

    // Log per-page diagnostics
    const stopReason = allFound ? 'all_tracked_found' : !nextToken ? 'no_more_pages' : null;
    await writeScanLog({
      timestamp: new Date().toISOString(),
      jobId: job.id ?? null,
      jobType: job.type,
      level: 'info',
      requestUrl: buildRequestUrl('search', params, settings),
      responseStatus: cwsStatus,
      responsePreview: '',
      durationMs: 0,
      jobDetail: `Page ${page + 1} for "${keyword}": ${searchData.results.length} results, ` +
        `${trackedFound.length}/${trackedExtIds.length} tracked found` +
        (stopReason ? `, stopping: ${stopReason}` : ', continuing'),
      error: null,
      httpMethod: 'GET',
      pageNumber: page + 1,
      kind: 'summary',
    });

    if (allFound || !nextToken) {
      break;
    }
  }

  // Build rank snapshots for each tracked extension
  const rankSnapshots: RankSnapshot[] = trackedExtIds.map((extensionId) => {
    const searchEntry = allResults.find((r) => r.extensionId === extensionId);
    return {
      keywordId,
      extensionId,
      date: dateStr,
      slot,
      position: searchEntry ? searchEntry.position : null,
      totalResults: totalCount,
      scannedAt: new Date(),
    };
  });

  // Save all rank snapshots atomically
  await db.saveRankSnapshots(rankSnapshots);

  // Detect rank changes and create events (must not fail the scan)
  try {
    await detectRankChanges(rankSnapshots, keyword, project.ownExtensionId, deps);
  } catch {
    // Rank change detection is supplementary — never fail the scan pipeline
  }
}

/**
 * Compare new rank snapshots with previous ones and create rank_change events
 * for any position changes.
 */
export async function detectRankChanges(
  snapshots: RankSnapshot[],
  keyword: string,
  ownExtensionId: string,
  deps: ProcessorDeps
): Promise<void> {
  // Delete any existing rank_change events for these extensions on today's date
  // to prevent duplicates when the same slot is re-run. Scoped by slot and
  // keyword id rather than by matching the note text: with several scans a day
  // a date can legitimately hold several rank changes for one keyword, and only
  // the ones this slot wrote should be replaced.
  const dateStr = snapshots[0]?.date;
  const slot = snapshots[0]?.slot ?? 0;
  if (dateStr) {
    for (const snap of snapshots) {
      const existingEvents = await db.events
        .where('[extensionId+date]')
        .equals([snap.extensionId, dateStr])
        .toArray();
      const rankEventIds = existingEvents
        .filter(
          (e) =>
            e.type === 'rank_change' &&
            (e.slot ?? 0) === slot &&
            // Legacy events predate keywordId; fall back to the note match so
            // an upgrade still cleans up what it wrote before.
            (e.keywordId !== undefined
              ? e.keywordId === snap.keywordId
              : e.note.includes(`for "${keyword}"`))
        )
        .map((e) => e.id)
        .filter((id): id is number => id !== undefined);
      if (rankEventIds.length > 0) {
        await db.events.bulkDelete(rankEventIds);
      }
    }
  }

  for (const snap of snapshots) {
    // The last snapshot on an EARLIER DATE. This is what the drop debounce keys
    // on, deliberately: "two consecutive nulls confirm a drop" has to keep
    // meaning two consecutive days. Keying it on samples instead would make
    // scansPerDay: 4 confirm a drop four times as fast, silently changing what
    // an "Out" means whenever the user changes an unrelated setting.
    const prevDay = await db.rank_snapshots
      .where('[keywordId+extensionId+date]')
      .between(
        [snap.keywordId, snap.extensionId, ''],
        [snap.keywordId, snap.extensionId, snap.date],
        true,
        false // exclude current date
      )
      .last();

    // Every sample of this pair today (including `snap` itself).
    const sameDayRows = await db.rank_snapshots
      .where('[keywordId+extensionId+date]')
      .equals([snap.keywordId, snap.extensionId, snap.date])
      .toArray();

    // A null whose nearest lower slot today is also null changes nothing: that
    // sample already reported the drop (or deliberately held it back), and the
    // day-level verdict is the same for every slot. Keyed on slot order, NOT on
    // scannedAt: re-running slot 0 after slot 1 gives it a later scannedAt, so a
    // time-based "earlier sample" would see slot 1's null, skip, and leave the
    // slot's just-deleted event unreplaced. Nearest lower slot, not any lower
    // slot: null / #4 / null is a genuine new drop at slot 2.
    if (snap.position === null) {
      const nearestLower = sameDayRows
        .filter((r) => (r.slot ?? 0) < (snap.slot ?? 0))
        .sort((a, b) => (b.slot ?? 0) - (a.slot ?? 0))[0];
      if (nearestLower && nearestLower.position === null) continue;
    }

    // Earlier samples from today, if any. Only non-empty when scanning more
    // than once a day. `snap` itself is already saved, so exclude it by time.
    const sameDayEarlier = sameDayRows
      .filter((r) => r.scannedAt.getTime() < snap.scannedAt.getTime())
      .sort((a, b) => a.scannedAt.getTime() - b.scannedAt.getTime());

    // The immediately preceding *sample*: today's previous scan if there was
    // one, otherwise the previous day's. This is what the position is compared
    // against, so an intraday move is reported when it happens rather than
    // being invisible until tomorrow.
    const immediatePrev: RankSnapshot | undefined =
      sameDayEarlier.length > 0 ? sameDayEarlier[sameDayEarlier.length - 1] : prevDay;

    // If the immediate prev is `position: null` (extension was scanned but
    // not found — typical for partial-scan gap days), look further
    // back through the past lookback window for a non-null position. This
    // suppresses spurious "entered top 30" events when the same ext was
    // ranked just two days ago.
    let previous = immediatePrev;
    if (immediatePrev && immediatePrev.position === null) {
      const lowerBoundDate = (() => {
        const d = new Date(snap.date + 'T00:00:00Z');
        d.setUTCDate(d.getUTCDate() - RANK_NULL_LOOKBACK_DAYS);
        return d.toISOString().slice(0, 10);
      })();
      const lookbackWindow = await db.rank_snapshots
        .where('[keywordId+extensionId+date]')
        .between(
          [snap.keywordId, snap.extensionId, lowerBoundDate],
          [snap.keywordId, snap.extensionId, snap.date],
          true,
          true // include today, so earlier same-day samples are visible
        )
        .toArray();
      // Date first, then time within the date — otherwise same-day samples land
      // in insertion order and the reverse scan picks an arbitrary one.
      lookbackWindow.sort(
        (a, b) =>
          a.date.localeCompare(b.date) || a.scannedAt.getTime() - b.scannedAt.getTime()
      );
      previous = findEffectivePrevious(
        lookbackWindow,
        immediatePrev,
        snap.date,
        RANK_NULL_LOOKBACK_DAYS,
        snap.scannedAt
      );
    }

    if (!previous) continue; // No prior data to compare

    // Skip if position unchanged
    if (previous.position === snap.position) continue;

    // Debounce volatile single-scan drops: CWS rankings fluctuate, so a
    // borderline extension can fall off the captured top-30 for a single scan.
    // Suppress the "dropped out of top 30" event until a 2nd consecutive null
    // confirms the drop (mirrors the entering-side lookback). The provisional
    // null is still recorded as a snapshot and surfaces as an "unstable" hint
    // in the UI loaders.
    //
    // A null that continues an already-confirmed streak is 'ongoing': the drop
    // was reported on an earlier day, and the lookback above keeps finding the
    // old ranked position for up to RANK_NULL_LOOKBACK_DAYS, so without this the
    // same "dropped out" event was re-emitted every day. Telling the 2nd null
    // from the 3rd needs the day before prevDay.
    //
    // Only look that far back when the sample-level immediate previous is null
    // too. If it is a ranked sample from earlier today the extension recovered
    // and this null starts a NEW streak, which must report again.
    let olderDayPosition: number | null | undefined;
    if (prevDay?.position === null && immediatePrev?.position === null) {
      const olderDay = await db.rank_snapshots
        .where('[keywordId+extensionId+date]')
        .between(
          [snap.keywordId, snap.extensionId, ''],
          [snap.keywordId, snap.extensionId, prevDay.date],
          true,
          false // strictly before prevDay's date
        )
        .last();
      olderDayPosition = olderDay?.position;
    }
    const dropState = classifyDrop(
      snap.position,
      prevDay?.position,
      previous.position,
      olderDayPosition
    );
    if (dropState === 'provisional' || dropState === 'ongoing') {
      continue;
    }

    const formatPos = (p: number | null): string => p === null ? '30+' : `#${p}`;
    const isOwn = snap.extensionId === ownExtensionId;

    // Get extension name for a readable note
    const ext = await db.getExtension(snap.extensionId);
    const extName = ext?.name || snap.extensionId.slice(0, 8) + '...';

    let note: string;
    if (previous.position !== null && snap.position !== null) {
      const delta = previous.position - snap.position;
      const direction = delta > 0 ? 'improved' : 'dropped';
      note = `${isOwn ? '' : '[Competitor] '}${extName} ${direction} from ${formatPos(previous.position)} to ${formatPos(snap.position)} for "${keyword}"`;
    } else if (previous.position === null && snap.position !== null) {
      note = `${isOwn ? '' : '[Competitor] '}${extName} entered top 30 at ${formatPos(snap.position)} for "${keyword}"`;
    } else {
      note = `${isOwn ? '' : '[Competitor] '}${extName} dropped out of top 30 for "${keyword}"`;
    }

    const event: EventRecord = {
      extensionId: snap.extensionId,
      date: snap.date,
      type: 'rank_change',
      field: 'position',
      oldValue: String(previous.position ?? 'null'),
      newValue: String(snap.position ?? 'null'),
      note,
      detectedAt: new Date(),
      slot: snap.slot ?? 0,
      keywordId: snap.keywordId,
      // Bound the change by the two observations it was derived from. Uses the
      // *effective* previous, not immediatePrev: when the comparison reached
      // back across gap days the window is genuinely that wide, and saying so
      // is the point.
      lastSeenOldAt: previous.scannedAt,
      firstSeenNewAt: snap.scannedAt,
    };

    try {
      const savedId = await db.saveEvent(event);
      deps.sendMessage({
        type: 'NEW_EVENT',
        event: { ...event, id: savedId },
      });
    } catch {
      // Event saving should not break the scan pipeline
    }
  }
}

/**
 * Process an autocomplete_scan job:
 * 1. Fetch CWS autocomplete suggestions via proxy
 * 2. Parse response with autocomplete parser
 * 3. For each tracked extension that appears, record autocomplete position
 * 4. Save text suggestions for keyword discovery
 */
async function processAutocompleteScan(
  job: QueueJob,
  deps: ProcessorDeps
): Promise<void> {
  const payload = job.payload as AutocompleteScanPayload;
  const { keywordId, keyword } = payload;

  const settings = await deps.settings.getWithDefaults();

  // Find the keyword record to get its projectId
  const keywordRecord = await db.keywords.get(keywordId);
  if (!keywordRecord) {
    throw new Error(`Keyword ${keywordId} not found in database`);
  }

  // Get the project to find all tracked extensions
  const project = await db.getProject(keywordRecord.projectId);
  if (!project) {
    throw new Error(`Project ${keywordRecord.projectId} not found in database`);
  }

  const trackedExtIds = new Set([project.ownExtensionId, ...project.competitorIds]);
  const dateStr = jobDate(job);
  const slot = jobSlot(job);

  // Fetch autocomplete data
  const data = await fetchAutocompleteWithLogging(
    keyword, settings, deps.fetchPage, job
  );

  // Parse response
  const parser = getAutocompleteParser();
  const autocompleteData = parser.parse(data);

  // Build autocomplete snapshots for tracked extensions that appear
  const snapshots: AutocompleteSnapshot[] = [];
  const textSuggestions: string[] = [];
  const foundExtIds = new Set<string>();

  for (const suggestion of autocompleteData.suggestions) {
    if (suggestion.type === 'extension' && trackedExtIds.has(suggestion.extensionId)) {
      foundExtIds.add(suggestion.extensionId);
      snapshots.push({
        keywordId,
        extensionId: suggestion.extensionId,
        date: dateStr,
        slot,
        position: suggestion.position,
        suggestedName: suggestion.name,
        scannedAt: new Date(),
      });
    }
    if (suggestion.type === 'text') {
      textSuggestions.push(suggestion.text);
    }
  }

  // Save "not found" snapshots for tracked extensions NOT in AC results
  for (const extId of trackedExtIds) {
    if (!foundExtIds.has(extId)) {
      snapshots.push({
        keywordId,
        extensionId: extId,
        date: dateStr,
        slot,
        position: null,
        suggestedName: null,
        scannedAt: new Date(),
      });
    }
  }

  // Save autocomplete snapshots (position tracking for all tracked extensions)
  await db.saveAutocompleteSnapshots(snapshots);

  // Save text suggestions (keyword discovery)
  if (textSuggestions.length > 0) {
    await db.saveAutocompleteSuggestions({
      keywordId,
      date: dateStr,
      slot,
      suggestions: textSuggestions,
      scannedAt: new Date(),
    });
  }
}

/**
 * Fetch autocomplete data from the proxy, with logging.
 */
async function fetchAutocompleteWithLogging(
  keyword: string,
  settings: Settings,
  fetchPage: (url: string) => Promise<Response>,
  job: QueueJob
): Promise<string> {
  if (!settings.proxyUrl) {
    throw new Error('Autocomplete scan requires a proxy URL to be configured');
  }

  const proxyUrl = new URL('/autocomplete', settings.proxyUrl);
  proxyUrl.searchParams.set('q', keyword);
  if (settings.proxyApiKey) proxyUrl.searchParams.set('key', settings.proxyApiKey);

  // Build a redacted URL for logging (reconstruct rather than string-replace)
  const logUrl = new URL(proxyUrl.toString());
  if (settings.proxyApiKey) logUrl.searchParams.set('key', '[REDACTED]');
  const requestUrl = logUrl.toString();
  const jobDetail = await getJobDescription(job);
  const start = Date.now();

  try {
    const response = await fetchPage(proxyUrl.toString());
    const durationMs = Date.now() - start;

    if (!response.ok) {
      let errorDetail = response.statusText;
      try {
        const body = await response.json() as { error?: string };
        if (body.error) errorDetail = body.error;
      } catch {
        // Body not JSON - use statusText
      }

      await writeScanLog({
        timestamp: new Date().toISOString(),
        jobId: job.id ?? null,
        jobType: job.type,
        level: 'error',
        requestUrl,
        responseStatus: response.status,
        responsePreview: '',
        durationMs,
        jobDetail,
        error: errorDetail,
        httpMethod: 'GET',
      });

      throw new HttpError(response.status, errorDetail);
    }

    const responseData = await response.json() as { data: string };

    await writeScanLog({
      timestamp: new Date().toISOString(),
      jobId: job.id ?? null,
      jobType: job.type,
      level: 'info',
      requestUrl,
      responseStatus: 200,
      responsePreview: responseData.data.slice(0, SCAN_LOG_PREVIEW_LENGTH),
      durationMs,
      jobDetail,
      error: null,
      httpMethod: 'GET',
    });

    return responseData.data;
  } catch (error) {
    if (error instanceof HttpError) throw error;

    const durationMs = Date.now() - start;
    const errorMessage = error instanceof Error ? error.message : String(error);

    await writeScanLog({
      timestamp: new Date().toISOString(),
      jobId: job.id ?? null,
      jobType: job.type,
      level: 'error',
      requestUrl,
      responseStatus: null,
      responsePreview: '',
      durationMs,
      jobDetail,
      error: errorMessage,
      httpMethod: 'GET',
    });

    throw error;
  }
}

/**
 * Process a review_scan job:
 * 1. Fetch up to `reviewFetchLimit` newest reviews via the proxy /reviews endpoint.
 *    CWS returns the whole page in a single RPC call, so no pagination loop is needed.
 * 2. Parse with the reviews parser.
 * 3. Upsert reviews (change-detecting) into the reviews table.
 * 4. Emit events for new / edited / newly-replied reviews.
 */
async function processReviewScan(
  job: QueueJob,
  deps: ProcessorDeps
): Promise<void> {
  const payload = job.payload as ReviewScanPayload;
  const { extensionId } = payload;

  const settings = await deps.settings.getWithDefaults();

  const raw = await fetchReviewsWithLogging(extensionId, settings.reviewFetchLimit, settings, deps.fetchPage, job);

  const parser = getReviewsParser();
  const parsed = parser.parse(raw);

  const now = new Date();
  const rows: Review[] = parsed.reviews.map((p) => mapParsedReviewToRow(p, extensionId, now));

  // Read before saveReviews — it refreshes lastSeenAt on every row it sees.
  // This is the lower bound of the window for any event emitted below.
  const previousScanAt = await db.getLastReviewScanAt(extensionId);

  // Read before saveReviews so "stored but not in this scan" is unambiguous.
  const storedBefore = await db.getReviews(extensionId);

  const changes = await db.saveReviews(rows);

  // Stored reviews that this scan should have seen but did not were removed
  // from CWS (the reviewer deleted them, or CWS moderated them). Keep the rows;
  // mark them so the UI can show what disappeared. Never fails the scan.
  let removed: Review[] = [];
  try {
    removed = findRemovedReviews({
      stored: storedBefore,
      fetched: rows,
      limit: settings.reviewFetchLimit,
      moreAvailable: parsed.nextToken !== null,
    });
    await db.markReviewsRemoved(removed.map((r) => r.reviewId), now);
  } catch {
    removed = [];
  }

  // Persist the CWS-reported text-review count so the UI can compute the exact
  // text-vs-empty split even when the captured corpus is capped. Best-effort.
  if (parsed.textReviewCount !== null) {
    try {
      const ext = await db.getExtension(extensionId);
      if (ext) {
        await db.saveExtension({ ...ext, reviewTextCount: parsed.textReviewCount });
      }
    } catch {
      // Metadata update is supplementary — swallow.
    }
  }

  // Emit events for detected changes. Must never fail the scan pipeline.
  try {
    await emitReviewEvents(rows, changes, deps, job, previousScanAt, removed, now);
  } catch {
    // Event creation is supplementary — swallow.
  }
}

/**
 * Process a translation_audit job (PRD 5.3.6):
 * 1. Fetch the CWS detail page for one locale (`?hl=<locale>`). The page has
 *    the same structure in every locale, so the regular listing parser reads it.
 * 2. Save the localized title / short / full description as a
 *    TranslationSnapshot for the audit date (upsert per extension+date+locale).
 * 3. Re-run the manipulation detectors over every locale captured so far for
 *    this extension and date - most tricks are judged relative to the English
 *    baseline and to the other locales, so flags are recomputed as each locale
 *    lands rather than fixed at write time.
 */
async function processTranslationAudit(
  job: QueueJob,
  deps: ProcessorDeps
): Promise<void> {
  const payload = job.payload as TranslationAuditPayload;
  const { extensionId, locale } = payload;

  const settings = await deps.settings.getWithDefaults();
  const parser = getListingParser(settings.parserVersion);

  const { html, cwsStatus } = await fetchCWSPageWithLogging(
    'detail', { id: extensionId, hl: locale }, settings, deps.fetchPage, job
  );

  if (cwsStatus === 404) {
    // Extension removed from CWS - same handling as a listing scan.
    await markExtensionRemoved(extensionId);
    return;
  }
  if (cwsStatus >= 400) {
    throw new HttpError(cwsStatus, `CWS returned HTTP ${cwsStatus}`);
  }

  const data = parser.parse(html);
  const dateStr = jobDate(job);
  const snapshot: TranslationSnapshot = {
    extensionId,
    locale,
    date: dateStr,
    title: data.name,
    shortDescription: data.shortDescription,
    fullDescription: data.fullDescription,
    descriptionLength: data.fullDescription.length,
    detectedLanguage: detectLanguage(`${data.name}\n${data.shortDescription}\n${data.fullDescription}`),
    manipulationFlags: emptyManipulationFlags(),
    scannedAt: new Date(),
    // The page reports the locales the extension ships. A locale outside that
    // list is served the default listing - not a translation, so not audited.
    isLocalized: isLocaleSupported(locale, data.availableLocales),
  };

  await db.saveTranslationSnapshot(snapshot);
  await recomputeTranslationFlags(extensionId, dateStr);
}

/**
 * Recompute manipulation flags for every locale snapshot of an extension on
 * one audit date and write them back.
 *
 * Baseline: the `en` locale snapshot when captured, else the latest regular
 * listing snapshot (the store-default page, English for the proxy's region).
 * With no baseline at all, only the standalone detectors run.
 *
 * Competitor names come from the other extensions tracked alongside this one
 * in any project. Names equal to, or contained in, the audited extension's own
 * name are excluded - "AdBlock" would otherwise be "found" in every listing of
 * "AdBlock Plus".
 *
 * Locales the extension does not ship (`isLocalized === false`) carry the
 * default listing rather than a translation; they are excluded from the
 * analysis (and from the cross-locale length median) and keep empty flags.
 */
export async function recomputeTranslationFlags(extensionId: string, date: string): Promise<void> {
  const all = await db.getTranslationSnapshots(extensionId, date);
  if (all.length === 0) return;

  const snapshots = all.filter((s) => s.isLocalized !== false);
  for (const s of all) {
    if (s.isLocalized === false && s.id !== undefined) {
      await db.updateTranslationFlags(s.id, emptyManipulationFlags());
    }
  }
  if (snapshots.length === 0) return;

  const english = snapshots.find((s) => baseLanguage(s.locale) === 'en');
  let baseline: { title: string; shortDescription: string; fullDescription: string } | null = english
    ? { title: english.title, shortDescription: english.shortDescription, fullDescription: english.fullDescription }
    : null;
  if (!baseline) {
    const listing = await db.getLatestListingSnapshot(extensionId);
    if (listing) {
      baseline = {
        title: listing.title,
        shortDescription: listing.shortDescription,
        fullDescription: listing.fullDescription,
      };
    }
  }

  const competitorNames = await competitorNamesFor(extensionId);

  const flagsByLocale = analyzeLocaleSet({
    baseline,
    locales: snapshots.map((s) => ({
      locale: s.locale,
      title: s.title,
      shortDescription: s.shortDescription,
      fullDescription: s.fullDescription,
    })),
    competitorNames,
  });

  for (const s of snapshots) {
    const flags = flagsByLocale.get(s.locale);
    if (flags && s.id !== undefined) {
      await db.updateTranslationFlags(s.id, flags);
    }
  }
}

/** Names of the other extensions tracked in the same project(s) as `extensionId`. */
async function competitorNamesFor(extensionId: string): Promise<string[]> {
  const own = await db.getExtension(extensionId);
  const ownName = (own?.name ?? '').trim().toLowerCase();

  const projects = await db.getAllProjects();
  const otherIds = new Set<string>();
  for (const p of projects) {
    const tracked = [p.ownExtensionId, ...p.competitorIds];
    if (!tracked.includes(extensionId)) continue;
    for (const id of tracked) if (id !== extensionId) otherIds.add(id);
  }

  const names: string[] = [];
  for (const id of otherIds) {
    const ext = await db.getExtension(id);
    const name = (ext?.name ?? '').trim();
    if (name.length < 3) continue;
    const lower = name.toLowerCase();
    if (ownName.length > 0 && (lower === ownName || ownName.includes(lower))) continue;
    names.push(name);
  }
  return names;
}

/**
 * Map a parsed review to a stored Review row. `contentHash` is left blank here;
 * `db.saveReviews` computes and sets it authoritatively.
 */
function mapParsedReviewToRow(p: ParsedReview, extensionId: string, now: Date): Review {
  return {
    reviewId: p.reviewId,
    extensionId: p.extensionId || extensionId,
    reviewerName: p.reviewerName,
    reviewerAvatar: p.reviewerAvatar,
    rating: p.rating,
    text: p.text,
    postedDate: epochToDateString(p.postedAtEpoch),
    updatedDate: epochToDateString(p.updatedAtEpoch),
    postedAtEpoch: p.postedAtEpoch,
    updatedAtEpoch: p.updatedAtEpoch,
    helpfulCount: p.helpfulCount,
    devReplyAuthor: p.devReply?.author ?? null,
    devReplyText: p.devReply?.text ?? null,
    devReplyDate: p.devReply ? epochToDateString(p.devReply.atEpoch) : null,
    hasText: p.text.trim().length > 0,
    versionReviewed: p.versionReviewed,
    language: p.language,
    contentHash: '',
    firstSeenAt: now,
    lastSeenAt: now,
    lastChangedAt: null,
    isDeleted: false,
  };
}

/** Build and persist EventRecords for new / edited / newly-replied reviews. */
async function emitReviewEvents(
  rows: Review[],
  changes: { new: string[]; edited: string[]; replied: string[] },
  deps: ProcessorDeps,
  job: QueueJob,
  previousScanAt?: Date,
  removed: Review[] = [],
  scannedAt: Date = new Date()
): Promise<void> {
  const byId = new Map(rows.map((r) => [r.reviewId, r]));
  const dateStr = jobDate(job);
  const slot = jobSlot(job);
  const excerpt = (t: string): string => {
    const s = t.trim();
    return s.length > 60 ? `${s.slice(0, 60)}…` : s;
  };

  const emit = async (reviewId: string, type: EventType, field: string, note: string): Promise<void> => {
    const review = byId.get(reviewId);
    if (!review) return;
    const event: EventRecord = {
      extensionId: review.extensionId,
      date: dateStr,
      type,
      field,
      oldValue: null,
      newValue: reviewId,
      note,
      detectedAt: new Date(),
      slot,
      // The review was absent (or carried different content) at the previous
      // review scan and is present now, so it appeared somewhere in between.
      // Omitted on the first-ever scan of this extension, where there is no
      // lower bound to claim.
      ...(previousScanAt
        ? { lastSeenOldAt: previousScanAt, firstSeenNewAt: review.lastSeenAt }
        : {}),
    };
    const savedId = await db.saveEvent(event);
    deps.sendMessage({ type: 'NEW_EVENT', event: { ...event, id: savedId } });
  };

  for (const id of changes.new) {
    const r = byId.get(id);
    if (!r) continue;
    const name = r.reviewerName || 'Anonymous';
    const note = r.hasText
      ? `New ★${r.rating} review from "${name}": "${excerpt(r.text)}"`
      : `New ★${r.rating} rating from "${name}"`;
    await emit(id, 'review_new', 'rating', note);
  }
  for (const id of changes.edited) {
    const r = byId.get(id);
    if (!r) continue;
    await emit(id, 'review_edited', 'content', `Review from "${r.reviewerName || 'Anonymous'}" was edited (now ★${r.rating})`);
  }
  for (const id of changes.replied) {
    const r = byId.get(id);
    if (!r) continue;
    await emit(id, 'review_reply', 'devReply', `Developer replied to ${r.reviewerName || 'a'}'s review`);
  }

  // Removed reviews are not in `rows`, so they are built from the stored copy,
  // which keeps the reviewer, rating and text for the event note. The change
  // happened between the last scan that saw the review and this one.
  for (const r of removed) {
    const name = r.reviewerName || 'Anonymous';
    const note = r.hasText
      ? `Review removed: ★${r.rating} from "${name}": "${excerpt(r.text)}"`
      : `Rating removed: ★${r.rating} from "${name}"`;
    const event: EventRecord = {
      extensionId: r.extensionId,
      date: dateStr,
      type: 'review_removed',
      field: 'removed',
      oldValue: r.reviewId,
      newValue: null,
      note,
      detectedAt: new Date(),
      slot,
      lastSeenOldAt: r.lastSeenAt,
      firstSeenNewAt: scannedAt,
    };
    const savedId = await db.saveEvent(event);
    deps.sendMessage({ type: 'NEW_EVENT', event: { ...event, id: savedId } });
  }
}

/**
 * Fetch reviews from the proxy /reviews endpoint, with logging.
 * Returns the raw `data` JSON string for the reviews parser.
 */
async function fetchReviewsWithLogging(
  extensionId: string,
  limit: number,
  settings: Settings,
  fetchPage: (url: string) => Promise<Response>,
  job: QueueJob
): Promise<string> {
  if (!settings.proxyUrl) {
    throw new Error('Review scan requires a proxy URL to be configured');
  }

  const proxyUrl = new URL('/reviews', settings.proxyUrl);
  proxyUrl.searchParams.set('id', extensionId);
  proxyUrl.searchParams.set('limit', String(limit));
  if (settings.proxyApiKey) proxyUrl.searchParams.set('key', settings.proxyApiKey);

  // Redacted URL for logging.
  const logUrl = new URL(proxyUrl.toString());
  if (settings.proxyApiKey) logUrl.searchParams.set('key', '[REDACTED]');
  const requestUrl = logUrl.toString();
  const jobDetail = await getJobDescription(job);
  const start = Date.now();

  try {
    const response = await fetchPage(proxyUrl.toString());
    const durationMs = Date.now() - start;

    if (!response.ok) {
      let errorDetail = response.statusText;
      try {
        const body = await response.json() as { error?: string };
        if (body.error) errorDetail = body.error;
      } catch {
        // Body not JSON - use statusText
      }

      await writeScanLog({
        timestamp: new Date().toISOString(),
        jobId: job.id ?? null,
        jobType: job.type,
        level: 'error',
        requestUrl,
        responseStatus: response.status,
        responsePreview: '',
        durationMs,
        jobDetail,
        error: errorDetail,
        httpMethod: 'GET',
      });

      throw new HttpError(response.status, errorDetail);
    }

    const responseData = await response.json() as { data: string };

    await writeScanLog({
      timestamp: new Date().toISOString(),
      jobId: job.id ?? null,
      jobType: job.type,
      level: 'info',
      requestUrl,
      responseStatus: 200,
      responsePreview: (responseData.data ?? '').slice(0, SCAN_LOG_PREVIEW_LENGTH),
      durationMs,
      jobDetail,
      error: null,
      httpMethod: 'GET',
    });

    return responseData.data;
  } catch (error) {
    if (error instanceof HttpError) throw error;

    const durationMs = Date.now() - start;
    const errorMessage = error instanceof Error ? error.message : String(error);

    await writeScanLog({
      timestamp: new Date().toISOString(),
      jobId: job.id ?? null,
      jobType: job.type,
      level: 'error',
      requestUrl,
      responseStatus: null,
      responsePreview: '',
      durationMs,
      jobDetail,
      error: errorMessage,
      httpMethod: 'GET',
    });

    throw error;
  }
}

// ---------------------------------------------------------------------------
// Error Handling
// ---------------------------------------------------------------------------

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    statusText: string
  ) {
    super(`HTTP ${statusCode}: ${statusText}`);
    this.name = 'HttpError';
  }
}

/**
 * Classify an error as retriable or terminal.
 */
export function classifyError(error: unknown): ErrorKind {
  if (error instanceof HttpError) {
    if (error.statusCode === 429) return 'retriable';
    if (error.statusCode >= 500) return 'retriable';
    // Other HTTP errors (400, 403, etc.) - still retriable to be safe
    return 'retriable';
  }
  if (error instanceof ParserError) return 'retriable';
  // AbortError: the request hit FETCH_TIMEOUT_MS. Worth retrying — a stalled
  // proxy or a dropped connection usually is not the next request's problem.
  if (error instanceof DOMException && error.name === 'AbortError') return 'retriable';
  if (error instanceof TypeError && (error.message.includes('fetch') || error.message.includes('network'))) {
    return 'retriable';
  }
  // Unknown errors are retriable
  return 'retriable';
}

/**
 * Handle a job error: retry or mark terminal failure.
 */
async function handleJobError(
  job: QueueJob,
  error: unknown,
  deps: ProcessorDeps
): Promise<ProcessResult> {
  const errorMessage = error instanceof Error ? error.message : String(error);
  const kind = classifyError(error);

  if (kind === 'retriable' && job.retryCount < job.maxRetries) {
    // Retry: set back to pending with incremented retry count and backoff
    const newRetryCount = job.retryCount + 1;
    const backoffMs = calculateRetryDelay(newRetryCount);
    const nextScheduledAt = new Date(Date.now() + backoffMs);

    await db.queue.update(job.id!, {
      status: 'pending' as const,
      retryCount: newRetryCount,
      scheduledAt: nextScheduledAt,
      startedAt: null,
      // Cleared with startedAt: a job waiting out its backoff has no worker,
      // and the next dequeue supplies a fresh beat.
      heartbeatAt: null,
      error: errorMessage,
    });

    deps.sendMessage({
      type: 'SCAN_ERROR',
      jobId: job.id!,
      error: errorMessage,
      retriesLeft: job.maxRetries - newRetryCount,
    });

    const delayMs = await calculateNormalDelay(deps.settings);
    const hasPending = (await db.getPendingCount()) > 0;
    return { hasMore: hasPending, delayMs };
  }

  // Terminal failure
  await db.updateJobStatus(job.id!, 'failed', errorMessage);

  deps.sendMessage({
    type: 'SCAN_ERROR',
    jobId: job.id!,
    error: errorMessage,
    retriesLeft: 0,
  });

  const delayMs = await calculateNormalDelay(deps.settings);
  const hasPending = (await db.getPendingCount()) > 0;
  return { hasMore: hasPending, delayMs };
}

// ---------------------------------------------------------------------------
// Delay Calculation
// ---------------------------------------------------------------------------

/**
 * Calculate the normal delay between jobs (base + random jitter).
 */
async function calculateNormalDelay(settings: SettingsManager): Promise<number> {
  const config = await settings.getWithDefaults();
  const jitter = (Math.random() * 2 - 1) * config.queueJitterMs;
  return Math.max(0, config.queueDelayMs + jitter);
}

/**
 * Delay between two pagination requests of one keyword scan.
 *
 * Pages 2 and 3 of a search are CWS requests like any other, so they are paced
 * by the same `queueDelayMs +/- queueJitterMs` the queue puts between jobs - a
 * scan that fired three searches ~2s apart ignored the pace the user set (and
 * the Settings copy that promises "Minimum 30 seconds between CWS requests").
 * Capped at {@link MAX_PAGINATION_DELAY_MS}, which the reachable settings only
 * exceed at the slow end of the slider.
 */
export function calculatePaginationDelay(config: Settings): number {
  const jitter = (Math.random() * 2 - 1) * config.queueJitterMs;
  const delay = Math.max(0, config.queueDelayMs + jitter);
  return Math.min(delay, MAX_PAGINATION_DELAY_MS);
}

/**
 * Calculate retry backoff delay: min(baseDelay * 2^retryCount, MAX_BACKOFF_MS).
 * Retry 1 = 2 min, Retry 2 = 4 min, Retry 3 = 8 min (per PRD 6.2).
 */
export function calculateRetryDelay(retryCount: number): number {
  const delay = RETRY_BASE_DELAY_MS * Math.pow(2, retryCount - 1);
  return Math.min(delay, MAX_BACKOFF_MS);
}

/**
 * Wait inside a single job execution (pagination pacing).
 *
 * `setTimeout` is allowed here - like the {@link FETCH_TIMEOUT_MS} abort timer
 * - because it schedules nothing that has to survive a worker restart: it lives
 * entirely inside one job. What it cannot rely on is the worker staying awake.
 * A fetch keeps the worker alive; a pending timer does not, and Chrome reclaims
 * an idle worker after 30s - shorter than the delays this now waits. So the
 * wait is split into sub-idle-timeout chunks with a `chrome.*` call between
 * them, which is what resets Chrome's idle timer.
 */
export function paginationDelay(
  ms: number,
  onKeepAlive?: () => void
): Promise<void> {
  return new Promise((resolve) => {
    let remaining = ms;

    const step = (): void => {
      if (remaining <= 0) {
        resolve();
        return;
      }
      const chunk = Math.min(remaining, KEEP_ALIVE_INTERVAL_MS);
      remaining -= chunk;
      setTimeout(() => {
        if (remaining > 0) {
          keepWorkerAlive();
          onKeepAlive?.();
        }
        step();
      }, chunk);
    };

    step();
  });
}

/**
 * Reset Chrome's service-worker idle timer with a trivial extension API call.
 * Best-effort: outside a worker (tests, dashboard) there is nothing to keep
 * alive, and a failure here must never break the job that is waiting.
 */
function keepWorkerAlive(): void {
  try {
    void Promise.resolve(chrome?.runtime?.getPlatformInfo?.()).catch(() => {
      // A failed ping is not worth failing the job over.
    });
  } catch {
    // Not in an extension worker - nothing to keep alive.
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mapListingDataToSnapshot(
  data: ListingData,
  extensionId: string,
  date: string,
  permissionRiskScore: number
): ListingSnapshot {
  return {
    extensionId,
    date,
    title: data.name,
    shortDescription: data.shortDescription,
    fullDescription: data.fullDescription,
    rating: data.rating,
    ratingCount: data.ratingCount,
    reviewCount: data.reviewCount,
    userCount: data.userCount,
    userCountNumeric: data.userCountNumeric,
    version: data.version,
    lastUpdated: data.lastUpdated,
    size: data.size,
    permissions: data.permissions,
    hostPermissions: data.hostPermissions,
    permissionRiskScore,
    badgeFlags: data.badgeFlags,
    screenshotCount: data.screenshotCount,
    hasPromoVideo: data.hasPromoVideo,
    translationCount: data.translationCount,
    availableLocales: data.availableLocales,
    category: data.category,
    developerName: data.developerName,
    developerEmail: data.developerEmail,
    websiteUrl: data.websiteUrl,
    developerVerified: data.developerVerified,
    listingQualityScore: null,
    scannedAt: new Date(),
  };
}

async function markExtensionRemoved(extensionId: string): Promise<void> {
  const ext = await db.getExtension(extensionId);
  if (ext) {
    await db.saveExtension({ ...ext, status: 'removed' });
  }
}

async function updateExtensionMetadata(
  extensionId: string,
  listingData: ListingData
): Promise<void> {
  const ext = await db.getExtension(extensionId);
  if (ext) {
    await db.saveExtension({
      ...ext,
      name: listingData.name,
      iconUrl: listingData.iconUrl,
      lastScannedAt: new Date(),
      status: 'active',
    });
  }

  // Backfill project names: if the project name is still the raw extension ID
  // (auto-generated default), update it to the human-readable listing name.
  if (listingData.name) {
    const projects = await db.getProjectsByOwnExtensionId(extensionId);
    for (const project of projects) {
      if (project.name === extensionId) {
        await db.saveProject({
          ...project,
          name: listingData.name,
          updatedAt: new Date(),
        });
      }
    }
  }
}

async function getJobDescription(job: QueueJob): Promise<string> {
  if (job.type === 'listing_scan') {
    const payload = job.payload as ListingScanPayload;
    try {
      const ext = await db.extensions.get(payload.extensionId);
      if (ext?.name) return `Listing: ${ext.name} (${payload.extensionId})`;
    } catch {
      // DB lookup failed — fall through to ID-only description
    }
    return `Listing: ${payload.extensionId}`;
  }
  if (job.type === 'keyword_scan') {
    const payload = job.payload as KeywordScanPayload;
    return `Search: "${payload.keyword}" (kw#${payload.keywordId})`;
  }
  if (job.type === 'autocomplete_scan') {
    const payload = job.payload as AutocompleteScanPayload;
    return `Autocomplete: "${payload.keyword}" (kw#${payload.keywordId})`;
  }
  if (job.type === 'review_scan') {
    const payload = job.payload as ReviewScanPayload;
    try {
      const ext = await db.extensions.get(payload.extensionId);
      if (ext?.name) return `Reviews: ${ext.name} (${payload.extensionId})`;
    } catch {
      // DB lookup failed — fall through to ID-only description
    }
    return `Reviews: ${payload.extensionId}`;
  }
  if (job.type === 'translation_audit') {
    const payload = job.payload as TranslationAuditPayload;
    try {
      const ext = await db.extensions.get(payload.extensionId);
      if (ext?.name) return `Translation [${payload.locale}]: ${ext.name} (${payload.extensionId})`;
    } catch {
      // DB lookup failed — fall through to ID-only description
    }
    return `Translation [${payload.locale}]: ${payload.extensionId}`;
  }
  return `Processing ${job.type}`;
}
