import { flushLearningStorage, getLearningStorage } from '../../sync/browser-db';
import { validateSession } from '../../persistence';
import { initialState, makeStore, type ScratchState, type ScratchStore } from '../../store';
import { clampRestoredTimers } from '../session/timer-continuity';
import { initialKeyboardOpen } from '../../shared/lib/ui-prefs';
import { isoLocal } from '../../model';
import { OFFLINE_PRACTICE_SESSION_KEY } from './offline-practice';

/** Debounced autosave cadence, same as the main notebook. */
const PERSIST_DEBOUNCE_MS = 800;
const SESSION_RECORD_SCHEMA = 1;
type SessionRecord = { schemaVersion: typeof SESSION_RECORD_SCHEMA; savedAt: string; doc: ScratchState['doc']; prefs: ScratchState['prefs']; keyboardOpen: boolean };

function storage(): Storage | undefined {
  try { return getLearningStorage(); } catch { return undefined; }
}

function restoreState(): ScratchState {
  const fresh = initialState();
  const raw = storage()?.getItem(OFFLINE_PRACTICE_SESSION_KEY);
  if (!raw) return fresh;
  try {
    const record = JSON.parse(raw) as SessionRecord;
    if (record.schemaVersion !== SESSION_RECORD_SCHEMA || !record.doc) return fresh;
    const saved = validateSession({ version: 2, doc: record.doc, prefs: record.prefs });
    return {
      ...fresh,
      doc: clampRestoredTimers(saved.doc, Date.now()),
      prefs: saved.prefs ?? fresh.prefs,
      keyboardOpen: initialKeyboardOpen(record.keyboardOpen ?? false),
    };
  } catch {
    return fresh;
  }
}

export type OfflinePracticeRuntime = ReturnType<typeof createOfflinePracticeStore>;
/**
 * A second editor store for the offline practice environment. It persists to its
 * own key and never joins the main session's conflict resolution, emergency
 * journal, server snapshot protocol or outbox — those belong to online sync.
 */
export function createOfflinePracticeStore(): { store: ScratchStore; flush: () => Promise<void>; dispose: () => void } {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> = Promise.resolve();
  let pending: SessionRecord | null = null;
  const store = makeStore(restoreState());
  const snapshot = (state: ScratchState): SessionRecord => ({ schemaVersion: SESSION_RECORD_SCHEMA, savedAt: isoLocal(), doc: state.doc, prefs: state.prefs, keyboardOpen: state.keyboardOpen });
  async function flush() {
    if (timeout !== undefined) { clearTimeout(timeout); timeout = undefined; }
    const record = pending;
    if (!record) { await flushLearningStorage().catch(() => undefined); return; }
    pending = null;
    inFlight = (async () => {
      const target = storage();
      if (!target) return;
      try {
        target.setItem(OFFLINE_PRACTICE_SESSION_KEY, JSON.stringify(record));
        await flushLearningStorage();
      } catch { /* The environment surfaces storage failure through its own status; editing stays in memory. */ }
    })();
    await inFlight;
  }
  const unsubscribe = store.subscribe(state => {
    pending = snapshot(state);
    if (timeout === undefined) timeout = setTimeout(() => { timeout = undefined; void flush(); }, PERSIST_DEBOUNCE_MS);
  });
  const pagehide = () => { void flush(); };
  const visibilitychange = () => { if (document.visibilityState === 'hidden') void flush(); };
  window.addEventListener('pagehide', pagehide);
  document.addEventListener('visibilitychange', visibilitychange);
  return {
    store,
    flush,
    dispose: () => {
      unsubscribe();
      if (timeout !== undefined) clearTimeout(timeout);
      window.removeEventListener('pagehide', pagehide);
      document.removeEventListener('visibilitychange', visibilitychange);
    },
  };
}
