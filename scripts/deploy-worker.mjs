import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeWorkerBuildSignature } from './worker-build-signature.mjs';

export function createWorkerDeployArgs({ sha, branch, signature }) {
  if (branch !== 'main') {
    throw new Error('Production Worker deploys can only run from main.');
  }
  if (!/^[a-f0-9]{40}$/i.test(sha ?? '')) {
    throw new Error('WORKERS_CI_COMMIT_SHA must be a full 40-character commit SHA.');
  }
  if (!/^[a-f0-9]{64}$/.test(signature ?? '')) {
    throw new Error('Worker build signature must be a full 64-character SHA-256.');
  }
  return [
    'deploy',
    '--config', 'worker/wrangler.jsonc',
    '--env=',
    '--var', 'RELEASE_ENV:production',
    '--var', `RELEASE_SHA:${sha.toLowerCase()}`,
    '--var', `RELEASE_SIGNATURE:${signature}`,
  ];
}

async function main() {
  let args;
  try {
    const signature = await computeWorkerBuildSignature();
    args = createWorkerDeployArgs({
      sha: process.env.WORKERS_CI_COMMIT_SHA,
      branch: process.env.WORKERS_CI_BRANCH,
      signature,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Invalid Worker release identity.');
    process.exitCode = 1;
    return;
  }

  const result = spawnSync('wrangler', args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.error) {
    console.error(result.error.message);
    process.exitCode = 1;
    return;
  }
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
