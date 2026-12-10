import assert from 'node:assert/strict';
import test from 'node:test';
import { EXPECTED_DRIVE_MIRROR_STRATEGY, verifyWorkerDeployment } from './check-worker-deploy.mjs';

const signature = 'b'.repeat(64);
const sha = 'e8a4fab1e010531647289152b7768ccf69367252';

function healthy(overrides = {}) {
  return {
    ok: true,
    service: 'math-scratchpad-sync',
    env: 'production',
    sha,
    signature,
    driveStrategy: EXPECTED_DRIVE_MIRROR_STRATEGY,
    ...overrides,
  };
}

test('passes when production matches the expected release identity', () => {
  const result = verifyWorkerDeployment({ health: healthy(), expectedSignature: signature, expectedSha: sha });
  assert.deepEqual(result, { ok: true, failures: [] });
});

test('detects pre-snapshot ETag code by driveStrategy', () => {
  const result = verifyWorkerDeployment({ health: healthy({ driveStrategy: null }), expectedSignature: signature });
  assert.equal(result.ok, false);
  assert.deepEqual(result.failures.map(f => f.code), ['drive_strategy_drift']);
});

test('detects unsigned deployments and signature drift', () => {
  const unsigned = verifyWorkerDeployment({ health: healthy({ signature: null }), expectedSignature: signature });
  assert.deepEqual(unsigned.failures.map(f => f.code), ['signature_missing']);

  const drifted = verifyWorkerDeployment({ health: healthy({ signature: 'c'.repeat(64) }), expectedSignature: signature });
  assert.deepEqual(drifted.failures.map(f => f.code), ['signature_mismatch']);
});

test('detects commit drift when an expected SHA is provided', () => {
  const result = verifyWorkerDeployment({ health: healthy({ sha: 'older' }), expectedSignature: signature, expectedSha: sha });
  assert.deepEqual(result.failures.map(f => f.code), ['sha_mismatch']);
});

test('fails closed on a non-health payload', () => {
  for (const health of [null, {}, { ok: true }, { ok: true, service: 'other' }]) {
    const result = verifyWorkerDeployment({ health, expectedSignature: signature });
    assert.equal(result.ok, false);
    assert.deepEqual(result.failures.map(f => f.code), ['health_unavailable']);
  }
});
