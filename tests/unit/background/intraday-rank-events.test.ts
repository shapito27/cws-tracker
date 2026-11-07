/**
 * Rank change detection with more than one scan per day.
 *
 * Two behaviours are load-bearing here and pull in opposite directions:
 *
 * - A position change should be compared against the previous *sample*, so an
 *   intraday move is reported when it happens instead of being invisible until
 *   tomorrow. That is the entire point of scanning more often.
 * - The drop debounce ("two consecutive nulls confirm an Out") must stay keyed
 *   on *days*. Keying it on samples would make scansPerDay: 4 confirm a drop
 *   four times as fast, quietly redefining what an "Out" means whenever the
 *   user changes an unrelated setting.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { db } from '@/shared/db/database';
import { resetChromeMock } from '../../mocks/chrome';
import { SettingsManager } from '@/shared/utils/settings';
import type { Project, Keyword, RankSnapshot } from '@/shared/types';

const EXT_OWN = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const KEYWORD_ID = 1;

async function seed(): Promise<void> {
  const project: Project = {
    id: 1,
    name: 'Test',
    ownExtensionId: EXT_OWN,
    competitorIds: [],
    keywordIds: [KEYWORD_ID],
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  await db.saveProject(project);
  const keyword: Keyword = {
    id: KEYWORD_ID,
    text: 'ad blocker',
    projectId: 1,
    createdAt: new Date(),
  };
  await db.saveKeyword(keyword);
  await db.saveExtension({
    id: EXT_OWN,
    name: 'Own',
    iconUrl: null,
    addedAt: new Date(),
    lastScannedAt: null,
    status: 'active',
    projectRefs: [1],
  });
}

function snap(
  date: string,
  time: string,
  position: number | null,
  slot = 0
): RankSnapshot {
  return {
    keywordId: KEYWORD_ID,
    extensionId: EXT_OWN,
    date,
    slot,
    position,
    totalResults: 100,
    scannedAt: new Date(`${date}T${time}`),
  };
}

beforeEach(async () => {
  resetChromeMock();
  vi.resetModules();
  await db.projects.clear();
  await db.extensions.clear();
  await db.keywords.clear();
  await db.rank_snapshots.clear();
  await db.events.clear();
  await db.queue.clear();
  await db.scan_logs.clear();
  await seed();
});

describe('detectRankChanges across intraday samples', () => {
  it('compares against the previous sample of the same day', async () => {
    const { detectRankChanges } = await import('@/background/queue-processor');

    // Morning: #9. Midday: #5 — a real intraday move.
    await db.saveRankSnapshots([snap('2026-08-20', '06:00:00', 9, 0)]);
    const midday = snap('2026-08-20', '14:00:00', 5, 1);
    await db.saveRankSnapshots([midday]);

    await detectRankChanges([midday], 'ad blocker', EXT_OWN, {
      fetchPage: vi.fn(),
      sendMessage: vi.fn(),
      settings: new SettingsManager(),
      sleep: vi.fn().mockResolvedValue(undefined),
    });

    const events = await db.events.toArray();
    expect(events).toHaveLength(1);
    expect(events[0].oldValue).toBe('9');
    expect(events[0].newValue).toBe('5');
    // The window is the two samples, ~8h apart — not a whole day.
    expect(events[0].lastSeenOldAt).toEqual(new Date('2026-08-20T06:00:00'));
    expect(events[0].firstSeenNewAt).toEqual(new Date('2026-08-20T14:00:00'));
  });

  it('records the keyword id instead of relying on the note text', async () => {
    const { detectRankChanges } = await import('@/background/queue-processor');

    await db.saveRankSnapshots([snap('2026-08-19', '06:00:00', 9, 0)]);
    const today = snap('2026-08-20', '06:00:00', 5, 0);
    await db.saveRankSnapshots([today]);

    await detectRankChanges([today], 'ad blocker', EXT_OWN, {
      fetchPage: vi.fn(),
      sendMessage: vi.fn(),
      settings: new SettingsManager(),
      sleep: vi.fn().mockResolvedValue(undefined),
    });

    const [event] = await db.events.toArray();
    expect(event.keywordId).toBe(KEYWORD_ID);
    expect(event.slot).toBe(0);
  });

  it('re-running one slot replaces only that slot\'s events', async () => {
    const { detectRankChanges } = await import('@/background/queue-processor');
    const deps = {
      fetchPage: vi.fn(),
      sendMessage: vi.fn(),
      settings: new SettingsManager(),
      sleep: vi.fn().mockResolvedValue(undefined),
    };

    await db.saveRankSnapshots([snap('2026-08-19', '06:00:00', 9, 0)]);

    // Slot 0 moves 9 → 5.
    const slot0 = snap('2026-08-20', '06:00:00', 5, 0);
    await db.saveRankSnapshots([slot0]);
    await detectRankChanges([slot0], 'ad blocker', EXT_OWN, deps);

    // Slot 1 moves 5 → 3.
    const slot1 = snap('2026-08-20', '14:00:00', 3, 1);
    await db.saveRankSnapshots([slot1]);
    await detectRankChanges([slot1], 'ad blocker', EXT_OWN, deps);

    // Both transitions are real and both survive — the old note-substring dedup
    // would have deleted the first when the second ran.
    let events = await db.events.toArray();
    expect(events).toHaveLength(2);

    // Re-running slot 1 replaces its own event only.
    await db.saveRankSnapshots([slot1]);
    await detectRankChanges([slot1], 'ad blocker', EXT_OWN, deps);

    events = await db.events.toArray();
    expect(events).toHaveLength(2);
    expect(events.filter((e) => (e.slot ?? 0) === 0)).toHaveLength(1);
    expect(events.filter((e) => e.slot === 1)).toHaveLength(1);
  });
});

describe('drop debounce stays day-based', () => {
  it('does not confirm an Out from consecutive nulls within one day', async () => {
    const { detectRankChanges } = await import('@/background/queue-processor');
    const deps = {
      fetchPage: vi.fn(),
      sendMessage: vi.fn(),
      settings: new SettingsManager(),
      sleep: vi.fn().mockResolvedValue(undefined),
    };

    // Yesterday ranked #5, then three nulls today.
    await db.saveRankSnapshots([snap('2026-08-19', '06:00:00', 5, 0)]);

    for (const [i, time] of ['06:00:00', '14:00:00', '22:00:00'].entries()) {
      const s = snap('2026-08-20', time, null, i);
      await db.saveRankSnapshots([s]);
      await detectRankChanges([s], 'ad blocker', EXT_OWN, deps);
    }

    // All three are provisional: the extension was ranked as recently as
    // yesterday, and nothing since has crossed a day boundary.
    const events = await db.events.toArray();
    expect(events.filter((e) => e.type === 'rank_change')).toHaveLength(0);
  });

  it('confirms an Out once a null lands on a later day', async () => {
    const { detectRankChanges } = await import('@/background/queue-processor');
    const deps = {
      fetchPage: vi.fn(),
      sendMessage: vi.fn(),
      settings: new SettingsManager(),
      sleep: vi.fn().mockResolvedValue(undefined),
    };

    await db.saveRankSnapshots([snap('2026-08-19', '06:00:00', 5, 0)]);
    const firstNull = snap('2026-08-20', '06:00:00', null, 0);
    await db.saveRankSnapshots([firstNull]);
    await detectRankChanges([firstNull], 'ad blocker', EXT_OWN, deps);
    expect(await db.events.count()).toBe(0);

    const nextDayNull = snap('2026-08-21', '06:00:00', null, 0);
    await db.saveRankSnapshots([nextDayNull]);
    await detectRankChanges([nextDayNull], 'ad blocker', EXT_OWN, deps);

    const events = await db.events.toArray();
    expect(events).toHaveLength(1);
    expect(events[0].note).toContain('dropped out of top 30');
  });
});

describe('a sustained drop is reported once', () => {
  async function harness(): Promise<{
    step: (s: RankSnapshot) => Promise<void>;
    outs: () => Promise<Array<{ date: string; slot: number }>>;
  }> {
    const { detectRankChanges } = await import('@/background/queue-processor');
    const deps = {
      fetchPage: vi.fn(),
      sendMessage: vi.fn(),
      settings: new SettingsManager(),
      sleep: vi.fn().mockResolvedValue(undefined),
    };
    return {
      // Persist the sample, then run detection for it — the order the processor uses.
      step: async (s) => {
        await db.saveRankSnapshots([s]);
        await detectRankChanges([s], 'ad blocker', EXT_OWN, deps);
      },
      outs: async () =>
        (await db.events.toArray())
          .filter((e) => e.type === 'rank_change' && e.note.includes('dropped out of top 30'))
          .map((e) => ({ date: e.date, slot: e.slot ?? 0 }))
          .sort((a, b) => a.date.localeCompare(b.date) || a.slot - b.slot),
    };
  }

  it('S1: reports once on the confirming day, not on every later null day', async () => {
    const { step, outs } = await harness();
    await step(snap('2026-08-19', '06:00:00', 5)); // D0 ranked
    for (const d of ['2026-08-20', '2026-08-21', '2026-08-22', '2026-08-23']) {
      await step(snap(d, '06:00:00', null)); // D1..D4 null
    }
    expect(await outs()).toEqual([{ date: '2026-08-21', slot: 0 }]);
  });

  it('S2a: reports once across slots of the confirming day', async () => {
    const { step, outs } = await harness();
    await step(snap('2026-08-19', '06:00:00', 5));
    await step(snap('2026-08-20', '06:00:00', null));
    await step(snap('2026-08-21', '06:00:00', null, 0));
    await step(snap('2026-08-21', '14:00:00', null, 1));
    expect(await outs()).toEqual([{ date: '2026-08-21', slot: 0 }]);

    // Re-running slot 1 changes nothing.
    await step(snap('2026-08-21', '15:00:00', null, 1));
    expect(await outs()).toEqual([{ date: '2026-08-21', slot: 0 }]);
  });

  it('S2b: re-running the confirming slot after later slots keeps its event', async () => {
    const { step, outs } = await harness();
    await step(snap('2026-08-19', '06:00:00', 5));
    await step(snap('2026-08-20', '06:00:00', null));
    await step(snap('2026-08-21', '06:00:00', null, 0));
    await step(snap('2026-08-21', '14:00:00', null, 1));

    // Production re-run: a fresh slot-0 sample taken after slot 1 already ran.
    await step(snap('2026-08-21', '22:00:00', null, 0));
    expect(await outs()).toEqual([{ date: '2026-08-21', slot: 0 }]);
  });

  it('S2c: a null after an intraday recovery is a new drop', async () => {
    const { step, outs } = await harness();
    await step(snap('2026-08-19', '06:00:00', 5));
    await step(snap('2026-08-20', '06:00:00', null));
    await step(snap('2026-08-21', '06:00:00', null, 0));
    await step(snap('2026-08-21', '14:00:00', 4, 1));
    await step(snap('2026-08-21', '22:00:00', null, 2));
    expect(await outs()).toEqual([
      { date: '2026-08-21', slot: 0 },
      { date: '2026-08-21', slot: 2 },
    ]);
  });

  it('S2d: recovering and dropping again the next day reports again', async () => {
    const { step, outs } = await harness();
    await step(snap('2026-08-19', '06:00:00', 5));
    await step(snap('2026-08-20', '06:00:00', null));
    await step(snap('2026-08-21', '06:00:00', null)); // Out #1
    await step(snap('2026-08-22', '06:00:00', 4, 0)); // recovers
    await step(snap('2026-08-22', '14:00:00', null, 1)); // drops again, same day
    expect(await outs()).toEqual([
      { date: '2026-08-21', slot: 0 },
      { date: '2026-08-22', slot: 1 },
    ]);
  });

  it('S3: a new streak after a recovery is reported again', async () => {
    const { step, outs } = await harness();
    await step(snap('2026-08-19', '06:00:00', 5));
    await step(snap('2026-08-20', '06:00:00', null));
    await step(snap('2026-08-21', '06:00:00', null)); // Out #1
    await step(snap('2026-08-22', '06:00:00', 3)); // recovers
    await step(snap('2026-08-23', '06:00:00', null)); // provisional
    await step(snap('2026-08-24', '06:00:00', null)); // Out #2
    expect(await outs()).toEqual([
      { date: '2026-08-21', slot: 0 },
      { date: '2026-08-24', slot: 0 },
    ]);
  });

  it('S4: a skipped day inside the streak does not repeat the report', async () => {
    const { step, outs } = await harness();
    await step(snap('2026-08-19', '06:00:00', 5));
    await step(snap('2026-08-20', '06:00:00', null));
    // 2026-08-21: no scan row at all for this pair.
    await step(snap('2026-08-22', '06:00:00', null)); // confirms
    await step(snap('2026-08-23', '06:00:00', null)); // ongoing
    expect(await outs()).toEqual([{ date: '2026-08-22', slot: 0 }]);
  });
});
