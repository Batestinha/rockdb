#!/usr/bin/env node
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, normalize } from "node:path";
import { pathToFileURL } from "node:url";

export const REQUIRED_IMAGE_ROLES = Object.freeze([
  "api",
  "drawpile-command-agent",
  "drawpile-export-agent",
  "drawpile-native",
  "drawpile-outbox-worker",
  "drawpile-server",
  "media-gateway",
  "rockdev-web",
]);

export const REQUIRED_EVIDENCE_KINDS = Object.freeze([
  "browser-source-policy",
  "browser-artifact-inventory",
  "browser-interactive-auth",
  "native-durability",
  "server-account-policy",
  "websocket-origin-and-real-ip",
  "provision-route-crash-replay",
  "export-replay-known-answer",
  "drawpile-export-write-receipt",
  "catalog-copy-rehearsal",
  "orphan-object-reconciliation",
  "coordinated-backup-restore",
  "live-negative-matrix",
]);

const REQUIRED_SNAPSHOT_SERVICES = Object.freeze([
  "central-postgres",
  "drawpile-state",
  "keycloak",
  "media-gateway-storage",
]);
const RELEASE_NAME = "topomare-drawpile-full";
const RELEASE_VERSION = "1.0.0-precutover.1";
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const GIT_OBJECT_PATTERN = /^[a-f0-9]{40}$/u;
const IMAGE_REFERENCE_PATTERN =
  /^ghcr\.io\/batestinha\/[a-z0-9][a-z0-9._-]*@sha256:[a-f0-9]{64}$/u;
const IMAGE_ID_PATTERN = /^sha256:[a-f0-9]{64}$/u;
const NUMERIC_USER_PATTERN = /^[1-9][0-9]*:[1-9][0-9]*$/u;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u;

function exactKeys(value, keys) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join("\0") === [...keys].sort().join("\0")
  );
}

function isIsoDate(value) {
  return (
    typeof value === "string" &&
    ISO_DATE_PATTERN.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function isNonPlaceholder(value, maximum = 255) {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= maximum &&
    !/MISSING|CHANGE_ME|NOT_RUN|example\.invalid/iu.test(value)
  );
}

function sameArray(actual, expected) {
  return (
    Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every((value, index) => value === expected[index])
  );
}

function checkSource(source, expected, label, blockers) {
  if (!exactKeys(source, ["commit", "tree"])) {
    blockers.push(`${label} source shape is not exact`);
    return;
  }
  if (!GIT_OBJECT_PATTERN.test(source.commit) || /^0{40}$/u.test(source.commit)) {
    blockers.push(`${label} source commit is invalid`);
  }
  if (!GIT_OBJECT_PATTERN.test(source.tree) || /^0{40}$/u.test(source.tree)) {
    blockers.push(`${label} source tree is invalid`);
  }
  if (expected && (source.commit !== expected.commit || source.tree !== expected.tree)) {
    blockers.push(`${label} source differs from the validated clean tree`);
  }
}

export function validateReleaseManifest(manifest, expectedSources = undefined) {
  const blockers = [];
  if (!exactKeys(manifest, [
    "schemaVersion",
    "release",
    "version",
    "releaseDecision",
    "sources",
    "images",
    "browser",
    "gateway",
    "dataPreflight",
    "snapshots",
    "evidence",
    "approval",
  ])) {
    return ["release manifest top-level shape is not exact"];
  }
  if (
    manifest.schemaVersion !== 1 ||
    manifest.release !== RELEASE_NAME ||
    manifest.version !== RELEASE_VERSION
  ) {
    blockers.push("release identity differs from the reviewed contract");
  }
  if (manifest.releaseDecision !== "ACCEPTED") {
    blockers.push("release decision is not ACCEPTED");
  }

  if (!exactKeys(manifest.sources, ["central", "drawpileFork"])) {
    blockers.push("source set shape is not exact");
  } else {
    checkSource(manifest.sources.central, expectedSources?.central, "central", blockers);
    const fork = manifest.sources.drawpileFork;
    if (!exactKeys(fork, ["commit", "tree", "upstreamTag", "upstreamCommit"])) {
      blockers.push("Drawpile fork source shape is not exact");
    } else {
      checkSource(
        { commit: fork.commit, tree: fork.tree },
        expectedSources?.drawpileFork,
        "Drawpile fork",
        blockers,
      );
      if (
        fork.upstreamTag !== "2.3.0" ||
        fork.upstreamCommit !== "ff243e30e25f5ee08b6d5e750a00b33e114ef8b9"
      ) {
        blockers.push("Drawpile fork is not bound to exact upstream 2.3.0");
      }
    }
  }

  if (!Array.isArray(manifest.images)) {
    blockers.push("image set is not an array");
  } else {
    const roles = manifest.images.map((image) => image?.role);
    if (!sameArray(roles, REQUIRED_IMAGE_ROLES)) {
      blockers.push("image roles are missing, extra, or not in canonical order");
    }
    const references = new Set();
    const imageIds = new Set();
    for (const image of manifest.images) {
      if (!exactKeys(image, ["role", "reference", "imageId", "sizeBytes", "user"])) {
        blockers.push("an image record shape is not exact");
        continue;
      }
      if (!IMAGE_REFERENCE_PATTERN.test(image.reference)) {
        blockers.push(`${image.role} is not an immutable Batestinha GHCR reference`);
      }
      if (!IMAGE_ID_PATTERN.test(image.imageId)) {
        blockers.push(`${image.role} local image ID is invalid`);
      }
      if (!Number.isSafeInteger(image.sizeBytes) || image.sizeBytes < 1) {
        blockers.push(`${image.role} image size is invalid`);
      }
      if (!NUMERIC_USER_PATTERN.test(image.user)) {
        blockers.push(`${image.role} runtime user is not an explicit nonroot uid:gid`);
      }
      if (references.has(image.reference) || imageIds.has(image.imageId)) {
        blockers.push(`${image.role} reuses another role's image identity`);
      }
      references.add(image.reference);
      imageIds.add(image.imageId);
    }
  }

  const browser = manifest.browser;
  if (!exactKeys(browser, [
    "origin",
    "clientUrl",
    "websocketUrl",
    "authPageUrl",
    "manifestUrl",
    "manifestSha256",
    "artifactCount",
    "artifactsComplete",
    "connectSrc",
  ])) {
    blockers.push("browser contract shape is not exact");
  } else if (
    browser.origin !== "https://rockdevdraw.topomare.de" ||
    browser.clientUrl !== "https://rockdevdraw.topomare.de/drawpile/" ||
    browser.websocketUrl !== "wss://rockdevdraw.topomare.de/drawpile-web/ws" ||
    browser.authPageUrl !== "https://rockdevdraw.topomare.de/drawpile-auth/" ||
    browser.manifestUrl !==
      "https://rockdevdraw.topomare.de/drawpile/deployment-manifest.json" ||
    !SHA256_PATTERN.test(browser.manifestSha256) ||
    !Number.isSafeInteger(browser.artifactCount) ||
    browser.artifactCount < 7 ||
    browser.artifactsComplete !== true ||
    !sameArray(browser.connectSrc, ["'self'"])
  ) {
    blockers.push("browser artifact/origin policy is incomplete");
  }

  if (!exactKeys(manifest.gateway, [
    "mediaGatewayImageRole",
    "authority",
    "writePath",
    "requestBinding",
    "receiptBinding",
    "canonicalPngObjectKeyConstraint",
  ]) ||
    manifest.gateway.mediaGatewayImageRole !== "media-gateway" ||
    manifest.gateway.authority !== "DRAWPILE_EXPORT_WRITE" ||
    manifest.gateway.writePath !== "/v1/source-images/drawpile-export/:requestId" ||
    manifest.gateway.requestBinding !== "SourceImageWriteRequestV1" ||
    manifest.gateway.receiptBinding !== "SourceImageReceiptV1" ||
    manifest.gateway.canonicalPngObjectKeyConstraint !==
      "rockdev_drawing_export_png_canonical_object_key"
  ) {
    blockers.push("DRAWPILE_EXPORT_WRITE gateway contract differs from the release");
  }

  const preflight = manifest.dataPreflight;
  if (!exactKeys(preflight, [
    "legacySessionFileCount",
    "centralDrawingDocumentCount",
    "centralExportJobCount",
    "centralExportBundleCount",
    "centralExportArtifactCount",
    "checkedAt",
  ]) ||
    preflight.legacySessionFileCount !== 0 ||
    preflight.centralDrawingDocumentCount !== 0 ||
    preflight.centralExportJobCount !== 0 ||
    preflight.centralExportBundleCount !== 0 ||
    preflight.centralExportArtifactCount !== 0 ||
    !isIsoDate(preflight.checkedAt)
  ) {
    blockers.push("fresh empty Drawpile data preflight is not accepted");
  }

  if (!exactKeys(manifest.snapshots, ["epochId", "services", "restoreReceiptSha256"]) ||
    !isNonPlaceholder(manifest.snapshots.epochId) ||
    !sameArray(manifest.snapshots.services, REQUIRED_SNAPSHOT_SERVICES) ||
    !SHA256_PATTERN.test(manifest.snapshots.restoreReceiptSha256)
  ) {
    blockers.push("coordinated snapshot/restore identity is incomplete");
  }

  if (!Array.isArray(manifest.evidence)) {
    blockers.push("evidence set is not an array");
  } else {
    const kinds = manifest.evidence.map((entry) => entry?.kind);
    if (!sameArray(kinds, REQUIRED_EVIDENCE_KINDS)) {
      blockers.push("evidence kinds are missing, extra, or not in canonical order");
    }
    const paths = new Set();
    const receiptDigests = new Set();
    for (const entry of manifest.evidence) {
      if (!exactKeys(entry, [
        "kind",
        "status",
        "performedAt",
        "reviewedBy",
        "receiptPath",
        "receiptSha256",
      ])) {
        blockers.push("an evidence entry shape is not exact");
        continue;
      }
      if (
        entry.status !== "ACCEPTED" ||
        !isIsoDate(entry.performedAt) ||
        !isNonPlaceholder(entry.reviewedBy) ||
        !isAbsolute(entry.receiptPath) ||
        normalize(entry.receiptPath) !== entry.receiptPath ||
        entry.receiptPath === "/" ||
        !SHA256_PATTERN.test(entry.receiptSha256)
      ) {
        blockers.push(`${entry.kind} evidence is incomplete`);
      }
      if (paths.has(entry.receiptPath)) {
        blockers.push(`${entry.kind} reuses another evidence receipt path`);
      }
      if (receiptDigests.has(entry.receiptSha256)) {
        blockers.push(`${entry.kind} reuses another evidence receipt digest`);
      }
      paths.add(entry.receiptPath);
      receiptDigests.add(entry.receiptSha256);
    }
  }

  if (!exactKeys(manifest.approval, ["status", "reviewedBy", "acceptedAt"]) ||
    manifest.approval.status !== "ACCEPTED" ||
    !isNonPlaceholder(manifest.approval.reviewedBy) ||
    !isIsoDate(manifest.approval.acceptedAt)
  ) {
    blockers.push("final Drawpile release approval is absent");
  }
  return blockers;
}

async function readStablePrivateFile(path, maximumBytes, label) {
  let file;
  try {
    if (!isAbsolute(path) || normalize(path) !== path || path === "/") {
      throw new Error("path");
    }
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = await file.stat({ bigint: true });
    if (
      !before.isFile() ||
      before.size < 1n ||
      before.size > BigInt(maximumBytes) ||
      Number(before.mode & 0o7777n) !== 0o600 ||
      before.uid !== BigInt(process.getuid())
    ) {
      throw new Error("metadata");
    }
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const result = await file.read(bytes, offset, bytes.length - offset, offset);
      if (result.bytesRead === 0) break;
      offset += result.bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (
      offset !== Number(before.size) ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.mode !== after.mode ||
      before.uid !== after.uid ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    ) {
      throw new Error("changed");
    }
    return bytes.subarray(0, offset);
  } catch {
    throw new Error(`${label} could not be read as a stable owner-private file`);
  } finally {
    await file?.close().catch(() => undefined);
  }
}

export async function validateEvidenceFiles(manifest) {
  const blockers = [];
  if (!Array.isArray(manifest?.evidence)) return ["evidence set is not an array"];
  for (const entry of manifest.evidence) {
    if (!entry || typeof entry.receiptPath !== "string") continue;
    try {
      const bytes = await readStablePrivateFile(
        entry.receiptPath,
        8 * 1024 * 1024,
        `${entry.kind ?? "unknown"} receipt`,
      );
      const digest = createHash("sha256").update(bytes).digest("hex");
      if (digest !== entry.receiptSha256) {
        blockers.push(`${entry.kind} receipt digest differs from the manifest`);
        continue;
      }
      let receipt;
      try {
        receipt = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      } catch {
        blockers.push(`${entry.kind} receipt is not strict UTF-8 JSON`);
        continue;
      }
      if (
        !exactKeys(receipt, [
          "schemaVersion",
          "release",
          "version",
          "kind",
          "status",
          "performedAt",
          "reviewedBy",
          "centralCommit",
          "drawpileCommit",
          "evidenceSha256",
        ]) ||
        receipt.schemaVersion !== 1 ||
        receipt.release !== RELEASE_NAME ||
        receipt.version !== RELEASE_VERSION ||
        receipt.kind !== entry.kind ||
        receipt.status !== entry.status ||
        receipt.performedAt !== entry.performedAt ||
        receipt.reviewedBy !== entry.reviewedBy ||
        receipt.centralCommit !== manifest.sources?.central?.commit ||
        receipt.drawpileCommit !== manifest.sources?.drawpileFork?.commit ||
        !SHA256_PATTERN.test(receipt.evidenceSha256) ||
        /^0{64}$/u.test(receipt.evidenceSha256)
      ) {
        blockers.push(`${entry.kind} receipt is not bound to its evidence and release`);
      }
    } catch (error) {
      blockers.push(error instanceof Error ? error.message : "evidence receipt is unreadable");
    }
  }
  return blockers;
}

async function main() {
  const [manifestPath, centralCommit, centralTree, drawpileCommit, drawpileTree] =
    process.argv.slice(2);
  if (
    process.argv.length !== 7 ||
    !GIT_OBJECT_PATTERN.test(centralCommit ?? "") ||
    !GIT_OBJECT_PATTERN.test(centralTree ?? "") ||
    !GIT_OBJECT_PATTERN.test(drawpileCommit ?? "") ||
    !GIT_OBJECT_PATTERN.test(drawpileTree ?? "")
  ) {
    throw new Error(
      "usage: validate-release-evidence.mjs MANIFEST CENTRAL_COMMIT CENTRAL_TREE DRAWPILE_COMMIT DRAWPILE_TREE",
    );
  }
  const bytes = await readStablePrivateFile(manifestPath, 1024 * 1024, "release manifest");
  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("release manifest is not strict UTF-8 JSON");
  }
  const blockers = [
    ...validateReleaseManifest(manifest, {
      central: { commit: centralCommit, tree: centralTree },
      drawpileFork: { commit: drawpileCommit, tree: drawpileTree },
    }),
    ...await validateEvidenceFiles(manifest),
  ];
  if (blockers.length > 0) {
    for (const blocker of blockers) process.stderr.write(`BLOCKED: ${blocker}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write("Drawpile full-release evidence accepted.\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
