#!/usr/bin/env node

import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";

const [
  manifestPath,
  expectedCommit,
  expectedTree,
  expectedVersion,
  expectedNodeImage,
  expectedLocalTag,
  imageResultPath,
] = process.argv.slice(2);
if (
  !manifestPath ||
  !expectedCommit ||
  !expectedTree ||
  !expectedVersion ||
  !expectedNodeImage ||
  !expectedLocalTag ||
  ![8, 9].includes(process.argv.length)
) {
  throw new Error("invalid Drawpile worker provenance-validation arguments");
}
if (!isAbsolute(manifestPath) || typeof process.getuid !== "function") {
  throw new Error("build manifest must be an absolute operator-owned file");
}

const manifest = JSON.parse(
  await readStablePrivateFile(manifestPath, 65_536, process.getuid(), "build manifest"),
);
requireExactKeys(manifest, [
  "baseImage",
  "buildFrontend",
  "image",
  "schemaVersion",
  "source",
  "version",
]);
requireExactKeys(manifest.source, ["commit", "tree"]);
requireExactKeys(manifest.image, [
  "imageId",
  "localTag",
  "sizeBytes",
  "target",
  "user",
]);
if (
  manifest.schemaVersion !== 1 ||
  manifest.version !== expectedVersion ||
  manifest.source.commit !== expectedCommit ||
  manifest.source.tree !== expectedTree ||
  manifest.buildFrontend !==
    "docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e" ||
  manifest.baseImage !== expectedNodeImage ||
  manifest.image.target !== "drawpile-outbox-worker" ||
  manifest.image.localTag !== expectedLocalTag ||
  !/^sha256:[a-f0-9]{64}$/u.test(manifest.image.imageId) ||
  !Number.isSafeInteger(manifest.image.sizeBytes) ||
  manifest.image.sizeBytes < 1 ||
  manifest.image.user !== "10001:10001"
) {
  throw new Error("Drawpile worker build provenance differs from this exact source/image target");
}

if (imageResultPath) {
  const fields = (
    await readStablePrivateFile(
      imageResultPath,
      1_024,
      process.getuid(),
      "image inspection result",
    )
  )
    .trim()
    .split(/\s+/u);
  if (
    fields.length !== 3 ||
    fields[0] !== manifest.image.imageId ||
    Number(fields[1]) !== manifest.image.sizeBytes ||
    fields[2] !== manifest.image.user
  ) {
    throw new Error("deployed Drawpile worker image differs from its build provenance");
  }
}

function requireExactKeys(value, expected) {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).sort().join("\0") !== [...expected].sort().join("\0")
  ) {
    throw new Error("build manifest shape differs from the exact contract");
  }
}

async function readStablePrivateFile(path, maximumBytes, expectedUid, label) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new Error(`${label} is unavailable`);
  }
  let bytes;
  try {
    const before = await file.stat({ bigint: true });
    if (
      !before.isFile() ||
      before.uid !== BigInt(expectedUid) ||
      Number(before.mode & 0o7777n) !== 0o600 ||
      before.size < 1n ||
      before.size > BigInt(maximumBytes)
    ) {
      throw new Error(`${label} ownership, mode, type, or size is invalid`);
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
      throw new Error(`${label} changed while it was read`);
    }
    bytes = bytes.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${label} is not valid UTF-8`);
  }
}
