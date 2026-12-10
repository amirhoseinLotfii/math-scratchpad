import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const SIGNATURE_SOURCE_DIR = 'worker/src';

async function listFiles(base, relative = '') {
  const entries = await readdir(path.join(base, relative), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relativePath = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await listFiles(base, relativePath));
    else if (entry.isFile()) files.push(relativePath);
  }
  return files;
}

/** Content-addressed identity of the Worker source tree; equal sources produce equal signatures. */
export async function computeWorkerBuildSignature({ root = projectRoot, dir = SIGNATURE_SOURCE_DIR } = {}) {
  const base = path.resolve(root, dir);
  const files = (await listFiles(base)).sort();
  const hash = createHash('sha256');
  for (const relative of files) {
    hash.update(relative);
    hash.update('\0');
    hash.update(await readFile(path.join(base, relative)));
    hash.update('\0');
  }
  return hash.digest('hex');
}
