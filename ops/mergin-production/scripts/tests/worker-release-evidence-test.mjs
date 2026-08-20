import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { chmod, link, mkdtemp, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  NODE_BUILD_IMAGE,
  createWorkerBuildManifest,
  createWorkerPublicationReceipt,
  verifyWorkerReleaseEvidence,
  writeWorkerPublicationReceipt,
} from "../verify-worker-release-evidence.mjs";

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const runtimeRoot = fileURLToPath(new URL("../..", import.meta.url));
const version = (await readFile(join(runtimeRoot, "VERSION"), "utf8")).trim();
const commit = execFileSync("git", ["-C", repositoryRoot, "rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
const tree = execFileSync("git", ["-C", repositoryRoot, "rev-parse", "HEAD^{tree}"], {
  encoding: "utf8",
}).trim();
const intakeTag = `ghcr.io/batestinha/topomare-mergin-intake-worker:${version}`;
const attachmentTag = `ghcr.io/batestinha/topomare-mergin-attachment-worker:${version}`;
const intakeId = `sha256:${"1".repeat(64)}`;
const attachmentId = `sha256:${"2".repeat(64)}`;
const intakeDigest = `sha256:${"a".repeat(64)}`;
const attachmentDigest = `sha256:${"b".repeat(64)}`;

function buildManifest() {
  return createWorkerBuildManifest({
    repositoryRoot,
    commit,
    tree,
    version,
    nodeBuildImage: NODE_BUILD_IMAGE,
    resultBytes: Buffer.from(
      [
        `mergin-intake-worker\t${intakeTag}\t${intakeId}\t100000001\t10001:10001\tlinux\tamd64\t${commit}\t${tree}\t${version}\tmergin-intake-worker`,
        `mergin-attachment-worker\t${attachmentTag}\t${attachmentId}\t100000002\t10002:10002\tlinux\tamd64\t${commit}\t${tree}\t${version}\tmergin-attachment-worker`,
      ].join("\n") + "\n",
    ),
  });
}

function privateDocument(document) {
  const bytes = Buffer.from(`${JSON.stringify(document, null, 2)}\n`);
  return {
    document,
    bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

function publication(build) {
  const buildEvidence = privateDocument(build);
  return createWorkerPublicationReceipt({
    buildManifest: build,
    buildManifestSha256: buildEvidence.sha256,
    resultBytes: Buffer.from(
      [
        `mergin-intake-worker\t${intakeTag}\t${intakeId}\t${intakeDigest}\t${intakeDigest}\t${intakeId}\tapplication/vnd.oci.image.manifest.v1+json\tprivate\ttrue`,
        `mergin-attachment-worker\t${attachmentTag}\t${attachmentId}\t${attachmentDigest}\t${attachmentDigest}\t${attachmentId}\tapplication/vnd.docker.distribution.manifest.v2+json\tprivate\ttrue`,
      ].join("\n") + "\n",
    ),
  });
}

function expected() {
  return {
    repositoryRoot,
    commit,
    tree,
    version,
    nodeBuildImage: NODE_BUILD_IMAGE,
    intakeTag,
    attachmentTag,
    intakeImage: `ghcr.io/batestinha/topomare-mergin-intake-worker@${intakeDigest}`,
    attachmentImage: `ghcr.io/batestinha/topomare-mergin-attachment-worker@${attachmentDigest}`,
  };
}

test("exact source, local build, private publication, and deploy RepoDigests are bound", () => {
  const build = buildManifest();
  const result = verifyWorkerReleaseEvidence({
    build: privateDocument(build),
    publication: privateDocument(publication(build)),
    expected: expected(),
  });
  assert.equal(result.workerImageReleaseVerified, true);
  assert.equal(result.productionDeploymentAuthorized, false);
});

test("source, push-resolution, remote-config, visibility, and deploy drift fail closed", () => {
  const build = buildManifest();
  const cases = [
    ["source context", (candidate) => { candidate.build.context.dockerfileSha256 = "0".repeat(64); }, /context/u],
    ["push digest", (candidate) => { candidate.images[0].resolvedTagDigest = `sha256:${"c".repeat(64)}`; }, /publication image/u],
    ["remote config", (candidate) => { candidate.images[0].remoteConfigDigest = attachmentId; }, /publication image/u],
    ["visibility", (candidate) => { candidate.images[0].packageVisibility = "public"; }, /publication image/u],
  ];
  for (const [label, mutate, pattern] of cases) {
    const changedBuild = structuredClone(build);
    const changedPublication = publication(changedBuild);
    if (label === "source context") mutate(changedBuild);
    else mutate(changedPublication);
    assert.throws(
      () => verifyWorkerReleaseEvidence({
        build: privateDocument(changedBuild),
        publication: privateDocument(changedPublication),
        expected: expected(),
      }),
      pattern,
      label,
    );
  }

  assert.throws(
    () => verifyWorkerReleaseEvidence({
      build: privateDocument(build),
      publication: privateDocument(publication(build)),
      expected: { ...expected(), intakeImage: `ghcr.io/batestinha/topomare-mergin-intake-worker@sha256:${"d".repeat(64)}` },
    }),
    /deployed intake RepoDigest differs/u,
  );
});

test("publication receipt creation is mode-0600 and no-overwrite", async () => {
  const root = await mkdtemp(join(tmpdir(), "topomare-mergin-worker-evidence."));
  try {
    await chmod(root, 0o700);
    const build = buildManifest();
    const path = join(root, "publication.json");
    const parameters = {
      buildManifest: build,
      buildManifestSha256: privateDocument(build).sha256,
      resultBytes: Buffer.from(
        [
          `mergin-intake-worker\t${intakeTag}\t${intakeId}\t${intakeDigest}\t${intakeDigest}\t${intakeId}\tapplication/vnd.oci.image.manifest.v1+json\tprivate\ttrue`,
          `mergin-attachment-worker\t${attachmentTag}\t${attachmentId}\t${attachmentDigest}\t${attachmentDigest}\t${attachmentId}\tapplication/vnd.oci.image.manifest.v1+json\tprivate\ttrue`,
        ].join("\n") + "\n",
      ),
    };
    await writeWorkerPublicationReceipt(path, parameters);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    await assert.rejects(() => writeWorkerPublicationReceipt(path, parameters), /EEXIST/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("CLI accepts canonical owner-private evidence and rejects a hard-link alias", async () => {
  const root = await mkdtemp(join(tmpdir(), "topomare-mergin-worker-cli."));
  try {
    await chmod(root, 0o700);
    const build = buildManifest();
    const buildPath = join(root, "build.json");
    const publicationPath = join(root, "publication.json");
    const buildBytes = Buffer.from(`${JSON.stringify(build, null, 2)}\n`);
    await writeFile(buildPath, buildBytes, { flag: "wx", mode: 0o600 });
    await writeWorkerPublicationReceipt(publicationPath, {
      buildManifest: build,
      buildManifestSha256: createHash("sha256").update(buildBytes).digest("hex"),
      resultBytes: Buffer.from(
        `mergin-intake-worker\t${intakeTag}\t${intakeId}\t${intakeDigest}\t${intakeDigest}\t${intakeId}\tapplication/vnd.oci.image.manifest.v1+json\tprivate\ttrue\n` +
        `mergin-attachment-worker\t${attachmentTag}\t${attachmentId}\t${attachmentDigest}\t${attachmentDigest}\t${attachmentId}\tapplication/vnd.oci.image.manifest.v1+json\tprivate\ttrue\n`,
      ),
    });
    const verifierPath = join(runtimeRoot, "scripts/verify-worker-release-evidence.mjs");
    const arguments_ = [
      verifierPath,
      "verify",
      buildPath,
      publicationPath,
      repositoryRoot,
      commit,
      tree,
      version,
      NODE_BUILD_IMAGE,
      intakeTag,
      attachmentTag,
      expected().intakeImage,
      expected().attachmentImage,
    ];
    const accepted = spawnSync(process.execPath, arguments_, { encoding: "utf8" });
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(JSON.parse(accepted.stdout).workerImageReleaseVerified, true);

    const aliasPath = join(root, "build.alias.json");
    await link(buildPath, aliasPath);
    const aliased = spawnSync(process.execPath, arguments_, { encoding: "utf8" });
    assert.equal(aliased.status, 1);
    assert.match(aliased.stderr, /exactly one filesystem link/u);
    await unlink(aliasPath);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("publisher keeps the token off argv and distinguishes absence from authority failures", async () => {
  const [publisher, builder, verifier, dockerfile] = await Promise.all([
    readFile(join(runtimeRoot, "scripts/publish-worker-images.sh"), "utf8"),
    readFile(join(runtimeRoot, "scripts/build-worker-image.sh"), "utf8"),
    readFile(join(runtimeRoot, "scripts/verify-worker-release-evidence.mjs"), "utf8"),
    readFile(join(runtimeRoot, "Dockerfile.worker"), "utf8"),
  ]);
  assert.match(dockerfile, /^# syntax=docker\/dockerfile:1\.7@sha256:[a-f0-9]{64}$/mu);
  assert.match(builder, /production worker images require an exact clean worktree/u);
  assert.match(builder, /--platform linux\/amd64/u);
  assert.match(builder, /write-worker-build-manifest\.mjs/u);
  assert.match(
    verifier,
    /assertExactCleanCheckout\(parameters\.repositoryRoot,[\s\S]*inspectLocalBuildImages\(manifest\);[\s\S]*assertExactCleanCheckout/u,
  );
  assert.match(verifier, /identity\.nlink === 1n/u);
  assert.match(publisher, /--password-stdin/u);
  assert.match(publisher, /DOCKER_CONFIG="\$\{docker_config\}"/u);
  assert.doesNotMatch(publisher, /--password(?:=|\s)/u);
  assert.doesNotMatch(publisher, /ghcrpat|cloudflareapi/u);
  assert.match(publisher, /!scopes\.has\("write:packages"\)/u);
  assert.match(publisher, /without repo or delete scope/u);
  assert.match(publisher, /404\) ;;/u);
  assert.match(publisher, /401\) die/u);
  assert.match(publisher, /403\) die/u);
  assert.match(publisher, /release tag appeared before its serial push/u);
  assert.match(
    publisher,
    /release tag appeared before its serial push[\s\S]*inspect_local_candidate[\s\S]*docker push "\$\{tag\}"[\s\S]*inspect_local_candidate[\s\S]*write-publication/u,
  );
  assert.match(publisher, /document\.visibility !== "private"/u);
});
