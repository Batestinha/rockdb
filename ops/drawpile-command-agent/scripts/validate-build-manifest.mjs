#!/usr/bin/env node
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";

const [
  path,
  commit,
  tree,
  version,
  nodeImage,
  nativeImage,
  drawpileServerImage,
  drawpileServerCommit,
  drawpileServerTree,
  tag,
  imageResultPath,
] = process.argv.slice(2);
if (
  ![12, 13].includes(process.argv.length) ||
  !path || !isAbsolute(path) ||
  typeof process.getuid !== "function"
) {
  throw new Error("invalid manifest validation arguments");
}
const text = await readStableOwnerFile(path, 65_536, "build manifest");
const manifest = JSON.parse(text);
const exactKeys = (value, keys) =>
  value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
if (
  !exactKeys(manifest, [
    "schemaVersion",
    "service",
    "version",
    "releaseStatus",
    "source",
    "baseImages",
    "runtimeImages",
    "runtimeSources",
    "requiredServerCapability",
    "image",
  ]) ||
  !exactKeys(manifest.source, ["commit", "tree"]) ||
  !exactKeys(manifest.baseImages, ["node", "nativeCompanion"]) ||
  !exactKeys(manifest.runtimeImages, ["drawpileServer"]) ||
  !exactKeys(manifest.runtimeSources, ["drawpileServer"]) ||
  !exactKeys(manifest.runtimeSources.drawpileServer, ["commit", "tree"]) ||
  !exactKeys(manifest.image, ["localTag", "imageId", "sizeBytes", "user", "target"]) ||
  manifest.schemaVersion !== 1 ||
  manifest.service !== "topomare-drawpile-command-agent" ||
  manifest.version !== version ||
  manifest.releaseStatus !== "BLOCKED_PENDING_NATIVE_AND_DURABLE_SERVER_E2E_PIN" ||
  manifest.source.commit !== commit || manifest.source.tree !== tree ||
  manifest.baseImages.node !== nodeImage ||
  manifest.baseImages.nativeCompanion !== nativeImage ||
  manifest.runtimeImages.drawpileServer !== drawpileServerImage ||
  manifest.runtimeSources.drawpileServer.commit !== drawpileServerCommit ||
  manifest.runtimeSources.drawpileServer.tree !== drawpileServerTree ||
  !/^[^\s@]+@sha256:[a-f0-9]{64}$/u.test(manifest.runtimeImages.drawpileServer) ||
  /@sha256:0{64}$/u.test(manifest.runtimeImages.drawpileServer) ||
  !/^[a-f0-9]{40}$/u.test(manifest.runtimeSources.drawpileServer.commit) ||
  /^0{40}$/u.test(manifest.runtimeSources.drawpileServer.commit) ||
  !/^[a-f0-9]{40}$/u.test(manifest.runtimeSources.drawpileServer.tree) ||
  /^0{40}$/u.test(manifest.runtimeSources.drawpileServer.tree) ||
  manifest.requiredServerCapability !== "topomare-durable-sync-v1" ||
  manifest.image.localTag !== tag ||
  manifest.image.user !== "10001:10001" ||
  manifest.image.target !== "drawpile-command-agent" ||
  !/^sha256:[a-f0-9]{64}$/u.test(manifest.image.imageId) ||
  !Number.isSafeInteger(manifest.image.sizeBytes) || manifest.image.sizeBytes < 1
) {
  throw new Error("build manifest differs from the exact blocked candidate");
}

if (imageResultPath) {
  if (!isAbsolute(imageResultPath)) {
    throw new Error("image inspection result path must be absolute");
  }
  const fields = (await readStableOwnerFile(
    imageResultPath,
    1_024,
    "image inspection result",
  )).trim().split(/\s+/u);
  if (
    fields.length !== 3 ||
    fields[0] !== manifest.image.imageId ||
    Number(fields[1]) !== manifest.image.sizeBytes ||
    fields[2] !== manifest.image.user
  ) {
    throw new Error("candidate image differs from its build provenance");
  }
}

async function readStableOwnerFile(filePath, maximumBytes, label) {
  let file;
  let bytes;
  try {
    file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = await file.stat({ bigint: true });
    if (
      !before.isFile() ||
      before.uid !== BigInt(process.getuid()) ||
      Number(before.mode & 0o7777n) !== 0o600 ||
      before.size < 1n ||
      before.size > BigInt(maximumBytes)
    ) {
      throw new Error(`${label} ownership, mode, type, or size is invalid`);
    }
    bytes = Buffer.alloc(Number(before.size) + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const result = await file.read(bytes, offset, bytes.length - offset, offset);
      if (result.bytesRead === 0) break;
      offset += result.bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (
      offset !== Number(before.size) ||
      before.dev !== after.dev || before.ino !== after.ino ||
      before.mode !== after.mode || before.uid !== after.uid ||
      before.size !== after.size || before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    ) {
      throw new Error(`${label} changed while it was read`);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset));
  } catch {
    throw new Error(`${label} could not be read safely`);
  } finally {
    await file?.close().catch(() => undefined);
  }
}
