import { createHash } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import {
  REQUIRED_EVIDENCE_KINDS,
  REQUIRED_IMAGE_ROLES,
  validateEvidenceFiles,
  validateReleaseManifest,
} from "../validate-release-evidence.mjs";

const CENTRAL = {
  commit: "1".repeat(40),
  tree: "2".repeat(40),
};
const DRAWPILE = {
  commit: "3".repeat(40),
  tree: "4".repeat(40),
};

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function identity(label) {
  return sha256(Buffer.from(label));
}

async function validFixture(root) {
  const evidence = [];
  for (let index = 0; index < REQUIRED_EVIDENCE_KINDS.length; index += 1) {
    const kind = REQUIRED_EVIDENCE_KINDS[index];
    const receiptPath = join(root, `${String(index).padStart(2, "0")}-${kind}.json`);
    const bytes = Buffer.from(JSON.stringify({
      schemaVersion: 1,
      release: "topomare-drawpile-full",
      version: "1.0.0-precutover.1",
      kind,
      status: "ACCEPTED",
      performedAt: "2026-08-20T02:00:00.000Z",
      reviewedBy: "topomare-release-reviewer",
      centralCommit: CENTRAL.commit,
      drawpileCommit: DRAWPILE.commit,
      evidenceSha256: identity(`evidence:${kind}`),
    }));
    await writeFile(receiptPath, bytes, { mode: 0o600, flag: "wx" });
    evidence.push({
      kind,
      status: "ACCEPTED",
      performedAt: "2026-08-20T02:00:00.000Z",
      reviewedBy: "topomare-release-reviewer",
      receiptPath,
      receiptSha256: sha256(bytes),
    });
  }
  return {
    schemaVersion: 1,
    release: "topomare-drawpile-full",
    version: "1.0.0-precutover.1",
    releaseDecision: "ACCEPTED",
    sources: {
      central: CENTRAL,
      drawpileFork: {
        ...DRAWPILE,
        upstreamTag: "2.3.0",
        upstreamCommit: "ff243e30e25f5ee08b6d5e750a00b33e114ef8b9",
      },
    },
    images: REQUIRED_IMAGE_ROLES.map((role, index) => ({
      role,
      reference: `ghcr.io/batestinha/${role}@sha256:${identity(`reference:${role}`)}`,
      imageId: `sha256:${identity(`image:${role}`)}`,
      sizeBytes: 1024 + index,
      user: `${10001 + index}:${10001 + index}`,
    })),
    browser: {
      origin: "https://rockdevdraw.topomare.de",
      clientUrl: "https://rockdevdraw.topomare.de/drawpile/",
      websocketUrl: "wss://rockdevdraw.topomare.de/drawpile-web/ws",
      authPageUrl: "https://rockdevdraw.topomare.de/drawpile-auth/",
      manifestUrl: "https://rockdevdraw.topomare.de/drawpile/deployment-manifest.json",
      manifestSha256: "a".repeat(64),
      artifactCount: 8,
      artifactsComplete: true,
      connectSrc: ["'self'"],
    },
    gateway: {
      mediaGatewayImageRole: "media-gateway",
      authority: "DRAWPILE_EXPORT_WRITE",
      writePath: "/v1/source-images/drawpile-export/:requestId",
      requestBinding: "SourceImageWriteRequestV1",
      receiptBinding: "SourceImageReceiptV1",
      canonicalPngObjectKeyConstraint:
        "rockdev_drawing_export_png_canonical_object_key",
    },
    dataPreflight: {
      legacySessionFileCount: 0,
      centralDrawingDocumentCount: 0,
      centralExportJobCount: 0,
      centralExportBundleCount: 0,
      centralExportArtifactCount: 0,
      checkedAt: "2026-08-20T02:00:00.000Z",
    },
    snapshots: {
      epochId: "topomare-20260820T020000Z",
      services: [
        "central-postgres",
        "drawpile-state",
        "keycloak",
        "media-gateway-storage",
      ],
      restoreReceiptSha256: "b".repeat(64),
    },
    evidence,
    approval: {
      status: "ACCEPTED",
      reviewedBy: "topomare-release-reviewer",
      acceptedAt: "2026-08-20T03:00:00.000Z",
    },
  };
}

test("accepts only the complete exact release contract and private receipts", async () => {
  const root = await mkdtemp(join(tmpdir(), "topomare-drawpile-evidence."));
  try {
    const manifest = await validFixture(root);
    assert.deepEqual(
      validateReleaseManifest(manifest, {
        central: CENTRAL,
        drawpileFork: DRAWPILE,
      }),
      [],
    );
    assert.deepEqual(await validateEvidenceFiles(manifest), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects incomplete, non-GHCR, cross-origin, and unapproved releases", async () => {
  const root = await mkdtemp(join(tmpdir(), "topomare-drawpile-evidence."));
  try {
    const base = await validFixture(root);
    const mutations = [
      (manifest) => { manifest.releaseDecision = "NOT_ACCEPTED"; },
      (manifest) => { manifest.images[0].reference = `docker.io/topomare/api@sha256:${"1".repeat(64)}`; },
      (manifest) => { manifest.images[0].user = "0:0"; },
      (manifest) => { manifest.browser.websocketUrl = "wss://hostile.invalid/drawpile-web/ws"; },
      (manifest) => { manifest.browser.connectSrc = ["'self'", "wss://hostile.invalid"]; },
      (manifest) => { manifest.dataPreflight.centralDrawingDocumentCount = 1; },
      (manifest) => { manifest.evidence.pop(); },
      (manifest) => { manifest.evidence[0].status = "NOT_RUN"; },
      (manifest) => { manifest.approval.status = "NOT_ACCEPTED"; },
      (manifest) => { manifest.sources.central.commit = "5".repeat(40); },
    ];
    for (const mutate of mutations) {
      const manifest = structuredClone(base);
      mutate(manifest);
      assert.notDeepEqual(
        validateReleaseManifest(manifest, {
          central: CENTRAL,
          drawpileFork: DRAWPILE,
        }),
        [],
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("tracked example is visibly fail-closed", async () => {
  const bytes = await readFile(
    new URL("../../release-manifest.example.json", import.meta.url),
  );
  const manifest = JSON.parse(bytes);
  const blockers = validateReleaseManifest(manifest).join("\n");
  assert.match(blockers, /release decision is not ACCEPTED/u);
  assert.match(blockers, /image/u);
  assert.match(blockers, /evidence/u);
  assert.match(blockers, /final Drawpile release approval is absent/u);
});

test("rejects changed and non-private evidence receipts", async () => {
  const root = await mkdtemp(join(tmpdir(), "topomare-drawpile-evidence."));
  try {
    const manifest = await validFixture(root);
    await writeFile(manifest.evidence[0].receiptPath, "changed", { flag: "w" });
    assert.match((await validateEvidenceFiles(manifest)).join("\n"), /digest differs/u);

    const second = await validFixture(await mkdtemp(join(root, "nested.")));
    await chmod(second.evidence[0].receiptPath, 0o644);
    assert.match(
      (await validateEvidenceFiles(second)).join("\n"),
      /stable owner-private file/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects a relabeled receipt even when its changed digest is declared", async () => {
  const root = await mkdtemp(join(tmpdir(), "topomare-drawpile-evidence."));
  try {
    const manifest = await validFixture(root);
    const path = manifest.evidence[0].receiptPath;
    const receipt = {
      schemaVersion: 1,
      release: "topomare-drawpile-full",
      version: "1.0.0-precutover.1",
      kind: "browser-artifact-inventory",
      status: "ACCEPTED",
      performedAt: manifest.evidence[0].performedAt,
      reviewedBy: manifest.evidence[0].reviewedBy,
      centralCommit: CENTRAL.commit,
      drawpileCommit: DRAWPILE.commit,
      evidenceSha256: identity("relabeled-evidence"),
    };
    const bytes = Buffer.from(JSON.stringify(receipt));
    await writeFile(path, bytes, { flag: "w" });
    manifest.evidence[0].receiptSha256 = sha256(bytes);
    assert.match(
      (await validateEvidenceFiles(manifest)).join("\n"),
      /not bound to its evidence and release/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
