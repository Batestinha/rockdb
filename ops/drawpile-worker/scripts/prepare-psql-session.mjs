#!/usr/bin/env node

import { constants } from "node:fs";
import { open, writeFile } from "node:fs/promises";

const [mode, inputPath, outputPath] = process.argv.slice(2);
if (
  !["service", "pgpass", "worker-password"].includes(mode) ||
  !inputPath ||
  (mode === "service" ? !outputPath : outputPath !== undefined) ||
  process.argv.length !== (mode === "service" ? 5 : 4)
) {
  throw new Error(
    "usage: prepare-psql-session.mjs <service|pgpass|worker-password> <input-file> [service-file]",
  );
}

if (mode === "worker-password") {
  const workerPassword = await oneLineSecret(
    inputPath,
    4_096,
    "Drawpile worker database password",
  );
  requireOpaquePassword(workerPassword, "Drawpile worker database password");
  process.stdout.write(`${workerPassword}\n`);
  process.exit(0);
}

const adminUrlValue = await oneLineSecret(inputPath, 16_384, "admin database URL");
let adminUrl;
try {
  adminUrl = new URL(adminUrlValue);
} catch {
  throw new Error("admin database URL is invalid");
}
let adminPassword;
try {
  adminPassword = decodeURIComponent(adminUrl.password);
} catch {
  throw new Error("admin database URL password encoding is invalid");
}
if (
  !["postgres:", "postgresql:"].includes(adminUrl.protocol) ||
  adminUrl.username !== "topomare_owner" ||
  adminPassword !== adminUrl.password ||
  !adminUrl.hostname ||
  adminUrl.pathname !== "/topomare" ||
  adminUrl.search ||
  adminUrl.hash ||
  adminUrl.toString() !== adminUrlValue
) {
  throw new Error("admin database URL is not the exact owner credential shape");
}
requireOpaquePassword(adminPassword, "admin database URL password");

const port = adminUrl.port || "5432";
if (mode === "service") {
  const service = [
    "[topomare_drawpile_worker_admin]",
    `host=${adminUrl.hostname}`,
    `port=${port}`,
    "dbname=topomare",
    "user=topomare_owner",
    "sslmode=prefer",
    "",
  ].join("\n");
  await writeFile(outputPath, service, {
    encoding: "utf8",
    mode: 0o600,
    flag: "wx",
  });
} else {
  process.stdout.write(
    `${escapePgpass(adminUrl.hostname)}:${escapePgpass(port)}:topomare:topomare_owner:${escapePgpass(adminPassword)}\n`,
  );
}

function requireOpaquePassword(value, label) {
  if (!/^[A-Za-z0-9._~-]{32,255}$/u.test(value)) {
    throw new Error(`${label} must be URL-safe opaque text`);
  }
}

function escapePgpass(value) {
  return value.replaceAll("\\", "\\\\").replaceAll(":", "\\:");
}

async function oneLineSecret(path, maximumBytes, label) {
  if (typeof process.getuid !== "function") {
    throw new Error("database access provisioning requires a POSIX runtime identity");
  }
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new Error(`${label} file is unavailable`);
  }
  let bytes;
  try {
    const before = await file.stat({ bigint: true });
    if (
      !before.isFile() ||
      before.uid !== BigInt(process.getuid()) ||
      Number(before.mode & 0o7777n) !== 0o600 ||
      before.size < 1n ||
      before.size > BigInt(maximumBytes)
    ) {
      throw new Error(`${label} file ownership, mode, type, or size is invalid`);
    }
    bytes = Buffer.alloc(Number(before.size) + 1);
    let bytesRead = 0;
    while (bytesRead < bytes.byteLength) {
      const result = await file.read(bytes, bytesRead, bytes.byteLength - bytesRead, bytesRead);
      if (result.bytesRead === 0) break;
      bytesRead += result.bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (
      bytesRead !== Number(before.size) ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mode !== after.mode ||
      before.uid !== after.uid ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    ) {
      throw new Error(`${label} file changed while it was read`);
    }
    bytes = bytes.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
  let decoded;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${label} file is not valid UTF-8`);
  }
  const value = decoded.endsWith("\n") ? decoded.slice(0, -1) : decoded;
  if (!value || value !== value.trim() || /[\r\n\0]/u.test(value)) {
    throw new Error(`${label} file must contain one canonical line`);
  }
  return value;
}
