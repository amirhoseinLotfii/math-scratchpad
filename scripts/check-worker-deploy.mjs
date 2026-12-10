import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeWorkerBuildSignature, SIGNATURE_SOURCE_DIR } from './worker-build-signature.mjs';

export const EXPECTED_DRIVE_MIRROR_STRATEGY = 'immutable-snapshot:v1';

const DEFAULT_HEALTH_URL = 'https://math-scratchpad-sync.math-scratchpad-redux.workers.dev/health';
const FETCH_TIMEOUT_MS = 15_000;

function failure(code, message) {
  return { code, message };
}

/** Pure deployment verification; the CLI below applies it to the live /health endpoint. */
export function verifyWorkerDeployment({ health, expectedSignature, expectedSha = null }) {
  const failures = [];
  if (!health || typeof health !== 'object' || health.ok !== true || health.service !== 'math-scratchpad-sync') {
    failures.push(failure('health_unavailable', 'The endpoint did not return a math-scratchpad-sync health payload.'));
    return { ok: false, failures };
  }
  if (health.driveStrategy !== EXPECTED_DRIVE_MIRROR_STRATEGY) {
    failures.push(failure('drive_strategy_drift',
      `Production reports driveStrategy ${JSON.stringify(health.driveStrategy ?? null)}; the deployed code predates the immutable-snapshot Drive mirror.`));
  }
  if (typeof health.signature !== 'string' || !/^[a-f0-9]{64}$/.test(health.signature)) {
    failures.push(failure('signature_missing',
      'Production has no RELEASE_SIGNATURE; it was not deployed through scripts/deploy-worker.mjs or predates signed deploys.'));
  } else if (health.signature !== expectedSignature) {
    failures.push(failure('signature_mismatch',
      `Production signature ${health.signature} does not match the expected ${expectedSignature}.`));
  }
  if (expectedSha) {
    const sha = typeof health.sha === 'string' ? health.sha.toLowerCase() : null;
    if (sha !== expectedSha.toLowerCase()) {
      failures.push(failure('sha_mismatch',
        `Production sha ${JSON.stringify(health.sha ?? null)} does not match the expected commit ${expectedSha}.`));
    }
  }
  return { ok: failures.length === 0, failures };
}

async function main() {
  const url = process.env.WORKER_HEALTH_URL || DEFAULT_HEALTH_URL;
  const expectedSha = process.env.WORKERS_CI_COMMIT_SHA || null;
  let expectedSignature;
  try {
    expectedSignature = await computeWorkerBuildSignature();
  } catch (error) {
    console.error(`Could not compute the local Worker build signature from ${SIGNATURE_SOURCE_DIR}: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (error) {
    console.error(`Could not fetch ${url}: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }
  if (!response.ok) {
    console.error(`Health endpoint ${url} returned HTTP ${response.status}.`);
    process.exitCode = 1;
    return;
  }
  let health;
  try {
    health = await response.json();
  } catch (error) {
    console.error(`Health endpoint ${url} returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  const result = verifyWorkerDeployment({ health, expectedSignature, expectedSha });
  console.log(`Worker: ${url}`);
  console.log(`Local signature (${SIGNATURE_SOURCE_DIR}): ${expectedSignature}`);
  for (const failure of result.failures) console.error(`${failure.code}: ${failure.message}`);
  if (!result.ok) {
    console.error('Worker deployment verification FAILED — production is running different code than this commit.');
    process.exitCode = 1;
    return;
  }
  console.log('Worker deployment verification passed: production matches this commit.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
