#!/usr/bin/env node

import { constants } from 'node:fs';
import { open, realpath, unlink } from 'node:fs/promises';

const paths = process.argv.slice(2);
if (paths.length !== 2 || paths.some((path) => !path.startsWith('/')) || paths[0] === paths[1]) {
  throw new Error('usage: remove-retired-secret.mjs /absolute/password /absolute/expiry');
}
for (const path of paths) {
  if (await realpath(path) !== path) throw new Error(`retired secret path is not canonical: ${path}`);
  const handle = await open(path, constants.O_WRONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.uid !== BigInt(process.getuid()) ||
        Number(stat.mode & 0o7777n) !== 0o600 || stat.nlink !== 1n || stat.size < 1n || stat.size > 16_384n) {
      throw new Error(`retired secret file contract failed: ${path}`);
    }
    await handle.truncate(0);
    await handle.sync();
  } finally { await handle.close(); }
  await unlink(path);
}
