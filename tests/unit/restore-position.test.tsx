import type { ReactNode } from 'react';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadingPositionProvider } from '../../src/features/progress/reading-position-context';
import { useReadingPositionStore } from '../../src/features/progress/reading-position-store';
import { READING_POSITION_STORAGE_KEY } from '../../src/features/progress/reading-position-storage';
import { RestorePosition, useSemanticScrollRestoration } from '../../src/features/progress/restore-position';
import type { ReadingPosition } from '../../src/features/progress/reading-position-types';

class IntersectionObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function storedPosition(overrides: Partial<ReadingPosition> = {}): ReadingPosition {
  return {
    userId: 'device-1',
    chapterId: 'ch-1',
    lessonId: '1.1',
    sectionId: '1.1-a',
    scrollOffset: 240,
    contentVersion: 'v1',
    lastActivity: 'reading',
    updatedAt: new Date(),
    ...overrides,
  };
}

function renderRestored(ui: ReactNode) {
  return render(<ReadingPositionProvider>{ui}</ReadingPositionProvider>);
}

const scrollIntoViewMock = vi.fn();
const elementScrollToMock = vi.fn();
const windowScrollToMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', IntersectionObserverStub);
  Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scrollIntoViewMock, configurable: true, writable: true });
  Object.defineProperty(Element.prototype, 'scrollTo', { value: elementScrollToMock, configurable: true, writable: true });
  Object.defineProperty(Window.prototype, 'scrollTo', { value: windowScrollToMock, configurable: true, writable: true });
  scrollIntoViewMock.mockClear();
  elementScrollToMock.mockClear();
  windowScrollToMock.mockClear();
});

afterEach(() => {
  localStorage.removeItem(READING_POSITION_STORAGE_KEY);
  useReadingPositionStore.setState({ position: null });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('RestorePosition', () => {
  it('restores the stored scroll offset and anchor for matching content', async () => {
    const onPositionRestored = vi.fn();
    useReadingPositionStore.setState({ position: storedPosition({ contentAnchorId: 'anchor-1' }) });

    const { container } = renderRestored(
      <RestorePosition
        chapterId="ch-1"
        lessonId="1.1"
        sectionId="1.1-a"
        contentVersion="v1"
        onPositionRestored={onPositionRestored}
      >
        <div data-anchor-id="anchor-1" style={{ height: 40 }}>section</div>
      </RestorePosition>,
    );

    const scroller = container.querySelector('.restore-position-container') as HTMLElement;
    await waitFor(() => expect(elementScrollToMock).toHaveBeenCalledWith(expect.objectContaining({ top: 240 })));
    await waitFor(() => expect(scrollIntoViewMock).toHaveBeenCalled());
    await waitFor(() => expect(onPositionRestored).toHaveBeenCalledWith(expect.objectContaining({ scrollOffset: 240 })));
  });

  it('does not scroll when the stored position belongs to another lesson', async () => {
    const onPositionRestored = vi.fn();
    const onRestoreFailed = vi.fn();
    useReadingPositionStore.setState({ position: storedPosition({ lessonId: '9.9' }) });

    renderRestored(
      <RestorePosition chapterId="ch-1" lessonId="1.1" sectionId="1.1-a" onPositionRestored={onPositionRestored} onRestoreFailed={onRestoreFailed}>
        <div>content</div>
      </RestorePosition>,
    );

    await new Promise(resolve => setTimeout(resolve, 250));
    expect(onPositionRestored).not.toHaveBeenCalled();
    expect(onRestoreFailed).not.toHaveBeenCalled();
    expect(elementScrollToMock).not.toHaveBeenCalled();
  });

  it('does not restore when the content version changed', async () => {
    const onPositionRestored = vi.fn();
    useReadingPositionStore.setState({ position: storedPosition({ contentVersion: 'v2' }) });

    renderRestored(
      <RestorePosition chapterId="ch-1" lessonId="1.1" sectionId="1.1-a" contentVersion="v1" onPositionRestored={onPositionRestored}>
        <div>content</div>
      </RestorePosition>,
    );

    await new Promise(resolve => setTimeout(resolve, 250));
    expect(onPositionRestored).not.toHaveBeenCalled();
    expect(elementScrollToMock).not.toHaveBeenCalled();
  });

  it('tracks container scroll offsets into the position store', async () => {
    useReadingPositionStore.setState({ position: null });

    const { container } = renderRestored(
      <RestorePosition chapterId="ch-1" lessonId="1.1" sectionId="1.1-a" contentVersion="v1">
        <div>content</div>
      </RestorePosition>,
    );

    const scroller = container.querySelector('.restore-position-container') as HTMLElement;
    Object.defineProperty(scroller, 'scrollTop', { value: 480, configurable: true, writable: true });
    fireEvent.scroll(scroller);

    await waitFor(() => expect(useReadingPositionStore.getState().position?.scrollOffset).toBe(480));
    expect(useReadingPositionStore.getState().position?.lessonId).toBe('1.1');
  });
});

describe('useSemanticScrollRestoration', () => {
  function anchorContainer() {
    const container = document.createElement('div');
    for (const id of ['a-1', 'a-2']) {
      const anchor = document.createElement('div');
      anchor.setAttribute('data-anchor-id', id);
      container.appendChild(anchor);
    }
    document.body.appendChild(container);
    return container;
  }

  function rect(top: number): DOMRect {
    return { top, bottom: top + 10, left: 0, right: 0, width: 0, height: 10, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
  }

  it('finds the closest anchor above the scroll position and scrolls to a requested anchor', () => {
    const container = anchorContainer();
    const containerRef = { current: container };
    const { result } = renderHook(() => useSemanticScrollRestoration(containerRef, ['a-1', 'a-2']));

    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue(rect(0));
    vi.spyOn(container.querySelector('[data-anchor-id="a-1"]') as HTMLElement, 'getBoundingClientRect').mockReturnValue(rect(120));
    vi.spyOn(container.querySelector('[data-anchor-id="a-2"]') as HTMLElement, 'getBoundingClientRect').mockReturnValue(rect(40));
    Object.defineProperty(container, 'scrollTop', { value: 100, configurable: true, writable: true });

    expect(result.current.findClosestAnchor()).toBe('a-2');

    act(() => { result.current.scrollToAnchor('a-1'); });
    expect(scrollIntoViewMock).toHaveBeenCalled();
    container.remove();
  });

  it('returns null anchors when the container is missing', () => {
    const containerRef = { current: null };
    const { result } = renderHook(() => useSemanticScrollRestoration(containerRef, ['a-1']));
    expect(result.current.findClosestAnchor()).toBeNull();
    expect(() => result.current.scrollToAnchor('a-1')).not.toThrow();
  });

  it('updates the active anchor while the container scrolls', () => {
    const container = anchorContainer();
    const containerRef = { current: container };
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue(rect(0));
    vi.spyOn(container.querySelector('[data-anchor-id="a-1"]') as HTMLElement, 'getBoundingClientRect').mockReturnValue(rect(0));
    vi.spyOn(container.querySelector('[data-anchor-id="a-2"]') as HTMLElement, 'getBoundingClientRect').mockReturnValue(rect(0));

    const { result } = renderHook(() => useSemanticScrollRestoration(containerRef, ['a-1', 'a-2']));
    expect(result.current.activeAnchor).toBe('a-1');
    container.remove();
  });
});
