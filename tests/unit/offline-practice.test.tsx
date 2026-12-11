import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ExerciseMenu } from '../../src/app/exercise-menu';
import { createRef } from 'react';
import {
  OFFLINE_PRACTICE_BANK_KEY,
  OFFLINE_PRACTICE_SESSION_KEY,
  clearOfflinePracticeData,
  hardQuestions,
  importOfflineBankFile,
  offlinePracticeStorageKeys,
  readOfflineBank,
  summarizeOfflineBank,
} from '../../src/features/offline-practice/offline-practice';
import { createOfflinePracticeStore } from '../../src/features/offline-practice/offline-practice-store';
import { registerOfflineShell } from '../../src/features/offline-practice/register-offline-shell';
import { actions } from '../../src/store';
import { stepLatex } from '../../src/model';
import { findForbiddenKey } from '../../src/features/drive-bank/drive-bank';
import { SESSION_KEY } from '../../src/features/session/persistence/persistent-store';
import { getLearningStorage } from '../../src/sync/browser-db';

const BANK_JSON = (extra: Record<string, unknown> = {}) => JSON.stringify({
  schema_version: 'math-scratchpad.bank/1.0',
  bank_id: 'OFF',
  version: 'v1',
  questions: [
    { id: 'q1', mode: 'math', source: '1+1', difficulty: 1, prompt: 'حاصل را بیابید.' },
    { id: 'q2', mode: 'math', source: '12*7', difficulty: 2 },
    { id: 'q3', mode: 'math', source: '\\frac{3}{4}+\\frac{5}{6}', difficulty: 3 },
    { id: 'q3', mode: 'math', source: 'duplicate-id', difficulty: 3, answer: '42', solution: 'steps' },
    { id: 'q4', mode: 'text', source: 'توضیح بده', difficulty: 3 },
    extra,
  ].filter(question => Object.keys(question).length > 0),
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  const storage = getLearningStorage();
  for (const key of [OFFLINE_PRACTICE_BANK_KEY, OFFLINE_PRACTICE_SESSION_KEY]) storage.removeItem(key);
});

function bankFile(json = BANK_JSON()) {
  const file = new File([json], 'bank.json', { type: 'application/json' });
  if (typeof file.text !== 'function') Object.defineProperty(file, 'text', { value: async () => json });
  return file;
}

describe('offline practice bank import', () => {
  it('imports a local bank file without any network use and strips answer-like fields', async () => {
    const result = await importOfflineBankFile(bankFile());
    expect(result.saved).toBe(true);
    expect(result.warning).toBe('');
    expect(result.record.bank.questions.map(question => question.id)).toEqual(['q1', 'q2', 'q3', 'q4']);
    expect(result.record.bank.parseWarnings?.some(warning => warning.includes('duplicate question id q3'))).toBe(true);
    expect(findForbiddenKey(result.record.bank)).toBeNull();
    const saved = readOfflineBank();
    expect(saved?.bank.bank_id).toBe('OFF');
    expect(saved?.version).toBe(result.record.version);
  });

  it('rejects corrupt JSON, empty banks and oversized files with clear messages', async () => {
    await expect(importOfflineBankFile(bankFile('{not json'))).rejects.toThrow(/not valid JSON/);
    await expect(importOfflineBankFile(bankFile(JSON.stringify({ schema_version: 'math-scratchpad.bank/1.0', bank_id: 'E', version: 'v', questions: [] })))).rejects.toThrow(/هیچ سؤالی ندارد/);
    await expect(importOfflineBankFile(bankFile('x'.repeat(1_000_001)))).rejects.toThrow(/بیش از حد مجاز/);
  });

  it('summarizes counts and difficulty and selects hard questions', async () => {
    const { record } = await importOfflineBankFile(bankFile());
    const summary = summarizeOfflineBank(record.bank, record.version);
    expect(summary.total).toBe(4);
    expect(summary.byDifficulty).toEqual({ easy: 1, medium: 1, hard: 2, untagged: 0 });
    expect(summary.warnings.length).toBeGreaterThan(0);
    expect(hardQuestions(record.bank).map(question => question.id)).toEqual(['q3', 'q4']);
  });
});

describe('offline practice isolated store', () => {
  it('restores the offline session after a reload-style re-creation', async () => {
    const context = { bankId: 'OFF', version: 'v1', selection: 'hard' as const };
    const first = createOfflinePracticeStore(context);
    first.store.dispatch(actions.command({ type: 'digit', value: '7' }));
    await first.flush();
    const second = createOfflinePracticeStore(context);
    const restored = second.store.getState().doc.exercises[0]!.steps[0]!;
    expect(stepLatex(restored)).toContain('7');
    first.dispose();
    second.dispose();
  });

  it('resumes only when the bank id, version and selection all match the practice context', async () => {
    const context = { bankId: 'OFF', version: 'v1', selection: 'hard' as const };
    const first = createOfflinePracticeStore(context);
    first.store.dispatch(actions.command({ type: 'digit', value: '7' }));
    await first.flush();

    const sameContext = createOfflinePracticeStore(context);
    expect(stepLatex(sameContext.store.getState().doc.exercises[0]!.steps[0]!)).toContain('7');
    sameContext.dispose();

    const versionChanged = createOfflinePracticeStore({ ...context, version: 'v2' });
    expect(stepLatex(versionChanged.store.getState().doc.exercises[0]!.steps[0]!)).not.toContain('7');
    versionChanged.dispose();

    const selectionChanged = createOfflinePracticeStore({ ...context, selection: 'all' as const });
    expect(stepLatex(selectionChanged.store.getState().doc.exercises[0]!.steps[0]!)).not.toContain('7');
    selectionChanged.dispose();

    const bankChanged = createOfflinePracticeStore({ ...context, bankId: 'OTHER' });
    expect(stepLatex(bankChanged.store.getState().doc.exercises[0]!.steps[0]!)).not.toContain('7');
    bankChanged.dispose();
    first.dispose();
  });
});

describe('offline practice cleanup isolation', () => {
  it('removes only the offline practice records and keeps the regular session', async () => {
    const storage = getLearningStorage();
    storage.setItem(SESSION_KEY, '{"regular":"session"}');
    storage.setItem('math-scratchpad-ui:workspace-template:v1:OFF:general', 'functions');
    await importOfflineBankFile(bankFile());
    const { cleared, remaining } = await clearOfflinePracticeData('OFF');
    expect(remaining).toEqual([]);
    expect(cleared).toEqual(offlinePracticeStorageKeys('OFF'));
    expect(storage.getItem(SESSION_KEY)).toBe('{"regular":"session"}');
    for (const key of cleared) expect(storage.getItem(key)).toBeNull();
  });

  it('reports keys it could not remove instead of claiming success', async () => {
    const storage = getLearningStorage();
    storage.setItem(OFFLINE_PRACTICE_BANK_KEY, 'x');
    const spy = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
    try {
      const { remaining } = await clearOfflinePracticeData();
      expect(remaining).toContain(OFFLINE_PRACTICE_BANK_KEY);
    } finally {
      spy.mockRestore();
      storage.removeItem(OFFLINE_PRACTICE_BANK_KEY);
    }
  });
});

describe('offline app-shell registration', () => {
  it('registers the service worker only in production builds, never in dev or tests', () => {
    const register = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register } });
    try {
      const env = import.meta.env as { PROD?: boolean };
      const previousProd = env.PROD;
      try {
        env.PROD = false;
        registerOfflineShell();
        expect(register).not.toHaveBeenCalled();
        env.PROD = true;
        registerOfflineShell();
        expect(register).toHaveBeenCalledTimes(1);
      } finally {
        env.PROD = previousProd;
      }
    } finally {
      delete (navigator as { serviceWorker?: unknown }).serviceWorker;
    }
  });
});

const baseActions = {
  onCheckCopy: () => undefined, onExportTutor: () => undefined, onOpenDriveBank: () => undefined, onNewProblem: () => undefined,
  onToggleSkip: () => undefined, onLessons: () => undefined, onOpenOfflinePractice: () => undefined, onEditScales: () => undefined,
  onEndSession: () => undefined, onResetSession: () => undefined, onShortcuts: () => undefined, onCloudPreview: () => undefined,
  onResetAll: () => undefined, onStartFractions: () => undefined, onStartDiagnostic: () => undefined, onUseExample: () => undefined,
  onUseCurrentExpression: () => undefined, onCopySession: () => undefined, onDownloadBackup: () => undefined, onImportFile: () => undefined,
  onImportJson: () => undefined, onOpenSync: () => undefined,
};

function renderMenu({ offline = false, onOpenOfflinePractice }: { offline?: boolean; onOpenOfflinePractice?: () => void } = {}) {
  const invokerRef = createRef<HTMLButtonElement>();
  render(<ExerciseMenu open setOpen={() => undefined} invokerRef={invokerRef} skipped={false} session={undefined} syncPanelOpen={false} setup={false} backup={false} offline={offline} actions={{ ...baseActions, onOpenOfflinePractice: onOpenOfflinePractice ?? baseActions.onOpenOfflinePractice }} />);
}

describe('exercise menu entry point', () => {
  it('offers the offline hard practice entry and forwards the action', () => {
    const onOpenOfflinePractice = vi.fn();
    renderMenu({ onOpenOfflinePractice });
    fireEvent.click(screen.getByRole('menuitem', { name: /تمرین سخت آفلاین/ }));
    expect(onOpenOfflinePractice).toHaveBeenCalledTimes(1);
  });

  it('hides cloud, drive, lesson and danger entries while inside the offline environment', () => {
    renderMenu({ offline: true });
    expect(screen.queryByRole('menuitem', { name: /Google Drive · Question bank/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Cloud sync and migration/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Lessons' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Reset all local storage/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Start 30-question diagnostic/ })).toBeNull();
  });
});
