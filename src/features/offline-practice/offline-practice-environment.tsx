import { useEffect, useRef, useState } from 'react';
import { CloudUpload, FileWarning, LogOut, Trash2, WifiOff } from 'lucide-react';
import { App } from '../../App';
import { actions } from '../../store';
import { Button } from '../../shared/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../shared/ui/dialog';
import { Provider } from '../../app/store-provider';
import { initialKeyboardOpen } from '../../shared/lib/ui-prefs';
import { bankDocument } from '../drive-bank/drive-bank';
import { clearOfflinePracticeData, hardQuestions, importOfflineBankFile, readOfflineBank, summarizeOfflineBank, type OfflineBankRecord, type OfflineBankSummary } from './offline-practice';
import { createOfflinePracticeStore, type OfflinePracticeContext, type OfflinePracticeRuntime } from './offline-practice-store';

type Cleanup = { cleared: string[]; remaining: string[]; error: string };

/**
 * Self-contained local environment: import a bank JSON file, practice with the
 * regular editor, export for the tutor, then wipe only its own records. The
 * component never touches the Drive panel, the sync runtime or the outbox.
 */
export function OfflinePracticeEnvironment({ onExit }: { onExit: () => void }) {
  const [record, setRecord] = useState<OfflineBankRecord | null>(null), [summary, setSummary] = useState<OfflineBankSummary | null>(null);
  const [message, setMessage] = useState('فایل بانک سؤال را از دستگاه انتخاب کنید. هیچ داده‌ای ارسال نمی‌شود.');
  const [error, setError] = useState(''), [saveError, setSaveError] = useState(''), [busy, setBusy] = useState(false), [exported, setExported] = useState(false);
  const [confirming, setConfirming] = useState(false), [cleanup, setCleanup] = useState<Cleanup | null>(null);
  const runtimeRef = useRef<OfflinePracticeRuntime | null>(null);
  const contextRef = useRef<OfflinePracticeContext | null>(null);
  const started = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const saved = readOfflineBank();
    if (!saved) return;
    setRecord(saved);
    setSummary(summarizeOfflineBank(saved.bank, saved.version));
    setMessage('بانک ذخیره‌شده بازیابی شد. می‌توانید تمرین را ادامه دهید.');
  }, []);
  // Leaving the environment (or closing the page mid-practice) must not lose the
  // last unsaved change: flush it, then dispose timers and listeners exactly once.
  useEffect(() => () => {
    const runtime = runtimeRef.current;
    runtimeRef.current = null;
    if (runtime) void runtime.flush().finally(() => runtime.dispose());
  }, []);
  function startPractice(bank: OfflineBankRecord, selection: OfflinePracticeContext['selection']) {
    const context: OfflinePracticeContext = { bankId: bank.bank.bank_id, version: bank.version, selection };
    let runtime = runtimeRef.current;
    if (runtime && !sameContext(contextRef.current, context)) {
      runtime.dispose();
      runtime = null;
    }
    if (!runtime) {
      runtime = createOfflinePracticeStore(context, { onSaveError: setSaveError });
      runtimeRef.current = runtime;
      contextRef.current = context;
    }
    if (!started.current) {
      const state = runtime.store.getState();
      if (state.doc.session?.bankId !== context.bankId || state.doc.session?.bankVersion !== context.version) {
        const doc = bankDocument(bank.bank, bank.version, selection === 'hard' ? hardQuestions(bank.bank) : undefined);
        runtime.store.dispatch(actions.load({ doc }));
        runtime.store.dispatch(actions.keyboard(initialKeyboardOpen(false)));
        setExported(false);
      }
      started.current = true;
    }
    setRecord(bank);
    setSummary(summarizeOfflineBank(bank.bank, bank.version));
  }
  async function importFile(file: File | undefined) {
    if (!file || busy) return;
    setBusy(true); setError('');
    try {
      const result = await importOfflineBankFile(file);
      setRecord(result.record);
      setSummary(summarizeOfflineBank(result.record.bank, result.record.version));
      setMessage(result.saved ? 'بانک معتبر شد و به‌صورت محلی ذخیره شد. نوع تمرین را انتخاب کنید.' : `بانک معتبر شد. ${result.warning}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'فایل بانک خوانده نشد.');
      setMessage('فایل بانک سؤال را از دستگاه انتخاب کنید. هیچ داده‌ای ارسال نمی‌شود.');
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  }
  async function finishAndClear() {
    setConfirming(false);
    setBusy(true);
    try {
      await runtimeRef.current?.flush();
      const result = await clearOfflinePracticeData(record?.bank.bank_id);
      runtimeRef.current?.dispose();
      runtimeRef.current = null;
      contextRef.current = null;
      started.current = false;
      setCleanup(result);
      if (!result.remaining.length && !result.error) {
        setRecord(null); setSummary(null); setExported(false); setSaveError('');
        setMessage('تمرین پایان یافت و همهٔ داده‌های محلی آن پاک شد.');
        onExit();
      }
    } finally {
      setBusy(false);
    }
  }
  const practice = !!record && !!runtimeRef.current;
  return (
    <div className="offline-practice" lang="fa" dir="rtl">
      <div className="offline-practice-bar" role="region" aria-label="تمرین سخت آفلاین">
        <span className="offline-practice-badge"><WifiOff aria-hidden="true" /> محلی · آفلاین</span>
        <strong>تمرین سخت آفلاین</strong>
        <span className="small offline-practice-scope">تمام داده‌ها فقط در این مرورگر می‌مانند؛ چیزی به سرور، Google Drive یا Notion ارسال نمی‌شود.</span>
        <span className="toolbar">
          {practice && exported && <Button variant="default" disabled={busy} onClick={() => setConfirming(true)}><Trash2 aria-hidden="true" />پایان و پاک‌کردن تمرین</Button>}
          <Button disabled={busy} onClick={onExit}><LogOut aria-hidden="true" />بازگشت به دفترچه</Button>
        </span>
      </div>
      {(saveError || (cleanup && (cleanup.remaining.length > 0 || cleanup.error))) && (
        <p role="alert" className="offline-practice-error">
          {saveError}
          {cleanup && (cleanup.remaining.length > 0 || cleanup.error) && <> پاک‌سازی کامل تأیید نشد؛ {cleanup.error} این داده‌ها باقی مانده‌اند: <bdi dir="ltr">{cleanup.remaining.join('، ')}</bdi></>}
        </p>
      )}
      {!practice && <section className="offline-practice-setup" aria-label="ورود بانک سؤال">
        <p role="status" aria-live="polite">{message}</p>
        {error && <p role="alert" className="offline-practice-error"><FileWarning aria-hidden="true" /> {error}</p>}
        <input ref={fileInput} type="file" accept="application/json,.json" hidden aria-label="انتخاب فایل بانک سؤال" onChange={event => { void importFile(event.target.files?.[0]); }} />
        <Button variant="default" disabled={busy} onClick={() => fileInput.current?.click()}><CloudUpload aria-hidden="true" />انتخاب فایل بانک (JSON)</Button>
        {summary && record && <div className="offline-practice-preview">
          <p>بانک <bdi dir="ltr">{summary.bankId}</bdi> · نسخه <bdi dir="ltr">{summary.version}</bdi></p>
          <p>{summary.total} سؤال — ساده: {summary.byDifficulty.easy} · متوسط: {summary.byDifficulty.medium} · سخت: {summary.byDifficulty.hard}{summary.byDifficulty.untagged ? ` · بدون سطح: ${summary.byDifficulty.untagged}` : ''}</p>
          {summary.warnings.length > 0 && <details><summary>نکته‌های اعتبارسنجی ({summary.warnings.length})</summary><ul>{summary.warnings.map((warning, index) => <li key={index}><bdi dir="auto">{warning}</bdi></li>)}</ul></details>}
          <div className="toolbar">
            <Button variant="default" disabled={busy} onClick={() => startPractice(record, 'all')}>شروع تمرین با همهٔ سؤال‌ها</Button>
            {summary.hard > 0 && <Button disabled={busy} onClick={() => startPractice(record, 'hard')}>تمرین فقط {summary.hard} سؤال سخت</Button>}
          </div>
        </div>}
      </section>}
      {practice && record && runtimeRef.current && (
        <Provider store={runtimeRef.current.store}>
          <App offlinePractice onOfflineExported={() => setExported(true)} />
        </Provider>
      )}
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent aria-describedby="offline-finish-description">
          <DialogTitle>پایان و پاک‌کردن تمرین؟</DialogTitle>
          <DialogDescription id="offline-finish-description">
            بانک واردشده، پاسخ‌ها، مراحل، پیشرفت و زمان‌سنج همین تمرین از این مرورگر پاک می‌شود. نشست عادی و داده‌های دیگر دست‌نخورده می‌مانند. خروجی‌ای که کپی یا دانلود کرده‌اید خارج از کنترل اپ است.
          </DialogDescription>
          <div className="dialog-actions">
            <Button onClick={() => setConfirming(false)}>انصراف</Button>
            <Button variant="default" disabled={busy} onClick={() => { void finishAndClear(); }}>پاک‌کردن تمرین</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function sameContext(a: OfflinePracticeContext | null, b: OfflinePracticeContext): boolean {
  return !!a && a.bankId === b.bankId && a.version === b.version && a.selection === b.selection;
}
