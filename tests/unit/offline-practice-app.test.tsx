import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Provider } from '../../src/app/store-provider';
import { App } from '../../src/App';
import { actions, initialState, makeStore } from '../../src/store';
import { bankDocument, validateBank } from '../../src/features/drive-bank/drive-bank';
import { buildTutorExport } from '../../src/features/session/export/tutor-export';
import { subscribeToLearnEvents, resetLearnEventRuntimeForTests } from '../../src/sync/events';
import { memoryOutboxRecords } from '../../src/sync/browser-db';
import { setDefaultSyncRuntime, type BrowserSyncRuntime } from '../../src/sync/runtime';
import { createOfflinePracticeStore } from '../../src/features/offline-practice/offline-practice-store';
import { OfflinePracticeEnvironment } from '../../src/features/offline-practice/offline-practice-environment';
import { importOfflineBankFile, OFFLINE_PRACTICE_BANK_KEY, OFFLINE_PRACTICE_SESSION_KEY, readOfflineBank } from '../../src/features/offline-practice/offline-practice';
import { getLearningStorage } from '../../src/sync/browser-db';
import { menuAction } from '../support/menu-actions';
import { leaves, stepLatex } from '../../src/model';

const BANK = {
  schema_version: 'math-scratchpad.bank/1.0',
  bank_id: 'OFFAPP',
  version: 'v1',
  questions: [
    { id: 'h1', mode: 'math', source: '\\frac{3}{4}+\\frac{5}{6}', difficulty: 3, prompt: 'جمع کسرها' },
    { id: 'h2', mode: 'text', source: 'روش حل را توضیح بده', difficulty: 2 },
  ],
};

const createdRuntimes = vi.hoisted(() => [] as { store: import('../../src/store').ScratchStore; flush: () => Promise<boolean>; dispose: () => void }[]);

vi.mock('../../src/features/offline-practice/offline-practice-store', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/features/offline-practice/offline-practice-store')>();
  return {
    ...actual,
    createOfflinePracticeStore: (...args: Parameters<typeof actual.createOfflinePracticeStore>) => {
      const runtime = actual.createOfflinePracticeStore(...args);
      createdRuntimes.push(runtime);
      return runtime;
    },
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetLearnEventRuntimeForTests();
  while (createdRuntimes.length) {
    try { createdRuntimes.pop()?.dispose(); } catch { /* already disposed */ }
  }
  const storage = getLearningStorage();
  for (const key of [OFFLINE_PRACTICE_BANK_KEY, OFFLINE_PRACTICE_SESSION_KEY]) storage.removeItem(key);
});

function mountOfflineApp() {
  const bank = validateBank(JSON.parse(JSON.stringify(BANK)));
  const runtime = createOfflinePracticeStore();
  const doc = bankDocument(bank, 'v1');
  act(() => {
    runtime.store.dispatch(actions.load({ doc }));
    runtime.store.dispatch(actions.keyboard(false));
  });
  const learnEvents: unknown[] = [];
  const unsubscribeEvents = subscribeToLearnEvents(event => learnEvents.push(event));
  const fetchMock = vi.fn(async () => { throw new Error('network disabled in offline practice test'); });
  vi.stubGlobal('fetch', fetchMock);
  const onOfflineExported = vi.fn();
  const view = render(
    <Provider store={runtime.store}>
      <App offlinePractice onOfflineExported={onOfflineExported} />
    </Provider>,
  );
  return { runtime, store: runtime.store, bank, learnEvents, unsubscribeEvents, fetchMock, onOfflineExported, ...view };
}

describe('offline practice app isolation', () => {
  it('renders the local/offline badge and practice questions from the imported bank', () => {
    const { store, bank } = mountOfflineApp();
    expect(screen.getByText('محلی · آفلاین')).toBeTruthy();
    expect(screen.getByText('جمع کسرها')).toBeTruthy();
    expect(screen.getByLabelText('Original problem').textContent).toContain('\\frac{3}{4}');
    expect(store.getState().doc.exercises.map(exercise => exercise.bankQuestionId)).toEqual(bank.questions.map(question => question.id));
  });

  it('never emits learning events, never calls the network and leaves the sync outbox empty while practicing', async () => {
    const { store, learnEvents, fetchMock } = mountOfflineApp();
    act(() => {
      store.dispatch(actions.command({ type: 'digit', value: '9' }));
      store.dispatch(actions.command({ type: 'newStep' }));
      store.dispatch(actions.setSkipped(true));
      store.dispatch(actions.setConfidence('low'));
    });
    await new Promise(resolve => setTimeout(resolve, 700));
    expect(learnEvents).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(memoryOutboxRecords()).toEqual([]);
  });

  it('hides cloud entry points from the exercise menu', () => {
    mountOfflineApp();
    fireEvent.click(screen.getByRole('button', { name: 'Exercise menu' }));
    expect(screen.queryByRole('menuitem', { name: /Google Drive · Question bank/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Cloud sync and migration/ })).toBeNull();
    expect(screen.getByRole('menuitem', { name: /Export for tutor/ })).toBeTruthy();
  });

  it('produces a schema-compatible tutor export without the hidden answer sheet and reports it to the environment', async () => {
    const { store, bank, onOfflineExported, learnEvents } = mountOfflineApp();
    const first = store.getState().doc.exercises[0]!;
    act(() => {
      store.dispatch(actions.select({ stepId: first.steps[0]!.id, nodeId: leaves(first.steps[0]!.expression)[0]!.node.id }));
      store.dispatch(actions.command({ type: 'digit', value: '9' }));
      store.dispatch(actions.command({ type: 'final' }));
    });
    fireEvent.click(screen.getByRole('button', { name: 'Exercise menu' }));
    fireEvent.click(menuAction('Export for tutor (JSON)'));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(onOfflineExported).toHaveBeenCalledTimes(1);
    expect(learnEvents).toEqual([]);
    const exported = buildTutorExport(store.getState().doc);
    const text = JSON.stringify(exported);
    expect(exported.schema_version).toBe('math-scratchpad.session/1.0');
    expect(exported.items).toHaveLength(2);
    expect(exported.items[0]!.problem).toContain('\\frac{3}{4}');
    expect(exported.items[0]!.prompt).toBe('جمع کسرها');
    expect(exported.items[0]!.question_id).toBe('h1');
    expect(exported.items[0]!.final_answer).toBe(stepLatex(store.getState().doc.exercises[0]!.steps[0]!));
    expect(exported.items[0]!.final_answer).toContain('9');
    expect(exported.items[1]!.status).toBe('unanswered');
    expect(text).not.toMatch(/"(answer_key|solution|correctAnswer|expected)"/);
    expect(exported.items.every(item => !('solution' in item))).toBe(true);
    expect(bank.questions.every(question => !('answer' in question || 'solution' in question))).toBe(true);
  });
});

describe('offline practice environment flow', () => {
  function bankFile() {
    const json = JSON.stringify(BANK);
    const file = new File([json], 'bank.json', { type: 'application/json' });
    if (typeof file.text !== 'function') Object.defineProperty(file, 'text', { value: async () => json });
    return file;
  }

  async function importBankAndStartPractice(selection: 'all' | 'hard', onExit: () => void = () => undefined) {
    const view = render(<OfflinePracticeEnvironment onExit={onExit} />);
    fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [bankFile()] } });
    expect(await screen.findByText(/بانک معتبر شد/)).toBeTruthy();
    expect(screen.queryByText('جمع کسرها')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: selection === 'all' ? 'شروع تمرین با همهٔ سؤال‌ها' : /سؤال سخت/ }));
    expect(await screen.findByText('جمع کسرها')).toBeTruthy();
    return view;
  }

  it('offers the all/hard choice after import instead of starting silently', async () => {
    const fetchMock = vi.fn(async () => { throw new Error('network disabled'); });
    vi.stubGlobal('fetch', fetchMock);
    const view = render(<OfflinePracticeEnvironment onExit={vi.fn()} />);
    fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [bankFile()] } });
    expect(await screen.findByText(/بانک معتبر شد/)).toBeTruthy();
    expect(screen.queryByText('جمع کسرها')).toBeNull();
    expect(screen.getByRole('button', { name: 'شروع تمرین با همهٔ سؤال‌ها' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /سؤال سخت/ }).textContent).toContain('1');
    fireEvent.click(screen.getByRole('button', { name: /سؤال سخت/ }));
    expect(await screen.findByText('جمع کسرها')).toBeTruthy();
    expect(screen.queryByText('روش حل را توضیح بده')).toBeNull();
  });

  it('resumes with the same bank version and selection, and starts fresh when the selection changes', async () => {
    const firstView = await importBankAndStartPractice('all');
    const firstRuntime = createdRuntimes.at(-1)!;
    act(() => { firstRuntime.store.dispatch(actions.command({ type: 'digit', value: '9' })); });
    firstView.unmount();

    const resumeView = render(<OfflinePracticeEnvironment onExit={vi.fn()} />);
    expect(await screen.findByText(/بانک ذخیره‌شده بازیابی شد/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'شروع تمرین با همهٔ سؤال‌ها' }));
    expect(await screen.findByText('جمع کسرها')).toBeTruthy();
    const resumedRuntime = createdRuntimes.at(-1)!;
    expect(resumedRuntime.store.getState().doc.exercises).toHaveLength(2);
    expect(stepLatex(resumedRuntime.store.getState().doc.exercises[0]!.steps[0]!)).toContain('9');
    resumeView.unmount();

    const freshView = render(<OfflinePracticeEnvironment onExit={vi.fn()} />);
    expect(await screen.findByText(/بانک ذخیره‌شده بازیابی شد/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /سؤال سخت/ }));
    expect(await screen.findByText('جمع کسرها')).toBeTruthy();
    const freshRuntime = createdRuntimes.at(-1)!;
    expect(freshRuntime).not.toBe(firstRuntime);
    expect(freshRuntime.store.getState().doc.exercises).toHaveLength(1);
    expect(stepLatex(freshRuntime.store.getState().doc.exercises[0]!.steps[0]!)).not.toContain('9');
    freshView.unmount();
  });

  it('does not leave duplicate runtimes or window listeners after exit and re-entry', async () => {
    const originalAdd = window.addEventListener.bind(window);
    const originalRemove = window.removeEventListener.bind(window);
    const active = new Set<unknown>();
    vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, listener: EventListenerOrEventListenerObject, options?: unknown) => {
      if (type === 'pagehide') active.add(listener);
      return originalAdd(type, listener, options as EventListenerOptions);
    }) as typeof window.addEventListener);
    vi.spyOn(window, 'removeEventListener').mockImplementation(((type: string, listener: EventListenerOrEventListenerObject, options?: unknown) => {
      if (type === 'pagehide') active.delete(listener);
      return originalRemove(type, listener, options as EventListenerOptions);
    }) as typeof window.removeEventListener);

    const firstView = await importBankAndStartPractice('all');
    const baseListeners = active.size;
    expect(baseListeners).toBeGreaterThan(0);
    firstView.unmount();
    await waitFor(() => expect(active.size).toBe(0));

    const secondView = render(<OfflinePracticeEnvironment onExit={vi.fn()} />);
    expect(await screen.findByText(/بانک ذخیره‌شده بازیابی شد/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'شروع تمرین با همهٔ سؤال‌ها' }));
    expect(await screen.findByText('جمع کسرها')).toBeTruthy();
    expect(active.size).toBe(baseListeners);
    secondView.unmount();
    await waitFor(() => expect(active.size).toBe(0));
  });

  it('flushes the last unsaved change when leaving practice before the debounce fires', async () => {
    const view = await importBankAndStartPractice('all');
    const runtime = createdRuntimes.at(-1)!;
    act(() => { runtime.store.dispatch(actions.command({ type: 'digit', value: '9' })); });
    view.unmount();
    await waitFor(() => expect(getLearningStorage().getItem(OFFLINE_PRACTICE_SESSION_KEY)).toContain('9'), { timeout: 500 });
  });

  it('shows a visible error when the offline session write fails instead of implying it was saved', async () => {
    const view = await importBankAndStartPractice('all');
    const originalSetItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function mockedSetItem(this: Storage, key: string, value: string) {
      if (key === OFFLINE_PRACTICE_SESSION_KEY) throw new Error('quota exceeded');
      return originalSetItem.call(this, key, value);
    });
    const runtime = createdRuntimes.at(-1)!;
    act(() => { runtime.store.dispatch(actions.command({ type: 'digit', value: '9' })); });
    await waitFor(() => expect(screen.getAllByRole('alert').some(alert => /ذخیره/.test(alert.textContent ?? ''))).toBe(true), { timeout: 2500 });
    expect(screen.queryByText(/ذخیره شد/)).toBeNull();
    view.unmount();
  });

  it('pauses the browser sync runtime while practice is open and re-enables it after exit', async () => {
    const runtimeStub = { start: vi.fn(async () => undefined), stop: vi.fn(), started: true };
    setDefaultSyncRuntime(runtimeStub as unknown as BrowserSyncRuntime);
    try {
      render(<div id="math-scratchpad-redux"><Provider store={makeStore(initialState())}><App /></Provider></div>);
      fireEvent.click(screen.getByRole('button', { name: 'Exercise menu' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /تمرین سخت آفلاین/ }));
      expect(await screen.findByText(/فایل بانک سؤال را از دستگاه انتخاب کنید/)).toBeTruthy();
      expect(runtimeStub.stop).toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: /بازگشت به دفترچه/ }));
      await waitFor(() => expect(runtimeStub.start).toHaveBeenCalled());
    } finally {
      setDefaultSyncRuntime(undefined as unknown as BrowserSyncRuntime);
    }
  });

  it('imports a local file, practices, exports and wipes only its own records on finish', async () => {
    const fetchMock = vi.fn(async () => { throw new Error('network disabled'); });
    vi.stubGlobal('fetch', fetchMock);
    const onExit = vi.fn();
    const { unsubscribe } = (() => { const unsub = subscribeToLearnEvents(() => { throw new Error('offline practice must not emit learning events'); }); return { unsubscribe: unsub }; })();
    try {
      const view = await importBankAndStartPractice('hard', onExit);

      const finish = screen.queryByRole('button', { name: /پایان و پاک‌کردن تمرین/ });
      expect(finish).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Exercise menu' }));
      fireEvent.click(menuAction('Export for tutor (JSON)'));
      await screen.findByRole('button', { name: /پایان و پاک‌کردن تمرین/ });

      fireEvent.click(screen.getByRole('button', { name: /پایان و پاک‌کردن تمرین/ }));
      fireEvent.click(await screen.findByRole('button', { name: 'پاک‌کردن تمرین' }));
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(onExit).toHaveBeenCalledTimes(1);
      expect(readOfflineBank()).toBeNull();
      expect(getLearningStorage().getItem(OFFLINE_PRACTICE_SESSION_KEY)).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });
});
