import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { computeWorkerBuildSignature, SIGNATURE_SOURCE_DIR } from './worker-build-signature.mjs';

test('is deterministic for identical sources and stable across traversal order', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'worker-sig-'));
  try {
    const src = path.join(root, SIGNATURE_SOURCE_DIR);
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, 'a.ts'), 'export const a = 1;\n');
    await writeFile(path.join(src, 'b.ts'), 'export const b = 2;\n');
    const first = await computeWorkerBuildSignature({ root });
    const second = await computeWorkerBuildSignature({ root });
    assert.equal(first, second);
    assert.match(first, /^[a-f0-9]{64}$/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('changes when a source file changes and ignores files outside the source dir', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'worker-sig-'));
  try {
    const src = path.join(root, SIGNATURE_SOURCE_DIR);
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, 'a.ts'), 'export const a = 1;\n');
    const before = await computeWorkerBuildSignature({ root });

    await writeFile(path.join(src, 'a.ts'), 'export const a = 2;\n');
    const afterEdit = await computeWorkerBuildSignature({ root });
    assert.notEqual(before, afterEdit);

    await writeFile(path.join(src, 'a.ts'), 'export const a = 1;\n');
    await writeFile(path.join(root, 'unrelated.txt'), 'not part of the worker source\n');
    const afterNoise = await computeWorkerBuildSignature({ root });
    assert.equal(afterNoise, before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('covers nested source directories', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'worker-sig-'));
  try {
    const src = path.join(root, SIGNATURE_SOURCE_DIR);
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, 'a.ts'), 'export const a = 1;\n');
    const flat = await computeWorkerBuildSignature({ root });

    await mkdir(path.join(src, 'nested'), { recursive: true });
    await writeFile(path.join(src, 'nested', 'b.ts'), 'export const b = 2;\n');
    const nested = await computeWorkerBuildSignature({ root });
    assert.notEqual(nested, flat);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
