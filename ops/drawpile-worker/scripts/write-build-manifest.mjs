#!/usr/bin/env node

import { lstat, open, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";

const [
  outputPath,
  sourceCommit,
  sourceTree,
  version,
  nodeImage,
  localTag,
  imageId,
  imageSize,
  imageUser,
] = process.argv.slice(2);

if (
  !outputPath ||
  !sourceCommit ||
  !sourceTree ||
  !version ||
  !nodeImage ||
  !localTag ||
  !imageId ||
  !imageSize ||
  !imageUser ||
  process.argv.length !== 11
) {
  throw new Error("invalid Drawpile worker build-manifest arguments");
}
if (!isAbsolute(outputPath)) throw new Error("build manifest output must be absolute");
if (!/^[a-f0-9]{40}$/u.test(sourceCommit) || !/^[a-f0-9]{40}$/u.test(sourceTree)) {
  throw new Error("build manifest source identity is invalid");
}
if (!/^node:[^\s@]+@sha256:[a-f0-9]{64}$/u.test(nodeImage)) {
  throw new Error("build manifest Node image is not immutable");
}
if (!/^[^\s@]+:[^\s@]+$/u.test(localTag)) {
  throw new Error("build manifest local tag is invalid");
}
if (!/^sha256:[a-f0-9]{64}$/u.test(imageId)) {
  throw new Error("build manifest image ID is invalid");
}
const sizeBytes = Number(imageSize);
if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || imageUser !== "10001:10001") {
  throw new Error("build manifest image result is invalid");
}

const requestedParent = dirname(outputPath);
const requestedParentStat = await lstat(requestedParent);
if (requestedParentStat.isSymbolicLink()) {
  throw new Error("build manifest parent is a symlink");
}
const canonicalParent = await realpath(requestedParent);
const parentStat = await stat(canonicalParent);
if (
  canonicalParent !== requestedParent ||
  !parentStat.isDirectory() ||
  parentStat.isSymbolicLink()
) {
  throw new Error("build manifest parent is invalid");
}

const manifest = {
  schemaVersion: 1,
  version,
  source: { commit: sourceCommit, tree: sourceTree },
  buildFrontend:
    "docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e",
  baseImage: nodeImage,
  image: {
    target: "drawpile-outbox-worker",
    localTag,
    imageId,
    sizeBytes,
    user: imageUser,
  },
};

const handle = await open(outputPath, "wx", 0o600);
try {
  await handle.writeFile(`${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf8" });
  await handle.sync();
} finally {
  await handle.close();
}
