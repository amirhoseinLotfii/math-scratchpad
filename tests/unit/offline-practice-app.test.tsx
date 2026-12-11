import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from '../../src/app/store-provider';
import { App } from '../../src/App';
import { actions, initialState, makeStore } from '../../src/store';
import { bankDocument, validateBank } from '../../src/features/drive-bank/drive-bank';
import { buildTutorExport } from '../../src/features/session/export/tutor-export';
import { subscribeToLearnEvents, resetLearnEventRuntimeForTests } from '../../src/sync/events';
import { memoryOutboxRecords } from '../../src/sync/browser-db';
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
    { id: 'h2', mode: 'text', source: 'روش حل را توضیح بده', difficulty: 3 },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetLearnEventRuntimeForTests();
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
  it('imports a local file, practices, exports and wipes only its own records on finish', async () => {
    const json = JSON.stringify(BANK);
    const file = new File([json], 'bank.json', { type: 'application/json' });
    if (typeof file.text !== 'function') Object.defineProperty(file, 'text', { value: async () => json });
    const fetchMock = vi.fn(async () => { throw new Error('network disabled'); });
    vi.stubGlobal('fetch', fetchMock);
    const onExit = vi.fn();
    const { unsubscribe } = (() => { const unsub = subscribeToLearnEvents(() => { throw new Error('offline practice must not emit learning events'); }); return { unsubscribe: unsub }; })();
    try {
      const view = render(<OfflinePracticeEnvironment onExit={onExit} />);
      fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [file] } });
      expect(await screen.findByText('جمع کسرها')).toBeTruthy();
      expect(screen.getAllByText('محلی · آفلاین').length).toBeGreaterThan(0);
      expect(screen.getByText('جمع کسرها')).toBeTruthy();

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
