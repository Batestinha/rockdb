#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { writeWorkerBuildManifest } from "./verify-worker-release-evidence.mjs";

async function main() {
  const [outputPath, repositoryRoot, commit, tree, version, nodeBuildImage, resultPath] =
    process.argv.slice(2);
  if (process.argv.length !== 9) throw new Error("invalid worker build manifest arguments");
  await writeWorkerBuildManifest(outputPath, {
    repositoryRoot,
    commit,
    tree,
    version,
    nodeBuildImage,
    resultBytes: readFileSync(resultPath),
  });
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && pathToFileURL(resolve(invokedPath)).href === import.meta.url) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : "unknown worker build evidence failure";
    process.stderr.write(`Mergin worker build evidence rejected: ${message}\n`);
    process.exitCode = 1;
  });
}
