import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useLessonPosition, useReadingPosition } from '../../src/features/progress/use-reading-position';
import { useReadingPositionStore } from '../../src/features/progress/reading-position-store';
import { READING_POSITION_STORAGE_KEY } from '../../src/features/progress/reading-position-storage';

afterEach(() => {
  localStorage.removeItem(READING_POSITION_STORAGE_KEY);
  useReadingPositionStore.setState({ position: null });
  vi.restoreAllMocks();
});

describe('useReadingPosition', () => {
  it('flushes navigation saves immediately without waiting for the debounce window', async () => {
    const { result } = renderHook(() => useReadingPosition());

    await act(async () => {
      await result.current.savePositionOnNavigate('ch-1', '1.2', '1.2-b', 'ex-1', 'step-2', 'answer_submitted');
    });

    const position = useReadingPositionStore.getState().position;
    expect(position).toMatchObject({
      chapterId: 'ch-1',
      lessonId: '1.2',
      sectionId: '1.2-b',
      exerciseId: 'ex-1',
      stepId: 'step-2',
      lastActivity: 'answer_submitted',
    });
  });

  it('debounces repeated track calls into a single final storage write', async () => {
    const { result } = renderHook(() => useReadingPosition());
    const storageWrite = vi.spyOn(Storage.prototype, 'setItem');

    act(() => {
      result.current.trackPosition('ch-1', '1.1', undefined, undefined, undefined, 100);
      result.current.trackPosition('ch-1', '1.1', undefined, undefined, undefined, 200);
    });

    await waitFor(() => expect(useReadingPositionStore.getState().position?.scrollOffset).toBe(200), { timeout: 3000 });
    expect(storageWrite.mock.calls.filter(([key]) => key === READING_POSITION_STORAGE_KEY)).toHaveLength(1);
  });

  it('returns a minimal shareable position with only the location fields', async () => {
    const { result } = renderHook(() => useReadingPosition());
    expect(result.current.getCurrentMinimalPosition()).toBeNull();

    await act(async () => {
      await result.current.savePositionOnNavigate('ch-2', '2.1', '2.1-a');
    });

    expect(result.current.getCurrentMinimalPosition()).toEqual({
      chapterId: 'ch-2',
      lessonId: '2.1',
      sectionId: '2.1-a',
      exerciseId: undefined,
      stepId: undefined,
      scrollOffset: undefined,
    });
  });

  it('goToPosition echoes the requested position for consuming components', () => {
    const { result } = renderHook(() => useReadingPosition());
    const requested = { chapterId: 'ch-1', lessonId: '1.1', scrollOffset: 64 };
    expect(result.current.goToPosition(requested)).toBe(requested);
  });

  it('clears the stored position', async () => {
    const { result } = renderHook(() => useReadingPosition());
    await act(async () => {
      await result.current.savePositionOnNavigate('ch-1', '1.1');
    });
    await act(async () => {
      await result.current.clearPosition();
    });
    expect(useReadingPositionStore.getState().position).toBeNull();
    expect(localStorage.getItem(READING_POSITION_STORAGE_KEY)).toBeNull();
  });
});

describe('useLessonPosition', () => {
  it('scopes section tracking to the bound lesson', async () => {
    const { result } = renderHook(() => useLessonPosition('1.3', '1.3-a', 'ex-9'));

    act(() => {
      result.current.trackSectionPosition(320);
    });

    await waitFor(() => expect(useReadingPositionStore.getState().position?.scrollOffset).toBe(320), { timeout: 3000 });
    const position = useReadingPositionStore.getState().position;
    expect(position).toMatchObject({ lessonId: '1.3', sectionId: '1.3-a', exerciseId: 'ex-9' });
  });

  it('records lesson activities with their activity type', async () => {
    const { result } = renderHook(() => useLessonPosition('1.4'));

    await act(async () => {
      result.current.trackActivity('exercise_started');
    });

    const position = useReadingPositionStore.getState().position;
    expect(position).toMatchObject({ lessonId: '1.4', lastActivity: 'exercise_started' });
  });
});
