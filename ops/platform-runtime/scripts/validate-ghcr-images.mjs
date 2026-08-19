#!/usr/bin/env node

import { readFile } from "node:fs/promises";

const [mode, ...images] = process.argv.slice(2);
const targets = [
  ["api", "ghcr.io/batestinha/topomare-api"],
  ["media-gateway", "ghcr.io/batestinha/topomare-media-gateway"],
  ["media-retention-worker", "ghcr.io/batestinha/topomare-media-retention-worker"],
  ["operator", "ghcr.io/batestinha/topomare-operator"],
  ["hub-web", "ghcr.io/batestinha/topomare-hub-web"],
  ["catalog-web", "ghcr.io/batestinha/topomare-catalog-web"],
  ["rockdev-web", "ghcr.io/batestinha/topomare-rockdev-web"],
];

if (!new Set(["build", "deploy"]).has(mode) || images.length !== targets.length) {
  throw new Error("usage: validate-ghcr-images.mjs <build|deploy> <seven ordered image references>");
}

const version = (await readFile(new URL("../VERSION", import.meta.url), "utf8")).trim();
if (!/^\d+\.\d+\.\d+-precutover\.\d+$/u.test(version)) {
  throw new Error("platform runtime VERSION is invalid");
}

for (const [index, [target, repository]] of targets.entries()) {
  const image = images[index];
  if (mode === "build") {
    if (image !== `${repository}:${version}`) {
      throw new Error(`${target} build tag differs from the reviewed GHCR release contract`);
    }
    continue;
  }

  const prefix = `${repository}@sha256:`;
  const digest = image.startsWith(prefix) ? image.slice(prefix.length) : "";
  if (!/^[a-f0-9]{64}$/u.test(digest) || /^0{64}$/u.test(digest)) {
    throw new Error(`${target} deploy image differs from the reviewed GHCR digest contract`);
  }
}
