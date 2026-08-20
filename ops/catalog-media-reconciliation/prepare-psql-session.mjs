#!/usr/bin/env node

import { constants } from "node:fs";
import { open, writeFile } from "node:fs/promises";

const [mode, inputPath, outputPath] = process.argv.slice(2);
if (!['service', 'pgpass', 'password', 'expiry'].includes(mode) || !inputPath ||
    (mode === 'service') !== Boolean(outputPath)) {
  throw new Error('usage: prepare-psql-session.mjs service|pgpass|password INPUT [OUTPUT]');
}
const value = await oneLinePrivateFile(inputPath, mode === 'password' ? 4096 : 16384);
if (mode === 'password') {
  requireOpaquePassword(value, 'reconciler password');
  process.stdout.write(`${value}\n`);
  process.exit(0);
}
if (mode === 'expiry') {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.]000Z$/u.test(value)) {
    throw new Error('reconciler expiry is not canonical UTC milliseconds');
  }
  process.stdout.write(`${value}\n`);
  process.exit(0);
}
let url;
try { url = new URL(value); } catch { throw new Error('owner database URL is invalid'); }
let password;
try { password = decodeURIComponent(url.password); } catch {
  throw new Error('owner database URL password encoding is invalid');
}
if (url.protocol !== 'postgresql:' || decodeURIComponent(url.username) !== 'topomare_owner' ||
    !url.hostname || !url.port || url.pathname !== '/topomare' || url.search || url.hash) {
  throw new Error('owner database URL must name topomare_owner on one explicit topomare endpoint');
}
requireOpaquePassword(password, 'owner database password');
if (mode === 'service') {
  await writeFile(outputPath, [
    '[topomare_media_reconciler_provisioner]',
    `host=${url.hostname}`,
    `port=${url.port}`,
    'dbname=topomare',
    'user=topomare_owner',
    'sslmode=prefer',
    '',
  ].join('\n'), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
} else {
  process.stdout.write(
    `${escapePgpass(url.hostname)}:${escapePgpass(url.port)}:topomare:topomare_owner:${escapePgpass(password)}\n`,
  );
}

function requireOpaquePassword(secret, label) {
  if (!/^[A-Za-z0-9._~-]{32,255}$/u.test(secret)) throw new Error(`${label} is not URL-safe opaque text`);
}
function escapePgpass(part) { return part.replaceAll('\\', '\\\\').replaceAll(':', '\\:'); }
async function oneLinePrivateFile(path, maximumBytes) {
  if (typeof process.getuid !== 'function') throw new Error('POSIX runtime identity is required');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.uid !== BigInt(process.getuid()) ||
        Number(before.mode & 0o7777n) !== 0o600 || before.nlink !== 1n ||
        before.size < 1n || before.size > BigInt(maximumBytes)) {
      throw new Error('credential file ownership, mode, link count, type, or size is invalid');
    }
    const bytes = await handle.readFile();
    const after = await handle.stat({ bigint: true });
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mode !== after.mode || before.uid !== after.uid || before.mtimeNs !== after.mtimeNs ||
        before.ctimeNs !== after.ctimeNs) throw new Error('credential file changed while read');
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch {
      throw new Error('credential file is not UTF-8');
    }
    if (!text.endsWith('\n') || text.slice(0, -1).includes('\n') ||
        text.slice(0, -1) !== text.slice(0, -1).trim()) throw new Error('credential must be one canonical line');
    return text.slice(0, -1);
  } finally { await handle.close(); }
}
