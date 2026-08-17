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
  imageId,
  sizeText,
  user,
] = process.argv.slice(2);
if (
  process.argv.length !== 15 ||
  !path || !isAbsolute(path) ||
  !/^[a-f0-9]{40}$/u.test(commit ?? "") ||
  !/^[a-f0-9]{40}$/u.test(tree ?? "") ||
  !version ||
  !/^node:22-alpine@sha256:[a-f0-9]{64}$/u.test(nodeImage ?? "") ||
  !/^[^\s@]+@sha256:[a-f0-9]{64}$/u.test(nativeImage ?? "") ||
  /@sha256:0{64}$/u.test(nativeImage ?? "") ||
  !/^[^\s@]+@sha256:[a-f0-9]{64}$/u.test(drawpileServerImage ?? "") ||
  /@sha256:0{64}$/u.test(drawpileServerImage ?? "") ||
  !/^[a-f0-9]{40}$/u.test(drawpileServerCommit ?? "") ||
  /^0{40}$/u.test(drawpileServerCommit ?? "") ||
  !/^[a-f0-9]{40}$/u.test(drawpileServerTree ?? "") ||
  /^0{40}$/u.test(drawpileServerTree ?? "") ||
  !/^[^\s@]+:[^\s@]+$/u.test(tag ?? "") ||
  !/^sha256:[a-f0-9]{64}$/u.test(imageId ?? "") ||
  !Number.isSafeInteger(Number(sizeText)) || Number(sizeText) < 1 ||
  user !== "10001:10001"
) {
  throw new Error("invalid command-agent build provenance arguments");
}
const manifest = {
  schemaVersion: 1,
  service: "topomare-drawpile-command-agent",
  version,
  releaseStatus: "BLOCKED_PENDING_NATIVE_AND_DURABLE_SERVER_E2E_PIN",
  source: { commit, tree },
  baseImages: { node: nodeImage, nativeCompanion: nativeImage },
  runtimeImages: { drawpileServer: drawpileServerImage },
  runtimeSources: {
    drawpileServer: {
      commit: drawpileServerCommit,
      tree: drawpileServerTree,
    },
  },
  requiredServerCapability: "topomare-durable-sync-v1",
  image: {
    localTag: tag,
    imageId,
    sizeBytes: Number(sizeText),
    user,
    target: "drawpile-command-agent",
  },
};
let file;
try {
  file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  await file.writeFile(`${JSON.stringify(manifest)}\n`, "utf8");
  await file.sync();
} finally {
  await file?.close().catch(() => undefined);
}
