import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { env, reset, runInDurableObject } from 'cloudflare:test';
import { generateKeyPair, SignJWT } from 'jose';
import type { JWTVerifyGetKey } from 'jose';
import { verifyGoogleIdToken } from '../src/auth';
import { createApp, type IdTokenVerifier } from '../src/index';
import type { GoogleIdentity, WorkerEnv } from '../src/env';
import { DriveMirrorError } from '../src/google-drive';
import { DRIVE_MIRROR_STRATEGY } from '../src/immutable-snapshot';
import { LEARNING_RESET_EPOCH, LEARNING_RESET_EPOCH_HEADER } from '../../src/sync/learning-reset-epoch';

const OWNER_EMAIL = 'amirhoseinlotfalizadeprogramer@gmail.com';
const CLIENT_ID = 'test-google-client.apps.googleusercontent.com';
const ALLOWED_ORIGIN = 'https://amirhoseinlotfii.github.io';
const OWNER: GoogleIdentity = { sub: 'google-subject-for-test', email: OWNER_EMAIL, email_verified: true };
const testEnv = env as unknown as WorkerEnv;

const validVerifier: IdTokenVerifier = async token => {
  if (token !== 'valid-test-token') throw new Error('Invalid test token.');
  return OWNER;
};

function makeEvent(id = crypto.randomUUID()) {
  return {
    id,
    schema: 1,
    ts: new Date().toISOString(),
    deviceId: crypto.randomUUID(),
    bankVersion: 'v21',
    session: 'test-session',
    chapter: 1,
    lesson: '1.1',
    section: '1.1',
    concept: 'relations',
    type: 'lesson_open',
  };
}

function call(
  app: ReturnType<typeof createApp>,
  path: string,
  options: { method?: string; token?: string; origin?: string; body?: unknown; extraHeaders?: Record<string, string> } = {},
) {
  const headers = new Headers(options.extraHeaders);
  if (options.token) headers.set('Authorization', `Bearer ${options.token}`);
  if (options.origin) headers.set('Origin', options.origin);
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  return app.fetch(new Request(`https://worker.test${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  }), testEnv);
}

function eventBodyAtBytes(target: number) {
  const events = Array.from({ length: 50 }, () => ({ ...makeEvent(), questionText: 'x'.repeat(4_800) }));
  events[0] = { ...events[0], questionText: '' };
  const baseLength = new TextEncoder().encode(JSON.stringify({ events })).byteLength;
  const firstQuestionLength = target - baseLength;
  if (firstQuestionLength < 0 || firstQuestionLength > 8_000) throw new Error(`Cannot build a valid ${target}-byte event body.`);
  events[0] = { ...events[0], questionText: 'x'.repeat(firstQuestionLength) };
  const body = { events };
  if (new TextEncoder().encode(JSON.stringify(body)).byteLength !== target) throw new Error('Event body size calibration failed.');
  return body;
}

describe('Google ID token verification', () => {
  let privateKey: CryptoKey;
  let publicKey: CryptoKey;
  let resolver: JWTVerifyGetKey;

  beforeAll(async () => {
    ({ privateKey, publicKey } = await generateKeyPair('RS256'));
    resolver = async () => publicKey;
  });

  async function token(claims: Record<string, unknown> = {}, options: { audience?: string | string[]; issuer?: string; expires?: string | number } = {}) {
    return new SignJWT({ email: OWNER_EMAIL, email_verified: true, ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(options.issuer ?? 'https://accounts.google.com')
      .setAudience(options.audience ?? CLIENT_ID)
      .setSubject('google-subject-for-test')
      .setIssuedAt()
      .setExpirationTime(options.expires ?? '2m')
      .sign(privateKey);
  }

  it('accepts an RS256 token from Google with the configured audience and verified identity', async () => {
    const identity = await verifyGoogleIdToken(await token(), CLIENT_ID, resolver);
    expect(identity).toEqual(OWNER);
  });

  it.each([
    ['wrong audience', { audience: 'another-client.apps.googleusercontent.com' }],
    ['missing authorized party for multiple audiences', { audience: [CLIENT_ID, 'another-client.apps.googleusercontent.com'] }],
    ['wrong issuer', { issuer: 'https://attacker.example' }],
    ['expired token', { expires: 946684800 }],
  ])('rejects a token with %s', async (_reason, options) => {
    await expect(verifyGoogleIdToken(await token({}, options), CLIENT_ID, resolver)).rejects.toThrow();
  });

  it('rejects an authorized-party claim that does not match the configured client', async () => {
    await expect(verifyGoogleIdToken(
      await token({ azp: 'another-client.apps.googleusercontent.com' }, { audience: [CLIENT_ID, 'another-client.apps.googleusercontent.com'] }),
      CLIENT_ID,
      resolver,
    )).rejects.toThrow();
  });

  it('rejects malformed and oversized compact tokens before verification', async () => {
    await expect(verifyGoogleIdToken('not.a.jwt', CLIENT_ID, resolver)).rejects.toThrow();
    await expect(verifyGoogleIdToken('x'.repeat(10_001), CLIENT_ID, resolver)).rejects.toThrow();
  });

  it('rejects a token without Google verified-email claims', async () => {
    await expect(verifyGoogleIdToken(await token({ email_verified: false }), CLIENT_ID, resolver)).rejects.toThrow();
  });

  it('rejects a token with a bad signature', async () => {
    const otherPair = await generateKeyPair('RS256');
    const forged = await new SignJWT({ email: OWNER_EMAIL, email_verified: true })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer('https://accounts.google.com')
      .setAudience(CLIENT_ID)
      .setSubject('google-subject-for-test')
      .setIssuedAt()
      .setExpirationTime('2m')
      .sign(otherPair.privateKey);
    await expect(verifyGoogleIdToken(forged, CLIENT_ID, resolver)).rejects.toThrow();
  });
});

describe('Math Scratchpad sync Worker API and SQLite Durable Object', () => {
  it('keeps cron mirror syncs independent and returns only sanitized failures and request counts', async () => {
    const id = testEnv.EVENT_STORE.idFromName(OWNER_EMAIL.toLowerCase());
    const stub = testEnv.EVENT_STORE.get(id);
    const { runInDurableObject } = await import('cloudflare:test');
    await runInDurableObject(stub, async instance => {
      const target = instance as unknown as {
        syncDrive: () => Promise<unknown>;
        syncNotion: () => Promise<unknown>;
        fetch: (request: Request) => Promise<Response>;
        activeMirrorSubrequestBudget?: { used: number; limit: number };
        budgetedFetch: typeof fetch;
      };
      target.activeMirrorSubrequestBudget = { used: 40, limit: 40 };
      expect(() => target.budgetedFetch('https://example.test')).toThrow('subrequest_budget_exceeded');
      target.activeMirrorSubrequestBudget = undefined;
      const calls: string[] = [];
      target.syncDrive = async () => { calls.push('drive'); throw new Error('synthetic secret detail'); };
      target.syncNotion = async () => { calls.push('notion'); return { status: 'synced', pendingCount: 0 }; };

      const response = await target.fetch(new Request('https://event-store.internal/internal/sync-all', { method: 'POST' }));
      const body = await response.text();
      expect(response.status).toBe(200);
      expect(calls.sort()).toEqual(['drive', 'notion']);
      expect(body).toContain('"status":"error"');
      expect(body).toContain('"status":"synced"');
      expect(body).toContain('"subrequestsUsed":0');
      expect(body).toContain('"subrequestLimit":40');
      expect(body).not.toContain('synthetic secret detail');
    });
  });

  it('does not let a Drive timeout prevent Notion mirror work', async () => {
    const id = testEnv.EVENT_STORE.idFromName(OWNER_EMAIL.toLowerCase());
    const stub = testEnv.EVENT_STORE.get(id);
    const { runInDurableObject } = await import('cloudflare:test');
    await runInDurableObject(stub, async instance => {
      const target = instance as unknown as {
        env: WorkerEnv;
        notionClient?: unknown;
        syncDrive: () => Promise<unknown>;
        syncNotion: () => Promise<unknown>;
        alarm: () => Promise<void>;
      };
      const originalBindings = {
        GOOGLE_DRIVE_CLIENT_SECRET: target.env.GOOGLE_DRIVE_CLIENT_SECRET,
        GOOGLE_DRIVE_REFRESH_TOKEN: target.env.GOOGLE_DRIVE_REFRESH_TOKEN,
        NOTION_API_KEY: target.env.NOTION_API_KEY,
        notionClient: target.notionClient,
      };
      Object.assign(target.env, {
        GOOGLE_DRIVE_CLIENT_SECRET: 'test-not-secret',
        GOOGLE_DRIVE_REFRESH_TOKEN: 'test-not-token',
        NOTION_API_KEY: 'test-not-secret',
      });
      try {
        const calls: string[] = [];
        target.syncDrive = async () => { calls.push('drive'); throw new Error('timeout'); };
        target.syncNotion = async () => { calls.push('notion'); return {}; };
        await target.alarm();
        expect(calls).toContain('notion');
        expect(calls).toContain('drive');
      } finally {
        Object.assign(target.env, {
          GOOGLE_DRIVE_CLIENT_SECRET: originalBindings.GOOGLE_DRIVE_CLIENT_SECRET,
          GOOGLE_DRIVE_REFRESH_TOKEN: originalBindings.GOOGLE_DRIVE_REFRESH_TOKEN,
          NOTION_API_KEY: originalBindings.NOTION_API_KEY,
        });
        target.notionClient = originalBindings.notionClient;
      }
    });
  });

  afterEach(async () => reset());

  it('serves health and exact-origin CORS preflight; rejects other origins', async () => {
    const app = createApp(validVerifier);
    const health = await call(app, '/health', { origin: ALLOWED_ORIGIN });
    expect(health.status).toBe(200);
    expect(health.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
    expect(health.headers.get('Cache-Control')).toBe('no-store');
    await expect(health.json()).resolves.toMatchObject({
      ok: true,
      service: 'math-scratchpad-sync',
      driveStrategy: DRIVE_MIRROR_STRATEGY,
      signature: null,
    });
    const apiResponse = await call(app, '/sync', { token: 'valid-test-token', origin: ALLOWED_ORIGIN });
    expect(apiResponse.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);

    const preflight = await call(app, '/events', {
      method: 'OPTIONS', origin: ALLOWED_ORIGIN,
      extraHeaders: {
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type,idempotency-key,x-math-scratchpad-reset-epoch',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toContain(LEARNING_RESET_EPOCH_HEADER);
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toContain('Idempotency-Key');

    const foreign = await call(app, '/health', { origin: 'https://example.com' });
    expect(foreign.status).toBe(403);
    expect(foreign.headers.has('Access-Control-Allow-Origin')).toBe(false);
    const badPreflight = await call(app, '/events', { method: 'OPTIONS', origin: 'https://example.com' });
    expect(badPreflight.status).toBe(403);
  });

  it('reports the deployed release identity through /health', async () => {
    const app = createApp(validVerifier);
    const signedEnv = {
      ...testEnv,
      RELEASE_ENV: 'production',
      RELEASE_SHA: 'a'.repeat(40),
      RELEASE_SIGNATURE: 'b'.repeat(64),
    } as WorkerEnv;
    const response = await app.fetch(new Request('https://worker.test/health'), signedEnv);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      service: 'math-scratchpad-sync',
      env: 'production',
      sha: 'a'.repeat(40),
      signature: 'b'.repeat(64),
      driveStrategy: DRIVE_MIRROR_STRATEGY,
    });
  });

  it('requires a bearer ID token and the one configured owner email', async () => {
    const app = createApp(async token => {
      if (token === 'valid-test-token') return OWNER;
      if (token === 'other-owner-token') return { ...OWNER, email: 'other@example.com' };
      throw new Error('invalid token');
    });
    expect((await call(app, '/sync')).status).toBe(401);
    expect((await call(app, '/sync', { token: 'bad-token' })).status).toBe(401);
    expect((await call(app, '/sync', { token: 'other-owner-token' })).status).toBe(401);
    expect((await call(app, '/sync', { token: 'valid-test-token' })).status).toBe(200);
    const corsAuthFailure = await call(app, '/sync', { token: 'bad-token', origin: ALLOWED_ORIGIN });
    expect(corsAuthFailure.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
  });


  it('requires owner login and complete scope filters for the read-only reset preflight', async () => {
    const app = createApp(validVerifier);
    expect((await call(app, '/reset/preview?scope=all')).status).toBe(401);
    expect((await call(app, '/reset/preview?scope=unknown', { token: 'valid-test-token' })).status).toBe(400);
    expect((await call(app, '/reset/preview?scope=section&lesson=L1', { token: 'valid-test-token' })).status).toBe(400);
    expect((await call(app, '/reset/preview?scope=all&session=x', { token: 'valid-test-token' })).status).toBe(400);
    expect((await call(app, '/reset/preview?scope=session&session=x&lesson=ignored', { token: 'valid-test-token' })).status).toBe(400);
    expect((await call(app, '/reset/execute', { token: 'valid-test-token', body: {} })).status).toBe(400);
  });

  it('does not consume the event rate-limit window for the read-only reset preflight', async () => {
    const app = createApp(validVerifier);
    expect((await call(app, '/reset/preview?scope=all', { token: 'valid-test-token' })).status).toBe(200);
    for (let attempt = 0; attempt < 6; attempt += 1) {
      expect((await call(app, '/sync', { token: 'valid-test-token' })).status).toBe(attempt < 5 ? 200 : 429);
    }
  });

  it('does not bypass an exhausted rate window while checking reset preview read-only', async () => {
    const app = createApp(validVerifier);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await call(app, '/sync', { token: 'valid-test-token' })).status).toBe(200);
    }
    const preview = await call(app, '/reset/preview?scope=all', { token: 'valid-test-token' });
    expect(preview.status).toBe(429);
    const next = await call(app, '/sync', { token: 'valid-test-token' });
    expect(next.status).toBe(429);
  });

  it('keeps repeated reset previews free of table, rate-counter and alarm mutations', async () => {
    const app = createApp(validVerifier);
    const readState = () => runInDurableObject(testEnv.EVENT_STORE.get(testEnv.EVENT_STORE.idFromName(OWNER_EMAIL.toLowerCase())), async (_instance, state) => ({
      events: state.storage.sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM learning_events').one().count,
      appState: state.storage.sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM app_state').one().count,
      rateWindows: state.storage.sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM rate_windows').one().count,
      alarm: await state.storage.getAlarm(),
    }));
    const before = await readState();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await call(app, '/reset/preview?scope=all', { token: 'valid-test-token' })).status).toBe(200);
    }
    const after = await readState();
    expect(after).toEqual(before);
  });

  it('shows all-data reset impact but preserves the question bank config and server state', async () => {
    const app = createApp(validVerifier);
    await call(app, '/events', { token: 'valid-test-token', body: { events: [makeEvent()] } });
    await call(app, '/state', { token: 'valid-test-token', body: { key: 'math-scratchpad-drive-config-v1', value: '{"fileId":"bank-safe"}', revision: 0 } });
    await call(app, '/state', { token: 'valid-test-token', body: { key: 'math-scratchpad-session-v3', value: '{"draft":true}', revision: 0 } });
    const preview = await call(app, '/reset/preview?scope=all', { token: 'valid-test-token' });
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({
      readOnly: true, canExecute: false, scope: 'all', matchingEvents: 1, totalEvents: 1,
      lastSeq: 1, protectedBankAndIdentityStateKeys: 1, sharedStateKeysRequiringSelectiveMerge: 1,
      requiresCloudReconciliation: true,
    });
    const saved = await (await call(app, '/state', { token: 'valid-test-token' })).json() as { records: { key: string; value: string }[] };
    expect(saved.records.some(x => x.key === 'math-scratchpad-drive-config-v1' && x.value.includes('bank-safe'))).toBe(true);
    expect(saved.records.some(x => x.key === 'math-scratchpad-session-v3')).toBe(true);
  });

  it('counts only the selected lesson or section without altering the event log', async () => {
    const app = createApp(validVerifier);
    const event = makeEvent();
    await call(app, '/events', { token: 'valid-test-token', body: { events: [event] } });
    const lesson = new URLSearchParams({ scope: 'lesson', bankVersion: event.bankVersion, chapter: String(event.chapter), lesson: event.lesson });
    expect(await (await call(app, `/reset/preview?${lesson}`, { token: 'valid-test-token' })).json()).toMatchObject({ scope: 'lesson', matchingEvents: 1, canExecute: false });
    const otherSection = new URLSearchParams({ scope: 'section', bankVersion: event.bankVersion, chapter: String(event.chapter), lesson: event.lesson, section: 'other-section' });
    expect(await (await call(app, `/reset/preview?${otherSection}`, { token: 'valid-test-token' })).json()).toMatchObject({ matchingEvents: 0 });
    expect((await (await call(app, '/snapshot', { token: 'valid-test-token' })).json() as { events: unknown[] }).events).toHaveLength(1);
  });

  it('isolates a lesson preview when the same lesson ID exists in another chapter', async () => {
    const app = createApp(validVerifier);
    const first = makeEvent();
    const identicalIdOtherChapter = { ...makeEvent(), chapter: 2 };
    const sent = await call(app, '/events', { token: 'valid-test-token', body: { events: [first, identicalIdOtherChapter] } });
    expect(sent.status).toBe(200);
    const forFirst = new URLSearchParams({ scope: 'lesson', bankVersion: first.bankVersion, chapter: '1', lesson: first.lesson });
    expect(await (await call(app, `/reset/preview?${forFirst}`, { token: 'valid-test-token' })).json())
      .toMatchObject({ scope: 'lesson', matchingEvents: 1, totalEvents: 2, canExecute: false });
    const forOther = new URLSearchParams({ scope: 'lesson', bankVersion: first.bankVersion, chapter: '2', lesson: first.lesson });
    expect(await (await call(app, `/reset/preview?${forOther}`, { token: 'valid-test-token' })).json())
      .toMatchObject({ scope: 'lesson', matchingEvents: 1, totalEvents: 2, canExecute: false });
    const missingChapter = new URLSearchParams({ scope: 'lesson', bankVersion: first.bankVersion, lesson: first.lesson });
    expect((await call(app, `/reset/preview?${missingChapter}`, { token: 'valid-test-token' })).status).toBe(400);
    expect((await (await call(app, '/snapshot', { token: 'valid-test-token' })).json() as { events: unknown[] }).events)
      .toHaveLength(2);
  });

  it('previews a chapter by numeric ID and bank version without touching other chapters or sessions', async () => {
    const app = createApp(validVerifier);
    const first = makeEvent();
    const otherChapter = { ...makeEvent(), id: crypto.randomUUID(), chapter: 2, lesson: '2.1', section: '2.1' };
    const otherBank = { ...makeEvent(), id: crypto.randomUUID(), bankVersion: 'v22' };
    const write = await call(app, '/events', {
      token: 'valid-test-token',
      body: { events: [first, otherChapter, otherBank] },
    });
    expect(write.status).toBe(200);
    const scoped = new URLSearchParams({ scope: 'chapter', bankVersion: 'v21', chapter: '1' });
    const preview = await call(app, `/reset/preview?${scoped}`, { token: 'valid-test-token' });
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({
      readOnly: true, canExecute: false, scope: 'chapter',
      filters: { bankVersion: 'v21', chapter: '1' },
      matchingEvents: 1, totalEvents: 3,
      requiresCloudReconciliation: true,
    });
    const other = new URLSearchParams({ scope: 'chapter', bankVersion: 'v21', chapter: '2' });
    expect(await (await call(app, `/reset/preview?${other}`, { token: 'valid-test-token' })).json())
      .toMatchObject({ matchingEvents: 1, totalEvents: 3 });
    expect((await (await call(app, '/snapshot', { token: 'valid-test-token' })).json() as { events: unknown[] }).events)
      .toHaveLength(3);
  });

  it('rejects incomplete or malformed chapter reset filters without a learning write', async () => {
    const app = createApp(validVerifier);
    const invalid = [
      '/reset/preview?scope=chapter&chapter=1',
      '/reset/preview?scope=chapter&bankVersion=v21&chapter=1.0',
      '/reset/preview?scope=chapter&bankVersion=v21&chapter=0',
      '/reset/preview?scope=chapter&bankVersion=v21&chapter=1&lesson=2.1',
    ];
    for (const path of invalid) {
      const result = await call(app, path, { token: 'valid-test-token' });
      expect(result.status).toBe(400);
    }
    const snapshot = await call(app, '/snapshot', { token: 'valid-test-token' });
    expect((await snapshot.json() as { events: unknown[] }).events).toEqual([]);
  });

  it('persists the editor snapshot on the server with owner authentication and conflict protection', async () => {
    const app = createApp(validVerifier);
    const key = 'math-scratchpad-session-v3';
    expect((await call(app, '/state')).status).toBe(401);
    const empty = await call(app, '/state', { token: 'valid-test-token' });
    expect(await empty.json()).toMatchObject({ records: [], revision: 0 });
    const created = await call(app, '/state', {
      token: 'valid-test-token', body: { key, value: '{"draft":1}', revision: 0 },
    });
    expect(created.status).toBe(200);
    expect(await created.json()).toMatchObject({ key, revision: 1, updatedAt: expect.any(String) });
    const conflict = await call(app, '/state', {
      token: 'valid-test-token', body: { key, value: '{"draft":0}', revision: 0 },
    });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ error: 'state_conflict', revision: 1 });
    const fetched = await call(app, '/state', { token: 'valid-test-token' });
    expect(await fetched.json()).toMatchObject({ records: [{ key, value: '{"draft":1}', revision: 1, updatedAt: expect.any(String) }] });
    const updated = await call(app, '/state', {
      token: 'valid-test-token', body: { key, value: '{"draft":2}', revision: 1 },
    });
    expect(updated.status).toBe(200);
  });

  it('rejects writes from stale clients after reset and accepts the current reset epoch', async () => {
    const app = createApp(validVerifier);
    const stub = testEnv.EVENT_STORE.get(testEnv.EVENT_STORE.idFromName(OWNER_EMAIL.toLowerCase()));
    const resetId = crypto.randomUUID();
    const { runInDurableObject } = await import('cloudflare:test');
    await runInDurableObject(stub, instance => {
      const target = instance as unknown as {
        ctx: { storage: { sql: { exec: (sql: string, ...bindings: string[]) => unknown } } };
      };
      target.ctx.storage.sql.exec(
        "UPDATE learning_reset_control SET status = 'released', reset_id = ?, client_epoch = ? WHERE singleton = 1",
        resetId,
        LEARNING_RESET_EPOCH,
      );
    });

    const staleEvent = await call(app, '/events', { token: 'valid-test-token', body: { events: [makeEvent()] } });
    expect(staleEvent.status).toBe(426);
    expect(await staleEvent.json()).toMatchObject({ error: 'client_update_required' });
    const staleState = await call(app, '/state', {
      token: 'valid-test-token', body: { key: 'math-scratchpad-session-v3', value: 'old', revision: 0 },
    });
    expect(staleState.status).toBe(426);

    const currentHeaders = { [LEARNING_RESET_EPOCH_HEADER]: LEARNING_RESET_EPOCH };
    const currentEvent = await call(app, '/events', {
      token: 'valid-test-token', body: { events: [makeEvent()] }, extraHeaders: currentHeaders,
    });
    expect(currentEvent.status).toBe(200);
    const currentState = await call(app, '/state', {
      token: 'valid-test-token', body: { key: 'math-scratchpad-session-v3', value: 'new', revision: 0 },
      extraHeaders: currentHeaders,
    });
    expect(currentState.status).toBe(200);
  });

  it('records a sanitized Google Drive stage when coordinated reset cleanup fails', async () => {
    const stub = testEnv.EVENT_STORE.get(testEnv.EVENT_STORE.idFromName(OWNER_EMAIL.toLowerCase()));
    const { runInDurableObject } = await import('cloudflare:test');
    const resetId = crypto.randomUUID();
    await runInDurableObject(stub, async instance => {
      const target = instance as unknown as {
        env: WorkerEnv;
        driveClient?: { diagnosticStage: string; findFolderId: () => Promise<string | undefined> };
        executeLearningReset: (request: Request) => Promise<Response>;
        ctx: { storage: { sql: { exec<T>(sql: string, ...bindings: Array<string | number>): { toArray(): T[] } } } };
      };
      Object.assign(target.env, {
        GOOGLE_DRIVE_CLIENT_SECRET: 'test-drive-secret',
        GOOGLE_DRIVE_REFRESH_TOKEN: 'test-drive-refresh-token',
      });
      target.ctx.storage.sql.exec(
        'INSERT INTO learning_events (event_id, event_json, event_ts) VALUES (?, ?, ?)',
        `preserved-on-failure-${resetId}`, JSON.stringify({ id: `preserved-on-failure-${resetId}` }), new Date().toISOString(),
      );
      target.driveClient = {
        diagnosticStage: 'drive_file_lookup_fetch_rejected_type_error',
        findFolderId: async () => { throw new DriveMirrorError('network_error'); },
      };

      const response = await target.executeLearningReset(new Request('https://event-store.internal/internal/learning-reset', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resetId }),
      }));
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({
        error: 'learning_reset_incomplete', code: 'network_error',
        failureStage: 'drive_reset:drive_file_lookup_fetch_rejected_type_error', retryWithSameResetId: true,
      });
      expect(target.ctx.storage.sql.exec<{ failure_stage: string; error_code: string }>(
        "SELECT failure_stage, error_code FROM mirror_diagnostics WHERE destination = 'drive'",
      ).toArray()).toEqual([{ failure_stage: 'drive_reset:drive_file_lookup_fetch_rejected_type_error', error_code: 'network_error' }]);
      expect(target.ctx.storage.sql.exec<{ status: string }>(
        'SELECT status FROM learning_reset_control WHERE singleton = 1',
      ).toArray()).toEqual([{ status: 'running' }]);
      expect(target.ctx.storage.sql.exec<{ count: number }>(
        'SELECT COUNT(*) AS count FROM learning_events',
      ).toArray()).toEqual([{ count: 1 }]);
    });
  });

  it('lets the admin inspect and explicitly take over a learning reset lock orphaned by a lost reset id', async () => {
    const app = createApp(validVerifier);
    const adminEnv = { ...testEnv, LEARNING_RESET_TOKEN: 'admin-reset-test-token' } as WorkerEnv;
    const admin = (path: string, body?: unknown, token = 'admin-reset-test-token') => app.fetch(new Request(`https://worker.test${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), adminEnv);
    const stub = testEnv.EVENT_STORE.get(testEnv.EVENT_STORE.idFromName(OWNER_EMAIL.toLowerCase()));
    const { runInDurableObject } = await import('cloudflare:test');
    const lostResetId = crypto.randomUUID();
    const newResetId = crypto.randomUUID();
    type Target = {
      activeLearningResetId?: string;
      executeLearningReset: (request: Request) => Promise<Response>;
      ctx: { storage: { sql: { exec<T>(sql: string, ...bindings: Array<string | number | null>): { one(): T; toArray(): T[] } } } };
    };
    const row = () => runInDurableObject(stub, async instance => (instance as unknown as Target).ctx.storage.sql.exec<{ status: string; reset_id: string | null }>(
      'SELECT status, reset_id FROM learning_reset_control WHERE singleton = 1',
    ).one());

    for (const stuckStatus of ['running', 'awaiting_release']) {
      await runInDurableObject(stub, async instance => {
        (instance as unknown as Target).ctx.storage.sql.exec(
          'UPDATE learning_reset_control SET status = ?, reset_id = ?, completed_at = NULL WHERE singleton = 1', stuckStatus, lostResetId,
        );
      });
      expect((await admin('/admin/learning-reset/status', undefined, 'wrong-token')).status).toBe(401);
      const status = await admin('/admin/learning-reset/status');
      expect(status.status).toBe(200);
      const statusBody = await status.json() as Record<string, unknown>;
      expect(statusBody).toEqual({ status: stuckStatus, hasResetId: true, completedAt: null, activeInThisInstance: false });
      expect(JSON.stringify(statusBody)).not.toContain(lostResetId);

      const blocked = await admin('/admin/learning-reset', { confirm: 'DELETE_ALL_LEARNING_DATA', resetId: newResetId });
      expect(blocked.status).toBe(409);
      expect(await blocked.json()).toMatchObject({ error: 'learning_reset_in_progress' });
      expect((await admin('/admin/learning-reset', { confirm: 'DELETE_ALL_LEARNING_DATA', resetId: newResetId, takeover: true })).status).toBe(400);
      expect(await row()).toEqual({ status: stuckStatus, reset_id: lostResetId });
    }

    await runInDurableObject(stub, async instance => {
      const target = instance as unknown as Target;
      target.activeLearningResetId = lostResetId;
      const live = await target.executeLearningReset(new Request('https://event-store.internal/internal/learning-reset', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resetId: newResetId, takeover: true }),
      }));
      expect(live.status).toBe(409);
      expect(await live.json()).toMatchObject({ error: 'learning_reset_active' });
      target.activeLearningResetId = undefined;
    });
    expect(await row()).toEqual({ status: 'awaiting_release', reset_id: lostResetId });

    // Earlier tests may leave Drive credentials on the shared instance; this test covers lock handling only.
    const driveBindings = await runInDurableObject(stub, async instance => {
      const target = instance as unknown as { env: WorkerEnv; driveClient?: unknown };
      const saved = { GOOGLE_DRIVE_CLIENT_SECRET: target.env.GOOGLE_DRIVE_CLIENT_SECRET, GOOGLE_DRIVE_REFRESH_TOKEN: target.env.GOOGLE_DRIVE_REFRESH_TOKEN };
      Object.assign(target.env, { GOOGLE_DRIVE_CLIENT_SECRET: undefined, GOOGLE_DRIVE_REFRESH_TOKEN: undefined });
      target.driveClient = undefined;
      return saved;
    });
    const takeover = await Promise.resolve(admin('/admin/learning-reset', {
      confirm: 'DELETE_ALL_LEARNING_DATA', resetId: newResetId, takeover: 'TAKEOVER_STUCK_LEARNING_RESET',
    })).finally(() => runInDurableObject(stub, async instance => {
      Object.assign((instance as unknown as { env: WorkerEnv }).env, driveBindings);
    }));
    const takeoverBody = await takeover.clone().text();
    expect(takeover.status, takeoverBody).toBe(200);
    expect(await takeover.json()).toMatchObject({ completed: true, releaseRequired: true });
    expect(await row()).toEqual({ status: 'awaiting_release', reset_id: newResetId });
    expect((await call(app, '/events', { token: 'valid-test-token', body: { events: [makeEvent()] } })).status).toBe(503);
    expect(await (await admin('/admin/learning-reset/status')).json()).toMatchObject({ status: 'awaiting_release', hasResetId: true });

    expect((await admin('/admin/learning-reset/release', { confirm: 'RELEASE_LEARNING_SYNC', resetId: lostResetId })).status).toBe(409);
    const release = await admin('/admin/learning-reset/release', { confirm: 'RELEASE_LEARNING_SYNC', resetId: newResetId });
    expect(release.status).toBe(200);
    expect(await (await admin('/admin/learning-reset/status')).json()).toMatchObject({ status: 'released' });
  });

  it('trashes Drive learning mirrors in bounded batches and clears cloud records only after Drive is done', async () => {
    const stub = testEnv.EVENT_STORE.get(testEnv.EVENT_STORE.idFromName(OWNER_EMAIL.toLowerCase()));
    const { runInDurableObject } = await import('cloudflare:test');
    const resetId = crypto.randomUUID();
    await runInDurableObject(stub, async instance => {
      const target = instance as unknown as {
        env: WorkerEnv;
        driveClient?: unknown;
        executeLearningReset: (request: Request) => Promise<Response>;
        ctx: { storage: { sql: { exec<T>(sql: string, ...bindings: Array<string | number | null>): { one(): T } }; put: (key: string, value: unknown) => Promise<void> } };
      };
      const originalBindings = {
        GOOGLE_CLIENT_ID: target.env.GOOGLE_CLIENT_ID,
        GOOGLE_DRIVE_CLIENT_SECRET: target.env.GOOGLE_DRIVE_CLIENT_SECRET,
        GOOGLE_DRIVE_REFRESH_TOKEN: target.env.GOOGLE_DRIVE_REFRESH_TOKEN,
      };
      Object.assign(target.env, {
        GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com',
        GOOGLE_DRIVE_CLIENT_SECRET: 'test-drive-secret',
        GOOGLE_DRIVE_REFRESH_TOKEN: 'test-drive-refresh-token',
      });
      try {
        const sql = target.ctx.storage.sql;
        sql.exec("UPDATE learning_reset_control SET status = 'idle', reset_id = NULL WHERE singleton = 1");
        sql.exec('DELETE FROM learning_events');
        sql.exec('INSERT INTO learning_events (event_id, event_json, event_ts) VALUES (?, ?, ?)', 'batched-event', '{"id":"batched-event"}', new Date().toISOString());
        await target.ctx.storage.put('drive-mirror-state-v1', {
          status: 'synced', lastSeq: 1, pendingCount: 0,
          folders: { rootId: 'root-folder', syncId: 'sync-folder', eventsId: 'events-folder', stateId: 'state-folder' },
          files: {}, fileHashes: {}, snapshots: {},
        });
        const folder = (id: string, name: string, parent: string) => ({ id, name, mimeType: 'application/vnd.google-apps.folder', parents: [parent], trashed: false });
        const metadata: Record<string, Record<string, unknown>> = {
          'root-folder': folder('root-folder', 'Math_Project', 'root'),
          'sync-folder': folder('sync-folder', '03_Sync', 'root-folder'),
          'events-folder': folder('events-folder', 'events', 'sync-folder'),
          'state-folder': folder('state-folder', 'state', 'sync-folder'),
        };
        let stateFiles: Array<{ id: string; name: string; mimeType: string; parents: string[]; appProperties?: Record<string, string> }> = Array.from({ length: 30 }, (_, index) => ({
          id: `mirror-${index}`, name: `progress.sha256-${index.toString(16).padStart(64, '0')}.json`, mimeType: 'application/json', parents: ['state-folder'],
          appProperties: { msOwner: 'math-scratchpad', msKind: 'state' },
        }));
        stateFiles.push({ id: 'keep-notes', name: 'notes.txt', mimeType: 'text/plain', parents: ['state-folder'] });
        target.driveClient = {
          diagnosticStage: 'idle',
          findFolderId: async () => undefined,
          readFileMetadata: async (id: string) => metadata[id] ?? {},
          listFilesInFolder: async (parentId: string) => parentId === 'state-folder' ? [...stateFiles] : [],
          trashFileInFolder: async (id: string) => { stateFiles = stateFiles.filter(file => file.id !== id); return true; },
        };
        const run = () => target.executeLearningReset(new Request('https://event-store.internal/internal/learning-reset', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resetId }),
        }));
        const eventCount = () => Number(sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM learning_events').one().count);
        const status = () => sql.exec<{ status: string }>('SELECT status FROM learning_reset_control WHERE singleton = 1').one().status;

        for (const expectedRemaining of [18, 6]) {
          const partial = await run();
          expect(partial.status, await partial.clone().text()).toBe(202);
          expect(await partial.json()).toMatchObject({ completed: false, inProgress: true, retryWithSameResetId: true, drive: { movedToTrash: 12, remainingLearningMirrors: true } });
          expect(stateFiles.length - 1).toBe(expectedRemaining);
          expect(eventCount()).toBe(1);
          expect(status()).toBe('running');
        }
        const final = await run();
        expect(final.status).toBe(200);
        expect(await final.json()).toMatchObject({ completed: true, releaseRequired: true, drive: { movedToTrash: 6, preservedFiles: 1 }, cloud: { deletedLearningEvents: 1 } });
        expect(stateFiles.map(file => file.id)).toEqual(['keep-notes']);
        expect(eventCount()).toBe(0);
        expect(status()).toBe('awaiting_release');
      } finally {
        Object.assign(target.env, originalBindings);
        target.driveClient = undefined;
      }
    });
  });

  it('clears learning mirrors, preserves bank and identity data, and requires release before fresh writes', async () => {
    const app = createApp(validVerifier);
    const stub = testEnv.EVENT_STORE.get(testEnv.EVENT_STORE.idFromName(OWNER_EMAIL.toLowerCase()));
    const { runInDurableObject } = await import('cloudflare:test');
    const resetId = crypto.randomUUID();

    await runInDurableObject(stub, async instance => {
      const target = instance as unknown as {
        env: WorkerEnv;
        notionClient?: unknown;
        driveClient?: {
          diagnosticStage: string;
          readFileMetadata: (id: string, fields: string) => Promise<Record<string, unknown>>;
          listFilesInFolder: (parentId: string) => Promise<Array<{ id: string; name: string; mimeType: string; parents: string[] }>>;
          trashFileInFolder: (id: string, parentId: string) => Promise<boolean>;
        };
        executeLearningReset: (request: Request) => Promise<Response>;
        releaseLearningReset: (request: Request) => Promise<Response>;
        ctx: {
          storage: {
            sql: { exec<T>(sql: string, ...bindings: Array<string | number | null>): { one(): T; toArray(): T[] } };
            put: (key: string, value: unknown) => Promise<void>;
            get: <T>(key: string) => Promise<T | undefined>;
          };
        };
      };
      const originalBindings = {
        GOOGLE_CLIENT_ID: target.env.GOOGLE_CLIENT_ID,
        GOOGLE_DRIVE_CLIENT_SECRET: target.env.GOOGLE_DRIVE_CLIENT_SECRET,
        GOOGLE_DRIVE_REFRESH_TOKEN: target.env.GOOGLE_DRIVE_REFRESH_TOKEN,
        NOTION_API_KEY: target.env.NOTION_API_KEY,
        notionClient: target.notionClient,
      };
      Object.assign(target.env, {
        GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com',
        GOOGLE_DRIVE_CLIENT_SECRET: 'test-drive-secret',
        GOOGLE_DRIVE_REFRESH_TOKEN: 'test-drive-refresh-token',
        NOTION_API_KEY: undefined,
      });
      target.notionClient = undefined;

      try {
        const sql = target.ctx.storage.sql;
        const now = Date.now();
        const timestamp = new Date(now).toISOString();
        sql.exec('INSERT INTO learning_events (event_id, event_json, event_ts) VALUES (?, ?, ?)', 'reset-event', '{"id":"reset-event","type":"attempt"}', timestamp);
        sql.exec('INSERT INTO app_state (key, value, revision, updated_at) VALUES (?, ?, ?, ?)', 'math-scratchpad-device-id-v1', '"device-safe"', 1, timestamp);
        sql.exec('INSERT INTO app_state (key, value, revision, updated_at) VALUES (?, ?, ?, ?)', 'math-scratchpad-drive-config-v1', '{"fileId":"bank-protected"}', 2, timestamp);
        sql.exec('INSERT INTO app_state (key, value, revision, updated_at) VALUES (?, ?, ?, ?)', 'math-scratchpad-session-v3', '{"draft":true}', 3, timestamp);
        sql.exec('UPDATE app_state_meta SET revision = 3 WHERE singleton = 1');
        sql.exec('INSERT INTO bank_source (singleton, file_id, file_name, registered_at) VALUES (1, ?, ?, ?)', 'bank-protected', 'question-bank.json', timestamp);
        sql.exec('INSERT INTO auth_sessions (token_hash, email, sub, created_at, expires_at) VALUES (?, ?, ?, ?, ?)', 'a'.repeat(64), OWNER_EMAIL, 'test-subject', now, now + 60_000);
        sql.exec('INSERT INTO notion_projections (projection_type, projection_key, projection_json) VALUES (?, ?, ?)', 'attempt', 'reset-event', '{"event":"reset-event"}');
        sql.exec('INSERT INTO notion_page_refs (kind, external_key, page_id) VALUES (?, ?, ?)', 'attempt', 'reset-event', 'notion-page');
        sql.exec('INSERT INTO notion_state_queue (key, revision) VALUES (?, ?)', 'math-scratchpad-session-v3', 3);
        sql.exec('INSERT INTO notion_mistake_reviews (item_key, event_id, review_successes, last_review_event_id) VALUES (?, ?, ?, ?)', 'mistake-1', 'reset-event', 1, 'reset-event');
        sql.exec('INSERT INTO notion_session_mistakes (session_id, page_id) VALUES (?, ?)', 'session-1', 'notion-mistake-page');
        sql.exec('UPDATE notion_projection_meta SET last_seq = 1 WHERE singleton = 1');
        await target.ctx.storage.put('drive-mirror-state-v1', {
          status: 'synced', lastSeq: 1, pendingCount: 0,
          folders: { rootId: 'root-folder', syncId: 'sync-folder', eventsId: 'events-folder', stateId: 'state-folder', backupsId: 'backup-folder' },
          files: {}, fileHashes: {}, snapshots: {},
        });
        await target.ctx.storage.put('notion-mirror-state-v1', { status: 'synced', lastSeq: 1, pendingCount: 0 });

        const folderMetadata: Record<string, Record<string, unknown>> = {
          'root-folder': { id: 'root-folder', name: 'Math_Project', mimeType: 'application/vnd.google-apps.folder', parents: ['root'], trashed: false },
          'sync-folder': { id: 'sync-folder', name: '03_Sync', mimeType: 'application/vnd.google-apps.folder', parents: ['root-folder'], trashed: false },
          'events-folder': { id: 'events-folder', name: 'events', mimeType: 'application/vnd.google-apps.folder', parents: ['sync-folder'], trashed: false },
          'state-folder': { id: 'state-folder', name: 'state', mimeType: 'application/vnd.google-apps.folder', parents: ['sync-folder'], trashed: false },
          'backup-folder': { id: 'backup-folder', name: '06_Backups', mimeType: 'application/vnd.google-apps.folder', parents: ['root-folder'], trashed: false },
        };
        const child = (id: string, name: string, parentId: string, mimeType = 'application/json', kind?: 'events' | 'state' | 'backups') => ({
          id, name, mimeType, parents: [parentId],
          ...(kind ? { appProperties: { msOwner: 'math-scratchpad', msKind: kind } } : {}),
        });
        const filesByFolder = new Map([
          ['events-folder', [
            child('mirror-events', 'events_2026-11.jsonl', 'events-folder', 'application/x-ndjson', 'events'),
            child('course-source', 'lesson-source.pdf', 'events-folder', 'application/pdf'),
            child('nested-folder', 'nested', 'events-folder', 'application/vnd.google-apps.folder'),
          ]],
          ['state-folder', [
            child('bank-protected', 'progress.json', 'state-folder', 'application/json', 'state'),
            child('mirror-progress', 'progress.json', 'state-folder', 'application/json', 'state'),
            child('unrelated-state', 'notes.txt', 'state-folder', 'text/plain'),
          ]],
          ['backup-folder', [child('mirror-backup', 'sync_backup_2026-11-12.json', 'backup-folder', 'application/json', 'backups')]],
        ]);
        const trashed: Array<{ id: string; parentId: string }> = [];
        target.driveClient = {
          diagnosticStage: 'idle',
          readFileMetadata: async id => folderMetadata[id] ?? {},
          listFilesInFolder: async parentId => filesByFolder.get(parentId) ?? [],
          trashFileInFolder: async (id, parentId) => { trashed.push({ id, parentId }); return true; },
        };

        const response = await target.executeLearningReset(new Request('https://event-store.internal/internal/learning-reset', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resetId }),
        }));
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          completed: true,
          releaseRequired: true,
          drive: { movedToTrash: 3, inspectedFiles: 6, preservedFiles: 3, protectedBankFileSkipped: true, foldersFound: 5 },
          cloud: {
            deletedLearningEvents: 1,
            deletedAppStateRecords: 1,
            deletedNotionProjectionRecords: 1,
            deletedNotionReferences: 0,
            retainedNotionReferences: 1,
            pendingNotionReconciliation: 1,
            deletedQueuedMirrorRecords: 3,
            bankSourceRecords: 1,
            activeAuthSessions: 1,
            preservedIdentityAndDriveConfigRecords: 2,
          },
          preserved: { bankSourceRecords: 1, activeAuthSessions: 1 },
        });
        expect(trashed).toEqual([
          { id: 'mirror-events', parentId: 'events-folder' },
          { id: 'mirror-progress', parentId: 'state-folder' },
          { id: 'mirror-backup', parentId: 'backup-folder' },
        ]);

        const count = (table: string) => Number(sql.exec<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`).one().count);
        expect(count('learning_events')).toBe(0);
        expect(count('notion_projections')).toBe(0);
        expect(count('notion_page_refs')).toBe(1);
        expect(count('notion_state_queue')).toBe(0);
        expect(count('notion_mistake_reviews')).toBe(0);
        expect(count('notion_session_mistakes')).toBe(0);
        expect(count('bank_source')).toBe(1);
        expect(count('auth_sessions')).toBe(1);
        expect(sql.exec<{ key: string; value: string }>('SELECT key, value FROM app_state ORDER BY key').toArray()).toEqual([
          { key: 'math-scratchpad-device-id-v1', value: '"device-safe"' },
          { key: 'math-scratchpad-drive-config-v1', value: '{"fileId":"bank-protected"}' },
        ]);
        expect(sql.exec<{ revision: number }>('SELECT revision FROM app_state_meta WHERE singleton = 1').one()).toEqual({ revision: 0 });
        expect(sql.exec<{ last_seq: number }>('SELECT last_seq FROM notion_projection_meta WHERE singleton = 1').one()).toEqual({ last_seq: 0 });
        expect(await target.ctx.storage.get('drive-mirror-state-v1')).toBeUndefined();
        expect(await target.ctx.storage.get('notion-mirror-state-v1')).toBeUndefined();
        expect(sql.exec<{ status: string }>('SELECT status FROM learning_reset_control WHERE singleton = 1').one()).toEqual({ status: 'awaiting_release' });

        const lockedWrite = await call(app, '/events', { token: 'valid-test-token', body: { events: [makeEvent()] } });
        expect(lockedWrite.status).toBe(503);
        const blockedRelease = await target.releaseLearningReset(new Request('https://event-store.internal/internal/learning-reset/release', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resetId: crypto.randomUUID() }),
        }));
        expect(blockedRelease.status).toBe(409);
        expect(sql.exec<{ status: string }>('SELECT status FROM learning_reset_control WHERE singleton = 1').one()).toEqual({ status: 'awaiting_release' });

        const release = await target.releaseLearningReset(new Request('https://event-store.internal/internal/learning-reset/release', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resetId }),
        }));
        expect(release.status).toBe(200);
        expect(await release.json()).toMatchObject({ released: true });
        expect((await call(app, '/events', { token: 'valid-test-token', body: { events: [makeEvent()] } })).status).toBe(426);
        const currentEpoch = sql.exec<{ client_epoch: string }>('SELECT client_epoch FROM learning_reset_control WHERE singleton = 1').one().client_epoch;
        const freshWrite = await call(app, '/events', {
          token: 'valid-test-token', body: { events: [makeEvent()] },
          extraHeaders: { [LEARNING_RESET_EPOCH_HEADER]: currentEpoch },
        });
        expect(freshWrite.status).toBe(200);
      } finally {
        Object.assign(target.env, {
          GOOGLE_CLIENT_ID: originalBindings.GOOGLE_CLIENT_ID,
          GOOGLE_DRIVE_CLIENT_SECRET: originalBindings.GOOGLE_DRIVE_CLIENT_SECRET,
          GOOGLE_DRIVE_REFRESH_TOKEN: originalBindings.GOOGLE_DRIVE_REFRESH_TOKEN,
          NOTION_API_KEY: originalBindings.NOTION_API_KEY,
        });
        target.notionClient = originalBindings.notionClient;
      }
    });
  });

  it('deletes only the explicitly requested server state key and rejects unrelated names', async () => {
    const app = createApp(validVerifier);
    const key = 'math-scratchpad-session-v3';
    await call(app, '/state', { token: 'valid-test-token', body: { key, value: 'temporary', revision: 0 } });
    const deleted = await call(app, '/state', {
      token: 'valid-test-token', body: { key, value: null, revision: 1 },
    });
    expect(deleted.status).toBe(200);
    const afterDelete = await call(app, '/state', { token: 'valid-test-token' });
    expect(await afterDelete.json()).toMatchObject({ records: [{ key, value: null, revision: 2 }], revision: 2 });
    const invalid = await call(app, '/state', {
      token: 'valid-test-token', body: { key: 'another-app-secret', value: 'x', revision: 0 },
    });
    expect(invalid.status).toBe(400);
  });

  it('validates the event schema before writing', async () => {
    const app = createApp(validVerifier);
    const response = await call(app, '/events', { token: 'valid-test-token', body: { events: [{ id: 'bad' }] } });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'invalid_event' });
    const snapshot = await call(app, '/snapshot', { token: 'valid-test-token' });
    expect(await snapshot.json()).toMatchObject({ events: [], cursor: 0, through: 0 });
  });

  it('enforces empty and over-limit event batches while accepting exactly fifty events', async () => {
    const app = createApp(validVerifier);
    const empty = await call(app, '/events', { token: 'valid-test-token', body: { events: [] } });
    expect(empty.status).toBe(400);
    expect(await empty.json()).toMatchObject({ error: 'invalid_batch_size' });

    const accepted = await call(app, '/events', {
      token: 'valid-test-token', body: { events: Array.from({ length: 50 }, () => makeEvent()) },
    });
    expect(accepted.status).toBe(200);
    expect((await accepted.json() as { events: unknown[] }).events).toHaveLength(50);

    const overLimit = await call(app, '/events', {
      token: 'valid-test-token', body: { events: Array.from({ length: 51 }, () => makeEvent()) },
    });
    expect(overLimit.status).toBe(400);
    expect(await overLimit.json()).toMatchObject({ error: 'invalid_batch_size' });
  });

  it('rejects the first byte over the event-body limit but accepts the exact boundary', async () => {
    const app = createApp(validVerifier);
    const exact = eventBodyAtBytes(250_000);
    const accepted = await call(app, '/events', { token: 'valid-test-token', body: exact });
    expect(accepted.status).toBe(200);

    const over = { events: exact.events.map((event, index) => index === 0 ? { ...event, questionText: `${event.questionText}x` } : event) };
    expect(new TextEncoder().encode(JSON.stringify(over)).byteLength).toBe(250_001);
    const rejected = await call(app, '/events', { token: 'valid-test-token', body: over });
    expect(rejected.status).toBe(413);
    expect(await rejected.json()).toMatchObject({ error: 'payload_too_large' });
  });

  it('accepts bounded legacy migration chunks and returns them in the private replay snapshot', async () => {
    const app = createApp(validVerifier);
    const migrationId = crypto.randomUUID();
    const event = {
      ...makeEvent(),
      bankVersion: 'migration-v1', session: `migration-${migrationId}`, chapter: 0,
      lesson: 'unknown', section: 'unknown', concept: 'legacy-storage', type: 'legacy_state_migration',
      itemId: 'math-scratchpad-session-v3',
      migrationChunk: { id: migrationId, key: 'math-scratchpad-session-v3', index: 0, count: 1, sha256: 'a'.repeat(64), data: 'e30=' },
    };
    const posted = await call(app, '/events', { method: 'POST', token: 'valid-test-token', body: { events: [event] } });
    expect(posted.status).toBe(200);
    const snapshot = await call(app, '/snapshot?limit=100', { token: 'valid-test-token' });
    const body = await snapshot.json() as { events: Array<{ event: { migrationChunk?: { id: string; data: string } } }> };
    expect(body.events).toContainEqual(expect.objectContaining({ event: expect.objectContaining({ migrationChunk: expect.objectContaining({ id: migrationId, data: 'e30=' }) }) }));
  });

  it('rejects oversized event batches before forwarding them to storage', async () => {
    const app = createApp(validVerifier);
    const largeEvent = { ...makeEvent(), note: 'x'.repeat(250_001) };
    const response = await call(app, '/events', { token: 'valid-test-token', body: { events: [largeEvent] } });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: 'payload_too_large' });
  });

  it('stores one row for retries and rejects an ID reused with different content', async () => {
    const app = createApp(validVerifier);
    const event = makeEvent();
    const first = await call(app, '/events', { token: 'valid-test-token', body: { events: [event] } });
    const firstResult = await first.json() as { events: { id: string; seq: number; duplicate: boolean }[] };
    expect(first.status).toBe(200);
    expect(firstResult.events[0]).toMatchObject({ id: event.id, seq: 1, duplicate: false });

    const reorderedEvent = Object.fromEntries(Object.entries(event).reverse());
    const reorderedRetry = await call(app, '/events', { token: 'valid-test-token', body: { events: [reorderedEvent] } });
    expect(await reorderedRetry.json()).toMatchObject({ events: [{ seq: 1, duplicate: true }] });

    const retry = await call(app, '/events', { token: 'valid-test-token', body: { events: [event] } });
    const retryResult = await retry.json() as { events: { seq: number; duplicate: boolean }[] };
    expect(retryResult.events[0]).toMatchObject({ seq: 1, duplicate: true });

    const reusedId = { ...event, note: 'different content' };
    const conflict = await call(app, '/events', { token: 'valid-test-token', body: { events: [reusedId] } });
    expect(conflict.status).toBe(409);
    const snapshot = await call(app, '/snapshot', { token: 'valid-test-token' });
    expect((await snapshot.json() as { events: unknown[] }).events).toHaveLength(1);
  });

  it('allows only one of two concurrent state writers using the same revision', async () => {
    const app = createApp(validVerifier);
    const results = await Promise.all([
      call(app, '/state', { token: 'valid-test-token', body: { key: 'math-scratchpad-session-v3', value: '{"writer":1}', revision: 0 } }),
      call(app, '/state', { token: 'valid-test-token', body: { key: 'math-scratchpad-session-v3', value: '{"writer":2}', revision: 0 } }),
    ]);
    expect(results.map(response => response.status).sort()).toEqual([200, 409]);
    const saved = await (await call(app, '/state', { token: 'valid-test-token' })).json() as { records: unknown[] };
    expect(saved.records).toHaveLength(1);
  });

  it('keeps a conflicting batch atomic', async () => {
    const app = createApp(validVerifier);
    const first = makeEvent();
    const stored = await call(app, '/events', { token: 'valid-test-token', body: { events: [first] } });
    expect(stored.status).toBe(200);

    const second = makeEvent();
    const conflict = await call(app, '/events', {
      token: 'valid-test-token', body: { events: [second, { ...first, note: 'conflicting copy' }] },
    });
    expect(conflict.status).toBe(409);
    const afterConflict = await call(app, '/snapshot', { token: 'valid-test-token' });
    expect((await afterConflict.json() as { events: unknown[] }).events).toHaveLength(1);
  });

  it('supports paged sync and a stable snapshot cursor', async () => {
    const app = createApp(validVerifier);
    const first = makeEvent();
    const second = makeEvent();
    const third = makeEvent();
    expect((await call(app, '/events', { token: 'valid-test-token', body: { events: [first, second, third] } })).status).toBe(200);

    const page1 = await call(app, '/sync?cursor=0&limit=2', { token: 'valid-test-token' });
    const page1Body = await page1.json() as { events: StoredEventForTest[]; cursor: number; through: number; hasMore: boolean };
    expect(page1Body.events.map(item => item.seq)).toEqual([1, 2]);
    expect(page1Body).toMatchObject({ cursor: 2, through: 3, hasMore: true });
    const page2 = await call(app, `/sync?cursor=${page1Body.cursor}&through=${page1Body.through}&limit=2`, { token: 'valid-test-token' });
    expect(await page2.json()).toMatchObject({ events: [{ seq: 3 }], cursor: 3, through: 3, hasMore: false });

    const snapshot1 = await call(app, '/snapshot?limit=2', { token: 'valid-test-token' });
    const snapshotBody = await snapshot1.json() as { events: unknown[]; cursor: number; snapshotCursor: number };
    expect(snapshotBody).toMatchObject({ cursor: 2, snapshotCursor: 3 });
    const snapshot2 = await call(app, `/snapshot?cursor=${snapshotBody.cursor}&through=${snapshotBody.snapshotCursor}&limit=2`, { token: 'valid-test-token' });
    expect(await snapshot2.json()).toMatchObject({ events: [{ seq: 3 }], snapshotCursor: 3, hasMore: false });
  });

  it('rejects malformed cursors', async () => {
    const app = createApp(validVerifier);
    for (const query of ['cursor=-1', 'cursor=abc', 'limit=0', 'limit=101', 'cursor=1&through=0']) {
      const response = await call(app, `/sync?${query}`, { token: 'valid-test-token' });
      expect(response.status, query).toBe(400);
      expect(await response.json(), query).toMatchObject({ error: 'invalid_cursor_or_limit' });
    }
  });

  it('enforces the configured per-owner request limit', async () => {
    const app = createApp(validVerifier);
    for (let index = 0; index < 5; index += 1) {
      const response = await call(app, '/sync', { token: 'valid-test-token' });
      expect(response.status).toBe(200);
    }
    const limited = await call(app, '/sync', { token: 'valid-test-token' });
    expect(limited.status).toBe(429);
    const body = await limited.json() as { error: string; retryAfterSeconds: number };
    expect(body.error).toBe('rate_limited');
    expect(body.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(limited.headers.get('Retry-After')).toBe(String(body.retryAfterSeconds));
  });

  it('starts a fresh rate-limit window after expiring the previous local window', async () => {
    const app = createApp(validVerifier);
    for (let index = 0; index < 5; index += 1) await call(app, '/sync', { token: 'valid-test-token' });
    const id = testEnv.EVENT_STORE.idFromName(OWNER_EMAIL.toLowerCase());
    await runInDurableObject(testEnv.EVENT_STORE.get(id), (_instance, state) => {
      state.storage.sql.exec('UPDATE rate_windows SET window_start = window_start - 120000');
    });

    const nextWindow = await call(app, '/sync', { token: 'valid-test-token' });
    expect(nextWindow.status).toBe(200);
  });
});

type StoredEventForTest = { seq: number; event: Record<string, unknown> };
