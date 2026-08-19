#!/usr/bin/env node

import { lstat, open, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";

const [
  outputPath,
  resultPath,
  sourceCommit,
  sourceTree,
  version,
  nodeImage,
  nginxImage,
  mediaGatewayPixelDecoderSha256,
] =
  process.argv.slice(2);
if (
  !outputPath ||
  !resultPath ||
  !sourceCommit ||
  !sourceTree ||
  !version ||
  !nodeImage ||
  !nginxImage ||
  !mediaGatewayPixelDecoderSha256 ||
  process.argv.length !== 10
) {
  throw new Error("invalid build-manifest arguments");
}
if (!path.isAbsolute(outputPath)) throw new Error("build manifest output must be absolute");
if (!/^[a-f0-9]{64}$/u.test(mediaGatewayPixelDecoderSha256)) {
  throw new Error("invalid media gateway decoder digest");
}

const requestedParent = path.dirname(outputPath);
const requestedParentStat = await lstat(requestedParent);
if (requestedParentStat.isSymbolicLink()) throw new Error("build manifest parent is a symlink");
const parent = await realpath(requestedParent);
const parentStat = await stat(parent);
if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) {
  throw new Error("build manifest parent is invalid");
}

const rows = (await readFile(resultPath, "utf8"))
  .trim()
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const [target, tag, imageId, size, user] = line.split("\t");
    if (!target || !tag || !/^sha256:[a-f0-9]{64}$/u.test(imageId) || !/^\d+$/u.test(size)) {
      throw new Error("invalid image result row");
    }
    return { target, tag, imageId, sizeBytes: Number(size), user };
  });
if (rows.length !== 7 || new Set(rows.map((row) => row.target)).size !== 7) {
  throw new Error("build manifest requires all seven image targets");
}
const expectedUsers = new Map([
  ["api", "10001:10001"],
  ["media-gateway", "10002:10002"],
  ["media-retention-worker", "10003:10003"],
  ["operator", "10001:10001"],
  ["hub-web", "101:101"],
  ["catalog-web", "101:101"],
  ["rockdev-web", "101:101"],
]);
for (const row of rows) {
  if (row.user !== expectedUsers.get(row.target)) {
    throw new Error(`image target has an unexpected runtime user: ${row.target}`);
  }
}
if ([...expectedUsers.keys()].some((target) => !rows.some((row) => row.target === target))) {
  throw new Error("build manifest image target set differs from the reviewed release");
}

const manifest = {
  schemaVersion: 1,
  version,
  source: { commit: sourceCommit, tree: sourceTree },
  buildFrontend:
    "docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e",
  baseImages: { node: nodeImage, nginx: nginxImage },
  mediaGatewayPixelDecoderSha256,
  buildArguments: {
    drawpileExtAuthGroup: process.env.TOPOMARE_DRAWPILE_EXTAUTH_GROUP,
    merginUrl: process.env.TOPOMARE_ROCKDEV_MERGIN_URL,
    drawpileClientUrl: process.env.TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL,
    catalogReviewUrlTemplate:
      process.env.TOPOMARE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE,
    mapTileUrlTemplate: process.env.TOPOMARE_ROCKDEV_MAP_TILE_URL_TEMPLATE,
    mapTileAttribution: process.env.TOPOMARE_ROCKDEV_MAP_TILE_ATTRIBUTION,
  },
  images: rows,
};

const handle = await open(outputPath, "wx", 0o600);
try {
  await handle.writeFile(`${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf8" });
  await handle.sync();
} finally {
  await handle.close();
}
