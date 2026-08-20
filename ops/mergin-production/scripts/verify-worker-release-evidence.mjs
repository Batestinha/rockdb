#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const BUILD_SCHEMA = "topomare.mergin-worker-build.v1";
export const PUBLICATION_SCHEMA = "topomare.mergin-worker-publication.v1";
export const VERIFICATION_SCHEMA = "topomare.mergin-worker-release-verification.v1";
export const BUILD_FRONTEND =
  "docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e";
export const NODE_BUILD_IMAGE =
  "node:22-bookworm-slim@sha256:6c74791e557ce11fc957704f6d4fe134a7bc8d6f5ca4403205b2966bd488f6b3";
export const BUILD_PLATFORM = "linux/amd64";

const SHA1 = /^[a-f0-9]{40}$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const IMAGE_ID = /^sha256:[a-f0-9]{64}$/u;
const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+-precutover\.[1-9][0-9]*$/u;
const MAX_EVIDENCE_BYTES = 4 * 1024 * 1024;
const REVIEWED_SOURCE_PATHS = Object.freeze([
  "package.json",
  "package-lock.json",
  "tsconfig.base.json",
  "packages/contracts",
  "packages/migration-tools/package.json",
  "packages/pixel-decoder",
  "packages/web-ui/package.json",
  "services/api",
  "services/mergin-attachment-worker",
  "apps/hub-web/package.json",
  "apps/catalog-web/package.json",
  "apps/rockdev-web/package.json",
]);

function imageSpecifications(version) {
  return [
    {
      target: "mergin-intake-worker",
      repository: "ghcr.io/batestinha/topomare-mergin-intake-worker",
      localTag: `ghcr.io/batestinha/topomare-mergin-intake-worker:${version}`,
      user: "10001:10001",
    },
    {
      target: "mergin-attachment-worker",
      repository: "ghcr.io/batestinha/topomare-mergin-attachment-worker",
      localTag: `ghcr.io/batestinha/topomare-mergin-attachment-worker:${version}`,
      user: "10002:10002",
    },
  ];
}

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function exactKeys(value, expected, label) {
  invariant(value !== null && typeof value === "object" && !Array.isArray(value), `${label} must be an object`);
  invariant(
    Object.keys(value).sort().join("\0") === [...expected].sort().join("\0"),
    `${label} shape differs from the reviewed contract`,
  );
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function runGit(repositoryRoot, arguments_, encoding = "utf8") {
  const result = spawnSync("git", ["-C", repositoryRoot, ...arguments_], {
    encoding,
    maxBuffer: 64 * 1024 * 1024,
  });
  invariant(result.status === 0, `git ${arguments_[0] ?? "command"} failed while binding build sources`);
  return result.stdout;
}

function assertRepository(repositoryRoot) {
  invariant(isAbsolute(repositoryRoot), "repository root must be absolute");
  const canonical = realpathSync(repositoryRoot);
  invariant(canonical === resolve(repositoryRoot), "repository root must be canonical");
  invariant(statSync(canonical).isDirectory(), "repository root must be a directory");
  return canonical;
}

function assertEvidenceOutsideRepository(path, repositoryRoot, label) {
  invariant(isAbsolute(path) && resolve(path) === path, `${label} path must be absolute and normalized`);
  const rootPrefix = repositoryRoot.endsWith("/") ? repositoryRoot : `${repositoryRoot}/`;
  invariant(path !== repositoryRoot && !path.startsWith(rootPrefix), `${label} must remain outside the source checkout`);
}

function gitBlob(repositoryRoot, commit, path) {
  const value = runGit(repositoryRoot, ["show", `${commit}:${path}`], null);
  invariant(Buffer.isBuffer(value), `could not read reviewed source ${path}`);
  return value;
}

function gitBlobBatch(repositoryRoot, objectIds) {
  const result = spawnSync("git", ["-C", repositoryRoot, "cat-file", "--batch"], {
    input: `${objectIds.join("\n")}\n`,
    encoding: null,
    maxBuffer: 128 * 1024 * 1024,
  });
  invariant(result.status === 0 && Buffer.isBuffer(result.stdout), "git cat-file batch failed while binding build sources");
  const blobs = [];
  let offset = 0;
  for (const expectedObjectId of objectIds) {
    const newline = result.stdout.indexOf(0x0a, offset);
    invariant(newline > offset, "git cat-file returned an invalid blob header");
    const header = result.stdout.subarray(offset, newline).toString("ascii");
    const match = /^([a-f0-9]{40}) blob ([1-9][0-9]*|0)$/u.exec(header);
    invariant(match !== null && match[1] === expectedObjectId, "git cat-file returned an unexpected blob identity");
    const size = Number(match[2]);
    invariant(Number.isSafeInteger(size) && size >= 0, "git cat-file returned an invalid blob size");
    const start = newline + 1;
    const end = start + size;
    invariant(end < result.stdout.length && result.stdout[end] === 0x0a, "git cat-file returned a truncated blob");
    blobs.push(result.stdout.subarray(start, end));
    offset = end + 1;
  }
  invariant(offset === result.stdout.length, "git cat-file returned trailing build-source data");
  return blobs;
}

function reviewedSourceEvidence(repositoryRoot, commit, tree) {
  invariant(SHA1.test(commit) && SHA1.test(tree), "source commit or tree is invalid");
  const actualTree = runGit(repositoryRoot, ["rev-parse", "--verify", `${commit}^{tree}`]).trim();
  invariant(actualTree === tree, "source tree does not belong to the exact commit");

  const listing = runGit(
    repositoryRoot,
    ["ls-tree", "-r", "-z", commit, "--", ...REVIEWED_SOURCE_PATHS],
    null,
  );
  const entries = [];
  for (const row of listing.toString("utf8").split("\0").filter(Boolean)) {
    const match = /^(100644|100755) blob ([a-f0-9]{40})\t([^\0-\x1f\x7f]+)$/u.exec(row);
    invariant(match !== null, "reviewed build input is not a regular tracked file");
    const [, mode, objectId, path] = match;
    entries.push({ path, mode, objectId });
  }
  entries.sort((left, right) => left.path.localeCompare(right.path, "en"));
  invariant(entries.length >= 100, "reviewed worker source set is unexpectedly incomplete");
  for (const required of [
    "package.json",
    "package-lock.json",
    "tsconfig.base.json",
    "packages/contracts/package.json",
    "packages/migration-tools/package.json",
    "packages/pixel-decoder/package.json",
    "packages/web-ui/package.json",
    "services/api/package.json",
    "services/mergin-attachment-worker/package.json",
    "apps/hub-web/package.json",
    "apps/catalog-web/package.json",
    "apps/rockdev-web/package.json",
  ]) {
    invariant(entries.some((entry) => entry.path === required), `reviewed build input is missing ${required}`);
  }
  const blobs = gitBlobBatch(repositoryRoot, entries.map((entry) => entry.objectId));
  const hashedEntries = entries.map(({ path, mode }, index) => ({
    path,
    mode,
    sha256: sha256(blobs[index]),
  }));
  const aggregate = createHash("sha256");
  for (const entry of hashedEntries) {
    aggregate.update(entry.path).update("\0").update(entry.mode).update("\0").update(entry.sha256).update("\0");
  }

  const dockerfile = gitBlob(repositoryRoot, commit, "ops/mergin-production/Dockerfile.worker");
  invariant(
    dockerfile.toString("utf8").startsWith(`# syntax=${BUILD_FRONTEND}\n`),
    "worker Dockerfile frontend is not pinned to the reviewed digest",
  );
  const dockerignore = gitBlob(repositoryRoot, commit, ".dockerignore");
  return {
    dockerfileSha256: sha256(dockerfile),
    dockerignoreSha256: sha256(dockerignore),
    reviewedSourceFilesSha256: aggregate.digest("hex"),
    reviewedSourceFileCount: hashedEntries.length,
    reviewedSourceFiles: hashedEntries,
  };
}

function parseBuildRows(bytes, version, commit, tree) {
  const rows = new TextDecoder("utf-8", { fatal: true })
    .decode(bytes)
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((row) => row.split("\t"));
  const specifications = imageSpecifications(version);
  invariant(rows.length === specifications.length, "worker build results must contain exactly two images");
  return rows.map((fields, index) => {
    invariant(fields.length === 11, "worker build result row shape is invalid");
    const [
      target,
      localTag,
      imageId,
      sizeValue,
      user,
      os,
      architecture,
      sourceCommitLabel,
      sourceTreeLabel,
      versionLabel,
      targetLabel,
    ] = fields;
    const expected = specifications[index];
    const sizeBytes = Number(sizeValue);
    invariant(
      target === expected.target && localTag === expected.localTag && user === expected.user,
      "worker build result target, package, tag, or runtime user differs",
    );
    invariant(IMAGE_ID.test(imageId), "worker build result image ID is invalid");
    invariant(Number.isSafeInteger(sizeBytes) && sizeBytes > 0, "worker build result size is invalid");
    invariant(os === "linux" && architecture === "amd64", "worker build result platform differs");
    invariant(
      sourceCommitLabel === commit &&
        sourceTreeLabel === tree &&
        versionLabel === version &&
        targetLabel === target,
      "worker build result source, VERSION, or target labels differ",
    );
    return {
      target,
      repository: expected.repository,
      localTag,
      imageId,
      sizeBytes,
      user,
      platform: BUILD_PLATFORM,
      labels: {
        sourceCommit: sourceCommitLabel,
        sourceTree: sourceTreeLabel,
        version: versionLabel,
        target: targetLabel,
      },
    };
  });
}

export function createWorkerBuildManifest({
  repositoryRoot,
  commit,
  tree,
  version,
  nodeBuildImage,
  resultBytes,
}) {
  const root = assertRepository(repositoryRoot);
  invariant(VERSION.test(version), "worker VERSION is invalid");
  invariant(nodeBuildImage === NODE_BUILD_IMAGE, "worker Node base differs from the reviewed digest");
  const context = reviewedSourceEvidence(root, commit, tree);
  return {
    schemaVersion: BUILD_SCHEMA,
    version,
    source: { commit, tree, cleanWorktree: true },
    build: {
      frontend: BUILD_FRONTEND,
      platform: BUILD_PLATFORM,
      baseImage: nodeBuildImage,
      context,
    },
    images: parseBuildRows(resultBytes, version, commit, tree),
  };
}

export function assertExactCleanCheckout(repositoryRoot, commit, tree) {
  const root = assertRepository(repositoryRoot);
  invariant(
    runGit(root, ["status", "--porcelain=v1", "--untracked-files=all"]) === "",
    "release evidence requires an exact clean worktree",
  );
  invariant(runGit(root, ["rev-parse", "--verify", "HEAD"]).trim() === commit, "release commit is not current HEAD");
  invariant(
    runGit(root, ["rev-parse", "--verify", "HEAD^{tree}"]).trim() === tree,
    "release tree is not the current HEAD tree",
  );
}

export function inspectLocalBuildImages(manifest) {
  for (const image of manifest.images) {
    const result = spawnSync(
      "docker",
      [
        "image",
        "inspect",
        "--format",
        '{{.Id}}{{"\\t"}}{{.Size}}{{"\\t"}}{{.Config.User}}{{"\\t"}}{{.Os}}/{{.Architecture}}{{"\\t"}}{{index .Config.Labels "org.opencontainers.image.revision"}}{{"\\t"}}{{index .Config.Labels "io.topomare.source.tree"}}{{"\\t"}}{{index .Config.Labels "org.opencontainers.image.version"}}{{"\\t"}}{{index .Config.Labels "io.topomare.worker.target"}}',
        image.localTag,
      ],
      { encoding: "utf8", maxBuffer: 1024 * 1024 },
    );
    invariant(result.status === 0, `local worker image is unavailable: ${image.localTag}`);
    invariant(
      result.stdout.trim() ===
        `${image.imageId}\t${image.sizeBytes}\t${image.user}\t${image.platform}\t` +
          `${image.labels.sourceCommit}\t${image.labels.sourceTree}\t${image.labels.version}\t${image.labels.target}`,
      `local worker image differs from its inspected build result: ${image.target}`,
    );
  }
}

function validateBuildManifest(manifest, expected) {
  exactKeys(manifest, ["schemaVersion", "version", "source", "build", "images"], "build manifest");
  exactKeys(manifest.source, ["commit", "tree", "cleanWorktree"], "build manifest source");
  exactKeys(manifest.build, ["frontend", "platform", "baseImage", "context"], "build manifest build");
  exactKeys(
    manifest.build.context,
    [
      "dockerfileSha256",
      "dockerignoreSha256",
      "reviewedSourceFilesSha256",
      "reviewedSourceFileCount",
      "reviewedSourceFiles",
    ],
    "build manifest context",
  );
  invariant(manifest.schemaVersion === BUILD_SCHEMA, "build manifest schema differs");
  invariant(manifest.version === expected.version && VERSION.test(manifest.version), "build manifest VERSION differs");
  invariant(
    manifest.source.commit === expected.commit &&
      manifest.source.tree === expected.tree &&
      manifest.source.cleanWorktree === true,
    "build manifest source differs from the exact clean release",
  );
  invariant(
    manifest.build.frontend === BUILD_FRONTEND &&
      manifest.build.platform === BUILD_PLATFORM &&
      manifest.build.baseImage === NODE_BUILD_IMAGE &&
      expected.nodeBuildImage === NODE_BUILD_IMAGE,
    "build manifest frontend, platform, or base image differs",
  );
  const reviewedContext = reviewedSourceEvidence(
    expected.repositoryRoot,
    expected.commit,
    expected.tree,
  );
  invariant(
    JSON.stringify(manifest.build.context) === JSON.stringify(reviewedContext),
    "build manifest Dockerfile, context, or source-file digests differ",
  );

  invariant(Array.isArray(manifest.images) && manifest.images.length === 2, "build manifest image set differs");
  const specifications = imageSpecifications(expected.version);
  manifest.images.forEach((image, index) => {
    exactKeys(
      image,
      ["target", "repository", "localTag", "imageId", "sizeBytes", "user", "platform", "labels"],
      `build manifest image ${index}`,
    );
    const specification = specifications[index];
    exactKeys(image.labels, ["sourceCommit", "sourceTree", "version", "target"], `build manifest image ${index} labels`);
    invariant(
      image.target === specification.target &&
        image.repository === specification.repository &&
        image.localTag === specification.localTag &&
        image.user === specification.user &&
        image.platform === BUILD_PLATFORM &&
        IMAGE_ID.test(image.imageId) &&
        Number.isSafeInteger(image.sizeBytes) &&
        image.sizeBytes > 0 &&
        image.labels.sourceCommit === expected.commit &&
        image.labels.sourceTree === expected.tree &&
        image.labels.version === expected.version &&
        image.labels.target === specification.target,
      "build manifest image identity differs",
    );
  });
  invariant(manifest.images[0].repository !== manifest.images[1].repository, "worker packages are not distinct");
  invariant(
    expected.intakeTag === specifications[0].localTag &&
      expected.attachmentTag === specifications[1].localTag,
    "configured worker build tags are not collision-free exact VERSION tags",
  );
}

function parsePublicationRows(bytes, buildManifest) {
  const rows = new TextDecoder("utf-8", { fatal: true })
    .decode(bytes)
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((row) => row.split("\t"));
  invariant(rows.length === 2, "publication result must contain exactly two images");
  return rows.map((fields, index) => {
    invariant(fields.length === 9, "publication result row shape is invalid");
    const [
      target,
      localTag,
      localImageId,
      pushDigest,
      resolvedDigest,
      remoteConfigDigest,
      mediaType,
      visibility,
      absence,
    ] = fields;
    const built = buildManifest.images[index];
    invariant(
      target === built.target && localTag === built.localTag && localImageId === built.imageId,
      "published worker differs from the exact local build",
    );
    invariant(
      IMAGE_ID.test(pushDigest) && pushDigest === resolvedDigest,
      "pushed digest and independently resolved remote digest differ",
    );
    invariant(remoteConfigDigest === localImageId, "remote image config does not bind the local image ID");
    invariant(
      mediaType === "application/vnd.docker.distribution.manifest.v2+json" ||
        mediaType === "application/vnd.oci.image.manifest.v1+json",
      "remote worker is not one exact single-platform image manifest",
    );
    invariant(visibility === "private", "GHCR worker package is not private");
    invariant(absence === "true", "authenticated remote tag absence was not proved before push");
    return {
      target,
      repository: built.repository,
      localTag,
      localImageId,
      platform: built.platform,
      runtimeUser: built.user,
      authenticatedRemoteTagAbsentBeforePush: true,
      pushDigest,
      resolvedTagDigest: resolvedDigest,
      repoDigest: `${built.repository}@${resolvedDigest}`,
      remoteConfigDigest,
      remoteManifestMediaType: mediaType,
      packageVisibility: visibility,
    };
  });
}

export function createWorkerPublicationReceipt({ buildManifest, buildManifestSha256, resultBytes }) {
  invariant(SHA256.test(buildManifestSha256), "build manifest digest is invalid");
  return {
    schemaVersion: PUBLICATION_SCHEMA,
    version: buildManifest.version,
    source: { ...buildManifest.source },
    buildManifestSha256,
    publication: {
      registry: "ghcr.io",
      namespace: "batestinha",
      authenticatedRemoteAbsenceVerified: true,
      serialPush: true,
      privatePackagesVerified: true,
      packageOnlyWriteTokenVerified: true,
      credentialHandling: "stdin-temporary-docker-config-only",
    },
    images: parsePublicationRows(resultBytes, buildManifest),
  };
}

function validatePublicationReceipt(receipt, buildManifest, buildManifestSha256, expected) {
  exactKeys(
    receipt,
    ["schemaVersion", "version", "source", "buildManifestSha256", "publication", "images"],
    "publication receipt",
  );
  exactKeys(receipt.source, ["commit", "tree", "cleanWorktree"], "publication receipt source");
  exactKeys(
    receipt.publication,
    [
      "registry",
      "namespace",
      "authenticatedRemoteAbsenceVerified",
      "serialPush",
      "privatePackagesVerified",
      "packageOnlyWriteTokenVerified",
      "credentialHandling",
    ],
    "publication receipt policy",
  );
  invariant(
    receipt.schemaVersion === PUBLICATION_SCHEMA &&
      receipt.version === buildManifest.version &&
      JSON.stringify(receipt.source) === JSON.stringify(buildManifest.source) &&
      receipt.buildManifestSha256 === buildManifestSha256,
    "publication receipt is not bound to the exact build manifest",
  );
  invariant(
    receipt.publication.registry === "ghcr.io" &&
      receipt.publication.namespace === "batestinha" &&
      receipt.publication.authenticatedRemoteAbsenceVerified === true &&
      receipt.publication.serialPush === true &&
      receipt.publication.privatePackagesVerified === true &&
      receipt.publication.packageOnlyWriteTokenVerified === true &&
      receipt.publication.credentialHandling === "stdin-temporary-docker-config-only",
    "publication receipt does not prove the reviewed GHCR policy",
  );
  invariant(Array.isArray(receipt.images) && receipt.images.length === 2, "publication image set differs");
  receipt.images.forEach((image, index) => {
    exactKeys(
      image,
      [
        "target",
        "repository",
        "localTag",
        "localImageId",
        "platform",
        "runtimeUser",
        "authenticatedRemoteTagAbsentBeforePush",
        "pushDigest",
        "resolvedTagDigest",
        "repoDigest",
        "remoteConfigDigest",
        "remoteManifestMediaType",
        "packageVisibility",
      ],
      `publication image ${index}`,
    );
    const built = buildManifest.images[index];
    invariant(
      image.target === built.target &&
        image.repository === built.repository &&
        image.localTag === built.localTag &&
        image.localImageId === built.imageId &&
        image.platform === built.platform &&
        image.runtimeUser === built.user &&
        image.authenticatedRemoteTagAbsentBeforePush === true &&
        IMAGE_ID.test(image.pushDigest) &&
        image.pushDigest === image.resolvedTagDigest &&
      image.remoteConfigDigest === built.imageId &&
        image.repoDigest === `${built.repository}@${image.resolvedTagDigest}` &&
        (image.remoteManifestMediaType === "application/vnd.docker.distribution.manifest.v2+json" ||
          image.remoteManifestMediaType === "application/vnd.oci.image.manifest.v1+json") &&
        image.packageVisibility === "private",
      "publication image does not bind build, push, resolution, and private package evidence",
    );
  });
  invariant(receipt.images[0].repoDigest === expected.intakeImage, "deployed intake RepoDigest differs");
  invariant(receipt.images[1].repoDigest === expected.attachmentImage, "deployed attachment RepoDigest differs");
}

async function writePrivateNew(path, document) {
  invariant(isAbsolute(path) && resolve(path) === path, "evidence output must be an absolute normalized path");
  const parentPath = dirname(path);
  const parentIdentity = lstatSync(parentPath);
  invariant(!parentIdentity.isSymbolicLink(), "evidence output parent must not be a symlink");
  invariant(
    realpathSync(parentPath) === parentPath &&
      parentIdentity.isDirectory() &&
      parentIdentity.uid === process.getuid() &&
      (parentIdentity.mode & 0o022) === 0,
    "evidence output parent must be canonical, operator-owned, and not group/world writable",
  );
  let handle;
  try {
    handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    await handle.writeFile(`${JSON.stringify(document, null, 2)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle?.close();
  }
  const parent = await open(parentPath, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await parent.sync();
  } finally {
    await parent.close();
  }
}

function readStablePrivate(path, label) {
  invariant(isAbsolute(path) && resolve(path) === path, `${label} path must be absolute and normalized`);
  invariant(realpathSync(path) === path, `${label} path must not traverse aliases or symlinks`);
  const parentIdentity = lstatSync(dirname(path));
  invariant(
    parentIdentity.isDirectory() &&
      parentIdentity.uid === process.getuid() &&
      (parentIdentity.mode & 0o022) === 0,
    `${label} parent must be operator-owned and not group/world writable`,
  );
  let descriptor;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = statDescriptor(descriptor, label);
    const pathBefore = lstatSync(path, { bigint: true });
    invariant(
      pathBefore.dev === before.dev && pathBefore.ino === before.ino,
      `${label} path does not identify the opened file`,
    );
    const bytes = readFileSync(descriptor);
    const after = statDescriptor(descriptor, label);
    const pathAfter = lstatSync(path, { bigint: true });
    invariant(
      before.dev === after.dev &&
        before.ino === after.ino &&
        before.size === after.size &&
        before.mode === after.mode &&
        before.uid === after.uid &&
        before.nlink === after.nlink &&
        before.mtimeNs === after.mtimeNs &&
        before.ctimeNs === after.ctimeNs &&
        pathAfter.dev === after.dev &&
        pathAfter.ino === after.ino,
      `${label} changed while it was read`,
    );
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const document = JSON.parse(text);
    invariant(text === `${JSON.stringify(document, null, 2)}\n`, `${label} is not canonical JSON`);
    return { bytes, sha256: sha256(bytes), document };
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function statDescriptor(descriptor, label) {
  const identity = fstatSync(descriptor, { bigint: true });
  invariant(identity.isFile(), `${label} must be a regular file`);
  invariant((identity.mode & 0o777n) === 0o600n, `${label} must use mode 0600`);
  invariant(identity.uid === BigInt(process.getuid()), `${label} must be owned by the invoking operator`);
  invariant(identity.nlink === 1n, `${label} must have exactly one filesystem link`);
  invariant(
    identity.size > 0n && identity.size <= BigInt(MAX_EVIDENCE_BYTES),
    `${label} size is invalid`,
  );
  return identity;
}

export async function writeWorkerBuildManifest(path, parameters) {
  const repositoryRoot = assertRepository(parameters.repositoryRoot);
  assertEvidenceOutsideRepository(path, repositoryRoot, "worker build manifest");
  assertExactCleanCheckout(parameters.repositoryRoot, parameters.commit, parameters.tree);
  const manifest = createWorkerBuildManifest(parameters);
  inspectLocalBuildImages(manifest);
  assertExactCleanCheckout(parameters.repositoryRoot, parameters.commit, parameters.tree);
  await writePrivateNew(path, manifest);
}

export async function writeWorkerPublicationReceipt(path, parameters) {
  await writePrivateNew(path, createWorkerPublicationReceipt(parameters));
}

export function verifyWorkerReleaseEvidence({ build, publication, expected }) {
  validateBuildManifest(build.document, expected);
  validatePublicationReceipt(
    publication.document,
    build.document,
    build.sha256,
    expected,
  );
  return {
    schemaVersion: VERIFICATION_SCHEMA,
    version: expected.version,
    source: { commit: expected.commit, tree: expected.tree },
    buildManifestSha256: build.sha256,
    publicationReceiptSha256: publication.sha256,
    workerImages: {
      intake: expected.intakeImage,
      attachment: expected.attachmentImage,
    },
    workerImageReleaseVerified: true,
    productionDeploymentAuthorized: false,
  };
}

function expectedBuildFromArguments(arguments_) {
  const [repositoryRoot, commit, tree, version, nodeBuildImage, intakeTag, attachmentTag] = arguments_;
  invariant(arguments_.length === 7, "invalid expected worker build arguments");
  invariant(SHA1.test(commit) && SHA1.test(tree), "expected source identity is invalid");
  invariant(VERSION.test(version), "expected VERSION is invalid");
  invariant(nodeBuildImage === NODE_BUILD_IMAGE, "expected Node image differs");
  return {
    repositoryRoot: assertRepository(repositoryRoot),
    commit,
    tree,
    version,
    nodeBuildImage,
    intakeTag,
    attachmentTag,
  };
}

function expectedReleaseFromArguments(arguments_) {
  invariant(arguments_.length === 9, "invalid expected worker release arguments");
  const expected = expectedBuildFromArguments(arguments_.slice(0, 7));
  const [intakeImage, attachmentImage] = arguments_.slice(7);
  invariant(
    /^ghcr\.io\/batestinha\/topomare-mergin-intake-worker@sha256:[a-f0-9]{64}$/u.test(intakeImage),
    "expected intake RepoDigest is invalid",
  );
  invariant(
    /^ghcr\.io\/batestinha\/topomare-mergin-attachment-worker@sha256:[a-f0-9]{64}$/u.test(attachmentImage),
    "expected attachment RepoDigest is invalid",
  );
  return { ...expected, intakeImage, attachmentImage };
}

async function runCli() {
  const mode = process.argv[2];
  if (mode === "write-publication") {
    const [buildPath, resultPath, outputPath, ...expectedArguments] = process.argv.slice(3);
    invariant(process.argv.length === 13, "invalid publication receipt arguments");
    const expected = expectedBuildFromArguments(expectedArguments);
    assertEvidenceOutsideRepository(buildPath, expected.repositoryRoot, "worker build manifest");
    assertEvidenceOutsideRepository(outputPath, expected.repositoryRoot, "worker publication receipt");
    assertExactCleanCheckout(expected.repositoryRoot, expected.commit, expected.tree);
    const build = readStablePrivate(buildPath, "worker build manifest");
    validateBuildManifest(build.document, expected);
    inspectLocalBuildImages(build.document);
    const resultBytes = readFileSync(resultPath);
    await writeWorkerPublicationReceipt(outputPath, {
      buildManifest: build.document,
      buildManifestSha256: build.sha256,
      resultBytes,
    });
    return;
  }
  if (mode === "plan") {
    const [buildPath, ...expectedArguments] = process.argv.slice(3);
    invariant(process.argv.length === 11, "invalid worker publication plan arguments");
    const expected = expectedBuildFromArguments(expectedArguments);
    assertEvidenceOutsideRepository(buildPath, expected.repositoryRoot, "worker build manifest");
    assertExactCleanCheckout(expected.repositoryRoot, expected.commit, expected.tree);
    const build = readStablePrivate(buildPath, "worker build manifest");
    validateBuildManifest(build.document, expected);
    for (const image of build.document.images) {
      process.stdout.write(
        `${image.target}\t${image.localTag}\t${image.imageId}\t${image.sizeBytes}\t${image.repository}\t${image.user}\t${image.platform}\t` +
          `${image.labels.sourceCommit}\t${image.labels.sourceTree}\t${image.labels.version}\t${image.labels.target}\n`,
      );
    }
    return;
  }
  if (mode === "verify") {
    const [buildPath, publicationPath, ...expectedArguments] = process.argv.slice(3);
    invariant(process.argv.length === 14, "invalid worker release verification arguments");
    const expected = expectedReleaseFromArguments(expectedArguments);
    assertEvidenceOutsideRepository(buildPath, expected.repositoryRoot, "worker build manifest");
    assertEvidenceOutsideRepository(publicationPath, expected.repositoryRoot, "worker publication receipt");
    assertExactCleanCheckout(expected.repositoryRoot, expected.commit, expected.tree);
    const result = verifyWorkerReleaseEvidence({
      build: readStablePrivate(buildPath, "worker build manifest"),
      publication: readStablePrivate(publicationPath, "worker publication receipt"),
      expected,
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  throw new Error("usage: verify-worker-release-evidence.mjs write-publication|verify ...");
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && pathToFileURL(resolve(invokedPath)).href === import.meta.url) {
  runCli().catch((error) => {
    const message = error instanceof Error ? error.message : "unknown worker release evidence failure";
    process.stderr.write(`Mergin worker release evidence rejected: ${message}\n`);
    process.exitCode = 1;
  });
}
