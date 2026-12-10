import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkerDeployArgs } from './deploy-worker.mjs';

const sha = 'e8a4fab1e010531647289152b7768ccf69367252';
const signature = 'a'.repeat(64);

test('targets the top-level production Worker with the exact build SHA and signature', () => {
  assert.deepEqual(createWorkerDeployArgs({ sha, branch: 'main', signature }), [
    'deploy',
    '--config', 'worker/wrangler.jsonc',
    '--env=',
    '--var', 'RELEASE_ENV:production',
    '--var', `RELEASE_SHA:${sha}`,
    '--var', `RELEASE_SIGNATURE:${signature}`,
  ]);
});

test('fails closed for non-main branches, invalid SHAs, or invalid signatures', () => {
  assert.throws(() => createWorkerDeployArgs({ sha, branch: 'feature', signature }), /only run from main/);
  assert.throws(() => createWorkerDeployArgs({ sha: 'abc123', branch: 'main', signature }), /full 40-character commit SHA/);
  assert.throws(() => createWorkerDeployArgs({ sha, branch: 'main', signature: undefined }), /64-character SHA-256/);
  assert.throws(() => createWorkerDeployArgs({ sha, branch: 'main', signature: 'abc' }), /64-character SHA-256/);
});
