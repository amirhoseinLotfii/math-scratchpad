import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';

const flushMock = vi.fn<(key?: string) => Promise<void>>();

vi.mock('../../src/sync/browser-db', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/sync/browser-db')>();
  return { ...actual, flushLearningStorage: (key?: string) => flushMock(key) };
});

const { OFFLINE_PRACTICE_BANK_KEY, OFFLINE_PRACTICE_SESSION_KEY, clearOfflinePracticeData, offlinePracticeStorageKeys } = await import('../../src/features/offline-practice/offline-practice');
const { getLearningStorage } = await import('../../src/sync/browser-db');

afterEach(() => {
  flushMock.mockReset();
  const storage = getLearningStorage();
  for (const key of [OFFLINE_PRACTICE_BANK_KEY, OFFLINE_PRACTICE_SESSION_KEY]) storage.removeItem(key);
});

describe('offline practice durable cleanup', () => {
  it('never reports success when the IndexedDB flush fails; every key stays reported as remaining', async () => {
    const storage = getLearningStorage();
    storage.setItem(OFFLINE_PRACTICE_BANK_KEY, '{"bank":"keep"}');
    storage.setItem(OFFLINE_PRACTICE_SESSION_KEY, '{"doc":"keep"}');
    flushMock.mockRejectedValueOnce(new Error('IndexedDB delete failed'));

    const result = await clearOfflinePracticeData('OFF');

    expect(result.remaining).toEqual(offlinePracticeStorageKeys('OFF'));
    expect(result.cleared).toEqual([]);
    expect(result.error).toContain('IndexedDB');
    expect(result.error.length).toBeGreaterThan(0);
  });

  it('reports success only after the flush completed and the read-back confirmed the removal', async () => {
    const storage = getLearningStorage();
    storage.setItem(OFFLINE_PRACTICE_BANK_KEY, '{"bank":"gone"}');
    flushMock.mockResolvedValueOnce(undefined);

    const result = await clearOfflinePracticeData();

    expect(result.remaining).toEqual([]);
    expect(result.error).toBe('');
    expect(storage.getItem(OFFLINE_PRACTICE_BANK_KEY)).toBeNull();
    expect(flushMock).toHaveBeenCalled();
  });
});
