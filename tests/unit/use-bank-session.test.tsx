import 'fake-indexeddb/auto';
import { webcrypto } from 'node:crypto';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initialState, makeStore } from '../../src/store';
import { useBankSession, type LoadedBank } from '../../src/app/use-bank-session';
import {
  emptyLessonProgressState,
  lessonProgressStorageKey,
  LESSON_PROGRESS_PREFIX,
  LESSON_PROGRESS_SCHEMA,
  readLessonProgress,
} from '../../src/features/lessons/lesson-progress-store';
import type { LessonProgress } from '../../src/features/lessons/types';
import type { DriveBank } from '../../src/features/drive-bank/drive-bank';

function bank(bankId = 'bank/1', version = 'v21', chapterNumber = 1): DriveBank {
  const lessonIds = ['1.1', '1.2', '2.1', '3.1'];
  return {
    schema_version: 'math-scratchpad.bank/1.0',
    bank_id: bankId,
    version,
    questions: [],
    lessons: lessonIds.map(id => ({ id, book: 'book-1', section: id, title: `Lesson ${id}`, concepts: [] })),
    chapter: { id: `chapter-${chapterNumber}`, number: chapterNumber, title: `Chapter ${chapterNumber}`, source: '', pdfPages: '', lessonIds },
  };
}

function loaded(bankId = 'bank/1', version = 'v21', chapterNumber = 1): LoadedBank {
  return { bank: bank(bankId, version, chapterNumber), version };
}

function progress(lessonId: string): LessonProgress {
  return { lessonId, status: 'learning', currentConceptIndex: 0, completedConceptIds: [], answeredCheckIds: [], skippedChecks: [], revealedSteps: {} } as LessonProgress;
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto as unknown as Crypto);
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

function keyFor(active: LoadedBank) {
  return lessonProgressStorageKey(active.bank.bank_id, active.version);
}

describe('useBankSession.bankReady', () => {
  it('clears the loaded bank and lesson progress for a null bank', () => {
    const store = makeStore(initialState());
    const { result } = renderHook(() => useBankSession({ initialBank: loaded(), store, setTimerPaused: () => {} }));

    act(() => { result.current.bankReady(null, 'v21'); });

    expect(result.current.loadedBank).toBeNull();
    expect(result.current.lessonProgressState).toEqual(emptyLessonProgressState('', ''));
    expect(result.current.lessonPersistenceMessage).toBe('');
  });

  it('keeps in-memory lesson progress when the same bank and version reload', () => {
    const store = makeStore(initialState());
    const active = loaded();
    const { result } = renderHook(() => useBankSession({ initialBank: active, store, setTimerPaused: () => {} }));

    act(() => { result.current.rememberLessonProgress(progress('1.1')); });
    act(() => { result.current.bankReady(active.bank, active.version); });

    expect(result.current.lessonProgressState.progressById['1.1']).toMatchObject({ lessonId: '1.1' });
  });

  it('loads stored lesson progress when a different bank version arrives', () => {
    const active = loaded();
    localStorage.setItem(keyFor(active), JSON.stringify({
      schemaVersion: LESSON_PROGRESS_SCHEMA,
      bankId: active.bank.bank_id,
      bankVersion: active.version,
      lessons: { '1.2': progress('1.2') },
      lessonPanelEvents: [],
    }));

    const store = makeStore(initialState());
    const { result } = renderHook(() => useBankSession({ store, setTimerPaused: () => {} }));
    act(() => { result.current.bankReady(active.bank, active.version); });

    expect(result.current.loadedBank).toEqual(active);
    expect(result.current.lessonProgressState.progressById['1.2']).toMatchObject({ lessonId: '1.2', status: 'learning' });
  });
});

describe('useBankSession lesson progress updates', () => {
  it('persists remembered progress under the active bank storage key', () => {
    const active = loaded();
    const store = makeStore(initialState());
    const { result } = renderHook(() => useBankSession({ initialBank: active, store, setTimerPaused: () => {} }));

    act(() => { result.current.rememberLessonProgress(progress('2.1')); });

    const stored = JSON.parse(localStorage.getItem(keyFor(active))!);
    expect(stored.lessons['2.1']).toMatchObject({ lessonId: '2.1', status: 'learning' });
    expect(readLessonProgress(active.bank, active.version).progressById['2.1']).toMatchObject({ lessonId: '2.1' });
  });

  it('ignores updates whose state belongs to another bank', () => {
    const active = loaded();
    const store = makeStore(initialState());
    const { result } = renderHook(() => useBankSession({ initialBank: active, store, setTimerPaused: () => {} }));

    act(() => {
      result.current.updateLessonProgressState({ ...emptyLessonProgressState('bank/other', 'v99'), progressById: { '1.1': progress('1.1') } });
    });

    expect(localStorage.getItem(keyFor(active))).toBeNull();
    expect(result.current.lessonProgressState.bankId).toBe('bank/other');
  });

  it('merges rememberLessonProgress into the existing progress map', () => {
    const active = loaded();
    const store = makeStore(initialState());
    const { result } = renderHook(() => useBankSession({ initialBank: active, store, setTimerPaused: () => {} }));

    act(() => { result.current.rememberLessonProgress(progress('1.1')); });
    act(() => { result.current.rememberLessonProgress(progress('1.2')); });

    expect(Object.keys(result.current.lessonProgressState.progressById).sort()).toEqual(['1.1', '1.2']);
  });
});

describe('useBankSession cross-tab lesson storage sync', () => {
  it('reloads progress from storage when another tab rewrites the active bank key', async () => {
    const active = loaded();
    const store = makeStore(initialState());
    const { result } = renderHook(() => useBankSession({ initialBank: active, store, setTimerPaused: () => {} }));
    const revisionBefore = result.current.lessonRemoteRevision;

    localStorage.setItem(keyFor(active), JSON.stringify({
      schemaVersion: LESSON_PROGRESS_SCHEMA,
      bankId: active.bank.bank_id,
      bankVersion: active.version,
      lessons: { '3.1': progress('3.1') },
      lessonPanelEvents: [],
    }));
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: keyFor(active), newValue: localStorage.getItem(keyFor(active)) }));
      await Promise.resolve();
    });

    expect(result.current.lessonProgressState.progressById['3.1']).toMatchObject({ lessonId: '3.1' });
    expect(result.current.lessonRemoteRevision).toBeGreaterThan(revisionBefore);
  });

  it('clears local progress state when another tab removes the active bank key', async () => {
    const active = loaded();
    const store = makeStore(initialState());
    const { result } = renderHook(() => useBankSession({ initialBank: active, store, setTimerPaused: () => {} }));
    act(() => { result.current.rememberLessonProgress(progress('1.1')); });

    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: keyFor(active), newValue: null }));
      await Promise.resolve();
    });

    expect(result.current.lessonProgressState.progressById).toEqual({});
    expect(result.current.lessonPersistenceMessage).toBe('');
  });

  it('ignores storage events for other keys', async () => {
    const active = loaded();
    const store = makeStore(initialState());
    const { result } = renderHook(() => useBankSession({ initialBank: active, store, setTimerPaused: () => {} }));
    act(() => { result.current.rememberLessonProgress(progress('1.1')); });
    const revisionBefore = result.current.lessonRemoteRevision;

    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: `${LESSON_PROGRESS_PREFIX}:other:v1`, newValue: '{}' }));
      await Promise.resolve();
    });

    expect(result.current.lessonProgressState.progressById['1.1']).toMatchObject({ lessonId: '1.1' });
    expect(result.current.lessonRemoteRevision).toBe(revisionBefore);
  });
});
