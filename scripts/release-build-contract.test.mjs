import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  baseImageKeys,
  parseReleaseEnvironment,
  releaseTargets,
  validateBuildEnvironment,
  validateDigestImage,
  validateInventoryShape,
} from "./release-build-contract.mjs";

test("release build covers every self-contained RockDB runtime image", () => {
  assert.deepEqual(releaseTargets.map((target) => target.role),
    ["database", "api", "media", "web", "operator"]);
  assert.equal(new Set(releaseTargets.map((target) => target.runtimeKey)).size,
    releaseTargets.length);
  assert.ok(baseImageKeys.includes("ROCKDB_POSTGIS_IMAGE"));
});

test("build inputs accept exact example digests only in example mode", async () => {
  assert.deepEqual([...parseReleaseEnvironment("A=one\r\nB=two\r\n")],
    [["A", "one"], ["B", "two"]]);
  const environment = parseReleaseEnvironment(await readFile(
    new URL("../ops/production/release-build.env.example", import.meta.url), "utf8"));
  assert.doesNotThrow(() => validateBuildEnvironment(environment, { allowExample: true }));
  assert.throws(() => validateBuildEnvironment(environment), /image_documentation_only/u);
  assert.throws(() => validateDigestImage("node:22", "NODE"), /image_not_digest_pinned/u);
});

test("inventory rejects missing database artifacts and changed digests", () => {
  const artifacts = releaseTargets.map((target, index) => ({
    role: target.role,
    runtimeKey: target.runtimeKey,
    reference: `${target.repository}@sha256:${String(index + 1).repeat(64).slice(0, 64)}`,
    digest: `sha256:${String(index + 1).repeat(64).slice(0, 64)}`,
    archive: `${target.role}.oci.tar`,
    archiveBytes: 1,
    archiveSha256: "a".repeat(64),
    metadata: `${target.role}.metadata.json`,
    metadataBytes: 2,
    metadataSha256: "b".repeat(64),
  }));
  const inventory = {
    schemaVersion: "rockdb.oci-release-inventory.v1",
    source: { commit: "c".repeat(40), tree: "d".repeat(40) },
    artifacts,
  };
  assert.doesNotThrow(() => validateInventoryShape(inventory));
  assert.throws(() => validateInventoryShape({ ...inventory, artifacts: artifacts.slice(1) }),
    /inventory_artifacts_invalid/u);
  const changed = structuredClone(inventory);
  changed.artifacts[0].digest = `sha256:${"e".repeat(64)}`;
  assert.throws(() => validateInventoryShape(changed), /inventory_artifact_invalid:database/u);
});
