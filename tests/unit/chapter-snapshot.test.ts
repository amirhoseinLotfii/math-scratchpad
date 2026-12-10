import 'fake-indexeddb/auto';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeLearningStorage, resetLearningDbForTests, getLearningDb } from '../../src/sync/browser-db';
import { queueChapterSnapshot } from '../../src/sync/chapter-snapshot';

beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto as unknown as Crypto);
  await resetLearningDbForTests();
  await initializeLearningStorage();
});

afterEach(async () => {
  await resetLearningDbForTests();
  vi.unstubAllGlobals();
});

async function outboxEvents() {
  const db = await getLearningDb();
  return (await db.getAll('outbox')).map(record => record.event);
}

function uuidFromHash(hash: string): string {
  const chars = hash.slice(0, 32).split('');
  chars[12] = '4';
  chars[16] = ((Number.parseInt(chars[16]!, 16) & 0x3) | 0x8).toString(16);
  const value = chars.join('');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

describe('queueChapterSnapshot', () => {
  it('queues one checksummed chapter_snapshot event for a small payload', async () => {
    const payload = { chapter: 3, items: [{ id: 'q-1' }, { id: 'q-2' }] };
    const result = await queueChapterSnapshot({
      bankId: 'bank/1', bankVersion: 'v21', chapter: 3, sessionId: 'session-3', payload,
    });

    const serialized = JSON.stringify(payload);
    const expectedSha = await sha256Hex(serialized);
    expect(result).toEqual({ snapshotId: uuidFromHash(expectedSha), sha256: expectedSha, parts: 1 });

    const events = await outboxEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'chapter_snapshot',
      schema: 1,
      snapshotId: uuidFromHash(expectedSha),
      snapshotBankId: 'bank/1',
      snapshotPart: 0,
      snapshotParts: 1,
      snapshotSha256: expectedSha,
      snapshotData: serialized,
      isTest: false,
      bankVersion: 'v21',
      session: 'session-3',
      chapter: 3,
      lesson: 'chapter-snapshot',
      section: 'archive',
      concept: 'chapter-archive',
    });
  });

  it('splits payloads larger than the 3,800 code-point chunk into ordered parts', async () => {
    const payload = { blob: 'x'.repeat(9_000) };
    const result = await queueChapterSnapshot({
      bankId: 'bank/1', bankVersion: 'v21', chapter: 1, sessionId: 'session-big', payload,
    });

    const serialized = JSON.stringify(payload);
    const expectedSha = await sha256Hex(serialized);
    const expectedParts = Math.ceil(Array.from(serialized).length / 3_800);
    expect(result.sha256).toBe(expectedSha);
    expect(result.parts).toBe(expectedParts);

    const events = (await outboxEvents()).sort((a, b) => (a.snapshotPart ?? 0) - (b.snapshotPart ?? 0));
    expect(events).toHaveLength(expectedParts);
    const joined = events.map(event => event.snapshotData ?? '').join('');
    expect(joined).toBe(serialized);
    for (const [index, event] of events.entries()) {
      expect(event.snapshotPart).toBe(index);
      expect(event.snapshotParts).toBe(expectedParts);
      expect(event.snapshotId).toBe(result.snapshotId);
      expect(event.snapshotSha256).toBe(expectedSha);
      expect(Array.from(event.snapshotData ?? '').length).toBeLessThanOrEqual(3_800);
    }
  });

  it('keeps surrogate pairs intact across chunk boundaries', async () => {
    const payload = { emoji: '🧮'.repeat(2_500) };
    const result = await queueChapterSnapshot({
      bankId: 'bank/1', bankVersion: 'v21', chapter: 2, sessionId: 'session-emoji', payload,
    });

    expect(result.parts).toBe(1);
    const events = await outboxEvents();
    expect(events).toHaveLength(1);
    expect(events[0]!.snapshotData).toBe(JSON.stringify(payload));
  });

  it('queues a single empty-object chunk for a null payload', async () => {
    const result = await queueChapterSnapshot({
      bankId: 'bank/1', bankVersion: 'v21', chapter: 4, sessionId: 'session-null', payload: null,
    });

    expect(result.parts).toBe(1);
    const events = await outboxEvents();
    expect(events).toHaveLength(1);
    expect(events[0]!.snapshotData).toBe('null');
  });

  it('truncates oversized bankVersion and session context fields', async () => {
    await queueChapterSnapshot({
      bankId: 'bank/1',
      bankVersion: 'v'.repeat(80),
      chapter: 5,
      sessionId: 's'.repeat(150),
      payload: { ok: true },
    });

    const events = await outboxEvents();
    expect(events[0]!.bankVersion).toBe('v'.repeat(50));
    expect(events[0]!.session).toBe('s'.repeat(100));
  });
});
