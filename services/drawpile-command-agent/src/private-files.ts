import { constants } from "node:fs";
import { lstat, mkdir, open } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";

export function assertNormalizedAbsolutePath(path: string, label: string): void {
  if (!isAbsolute(path) || resolve(path) !== path || path === "/") {
    throw new Error(`${label} must be a normalized absolute non-root path`);
  }
}

export async function ensurePrivateDirectory(path: string): Promise<void> {
  assertNormalizedAbsolutePath(path, "state root");
  await mkdir(path, { recursive: false, mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const stat = await lstat(path, { bigint: true });
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    stat.uid !== currentUid() ||
    Number(stat.mode & 0o7777n) !== 0o700
  ) {
    throw new Error("state root must be an owner-only real directory");
  }
}

export interface PrivateStateFileIdentity {
  device: bigint;
  inode: bigint;
}

export async function preparePrivateStateFile(
  path: string,
): Promise<PrivateStateFileIdentity> {
  assertNormalizedAbsolutePath(path, "state file");
  let handle;
  try {
    handle = await open(
      path,
      constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW,
      0o600,
    );
    const stat = await handle.stat({ bigint: true });
    if (
      !stat.isFile() ||
      stat.uid !== currentUid() ||
      Number(stat.mode & 0o7777n) !== 0o600 ||
      stat.nlink !== 1n
    ) {
      throw new Error("invalid state file");
    }
    const parent = await lstat(dirname(path), { bigint: true });
    if (!parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== currentUid()) {
      throw new Error("invalid state file parent");
    }
    return { device: stat.dev, inode: stat.ino };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function readStablePrivateFile(
  path: string,
  maximumBytes: number,
  label: string,
): Promise<Buffer> {
  return (await readStablePrivateFileWithIdentity(path, maximumBytes, label)).bytes;
}

export interface StablePrivateFile {
  bytes: Buffer;
  device: bigint;
  inode: bigint;
}

export async function readStablePrivateFileWithIdentity(
  path: string,
  maximumBytes: number,
  label: string,
): Promise<StablePrivateFile> {
  assertNormalizedAbsolutePath(path, label);
  let handle;
  let bytes: Buffer | undefined;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = await handle.stat({ bigint: true });
    if (
      !before.isFile() ||
      before.uid !== currentUid() ||
      Number(before.mode & 0o7777n) !== 0o600 ||
      before.size < 1n ||
      before.size > BigInt(maximumBytes)
    ) {
      throw new Error("invalid private file");
    }
    bytes = Buffer.alloc(Number(before.size) + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const result = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (result.bytesRead === 0) break;
      offset += result.bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (
      offset !== Number(before.size) ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.mode !== after.mode ||
      before.uid !== after.uid ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    ) {
      throw new Error("private file changed while being read");
    }
    return {
      bytes: bytes.subarray(0, offset),
      device: before.dev,
      inode: before.ino,
    };
  } catch {
    bytes?.fill(0);
    throw new Error(`${label} could not be read safely`);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export function decodePrivateUtf8(bytes: Buffer, label: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${label} is not valid UTF-8`);
  }
}

function currentUid(): bigint {
  if (typeof process.getuid !== "function") {
    throw new Error("private file checks require a POSIX runtime");
  }
  return BigInt(process.getuid());
}
