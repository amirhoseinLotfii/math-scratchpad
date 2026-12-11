import { flushLearningStorage, getLearningStorage } from '../../sync/browser-db';
import { EMPTY_BANK, parseBankText, snapshotVersion, type BankQuestion, type DriveBank } from '../drive-bank/drive-bank';
import type { Difficulty } from '../lessons/types';

/** Local-only hard-practice environment. Nothing in this module talks to Drive, the Worker or Notion. */
export const OFFLINE_PRACTICE_BANK_KEY = 'math-scratchpad-offline-practice-bank-v1';
export const OFFLINE_PRACTICE_SESSION_KEY = 'math-scratchpad-offline-practice-session-v1';
/** Mirrors parseBankText's Drive-file budget so a local file cannot exhaust storage either. */
const MAX_BANK_FILE_BYTES = 1_000_000;
const BANK_RECORD_SCHEMA = 1;
export type OfflineBankRecord = { bank: DriveBank; version: string; savedAt: string };
export type OfflineBankSummary = {
  bankId: string; version: string; total: number; hard: number; warnings: string[];
  byDifficulty: { easy: number; medium: number; hard: number; untagged: number };
};

function storage(): Storage | undefined {
  try { return getLearningStorage(); } catch { return undefined; }
}

/** Reads a bank JSON file from the device. Google sign-in is never involved. */
export async function importOfflineBankFile(file: File): Promise<{ record: OfflineBankRecord; saved: boolean; warning: string }> {
  if (!file) throw Error('فایلی انتخاب نشده است.');
  if (file.size > MAX_BANK_FILE_BYTES) throw Error('حجم فایل بانک بیش از حد مجاز است (حداکثر ۱ مگابایت).');
  const parsed = parseBankText(await file.text());
  if (parsed === EMPTY_BANK || !parsed.questions.length) throw Error('این فایل بانک هیچ سؤالی ندارد.');
  const version = await snapshotVersion(parsed);
  const record: OfflineBankRecord = { bank: parsed, version, savedAt: new Date().toISOString() };
  return { record, ...saveOfflineBank(record) };
}

export function saveOfflineBank(record: OfflineBankRecord): { saved: boolean; warning: string } {
  const target = storage();
  if (!target) return { saved: false, warning: 'ذخیره‌سازی مرورگر در دسترس نیست؛ تمرین فقط تا بستن صفحه باقی می‌ماند.' };
  try {
    target.setItem(OFFLINE_PRACTICE_BANK_KEY, JSON.stringify({ schemaVersion: BANK_RECORD_SCHEMA, ...record }));
    return { saved: true, warning: '' };
  } catch {
    return { saved: false, warning: 'ذخیرهٔ محلی بانک ممکن نشد؛ تمرین فقط تا بستن صفحه باقی می‌ماند.' };
  }
}

/** Returns the saved bank, or null when nothing valid is stored. A corrupt record is reported, never crash-mounted. */
export function readOfflineBank(): OfflineBankRecord | null {
  const target = storage();
  const raw = target?.getItem(OFFLINE_PRACTICE_BANK_KEY);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as { schemaVersion?: number; bank?: DriveBank; version?: string; savedAt?: string };
    if (value.schemaVersion !== BANK_RECORD_SCHEMA || !value.bank || !Array.isArray(value.bank.questions) || typeof value.version !== 'string') return null;
    return { bank: value.bank, version: value.version, savedAt: value.savedAt ?? '' };
  } catch {
    return null;
  }
}

export function summarizeOfflineBank(bank: DriveBank, version: string): OfflineBankSummary {
  const byDifficulty = { easy: 0, medium: 0, hard: 0, untagged: 0 };
  for (const question of bank.questions) {
    const difficulty = question.difficulty;
    if (difficulty === 3) byDifficulty.hard += 1;
    else if (difficulty === 2) byDifficulty.medium += 1;
    else if (difficulty === 1) byDifficulty.easy += 1;
    else byDifficulty.untagged += 1;
  }
  return { bankId: bank.bank_id, version, total: bank.questions.length, hard: byDifficulty.hard, byDifficulty, warnings: bank.parseWarnings ?? [] };
}

/** Difficulty 3 is the "hard" tier; untagged questions stay out of the hard-only batch. */
export function hardQuestions(bank: DriveBank): BankQuestion[] {
  return bank.questions.filter(question => question.difficulty === 3);
}

/** Keys owned by the offline environment only: the imported bank, the isolated session and the bank-scoped UI preference. */
export function offlinePracticeStorageKeys(bankId?: string): string[] {
  const keys = [OFFLINE_PRACTICE_BANK_KEY, OFFLINE_PRACTICE_SESSION_KEY];
  if (bankId) keys.push(`math-scratchpad-ui:workspace-template:v1:${encodeURIComponent(bankId)}:general`);
  return keys;
}

/** Removes every app-controlled record of this offline practice. Returns keys that could not be removed, if any. */
export async function clearOfflinePracticeData(bankId?: string): Promise<{ cleared: string[]; remaining: string[] }> {
  const target = storage();
  const keys = offlinePracticeStorageKeys(bankId);
  const cleared: string[] = [], remaining: string[] = [];
  if (target) {
    for (const key of keys) {
      try { target.removeItem(key); } catch { /* verified below */ }
    }
    await flushLearningStorage().catch(() => undefined);
    for (const key of keys) {
      if (safeGet(target, key) === null) cleared.push(key);
      else remaining.push(key);
    }
  } else {
    remaining.push(...keys);
  }
  return { cleared, remaining };
}

function safeGet(target: Storage, key: string): string | null {
  try { return target.getItem(key); } catch { return 'unreadable'; }
}
