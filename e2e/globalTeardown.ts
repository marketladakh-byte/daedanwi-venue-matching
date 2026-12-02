import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export default async function globalTeardown(): Promise<void> {
  if (process.env.E2E_KEEP_TMP === '1' || process.env.E2E_BASE_URL) {
    return;
  }

  const dataDir = process.env.E2E_DATA_DIR;
  if (!dataDir) {
    return;
  }

  // Safety guard: only ever delete directories inside OS tmpdir with our prefix.
  const tmpRoot = path.resolve(os.tmpdir());
  const resolved = path.resolve(dataDir);
  if (
    resolved.startsWith(tmpRoot + path.sep) &&
    path.basename(resolved).startsWith('daedanwi-e2e-')
  ) {
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}
