#!/usr/bin/env node

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateProjectArtifact } from "../validate-project.mjs";

const runtimeDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function isolatedArtifact() {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "topomare-qgis-project-policy-"));
  cpSync(join(runtimeDirectory, "project"), join(temporaryDirectory, "project"), { recursive: true });
  return temporaryDirectory;
}

function mutateAndReject(label, relativePath, mutate, expectedMessage) {
  const temporaryDirectory = isolatedArtifact();
  try {
    const target = join(temporaryDirectory, relativePath);
    const before = readFileSync(target, "utf8");
    const after = mutate(before);
    assert.notEqual(after, before, `${label} test mutation must change its fixture`);
    writeFileSync(target, after, { mode: 0o600 });
    assert.throws(
      () => validateProjectArtifact(temporaryDirectory),
      (error) => error instanceof Error && error.message.includes(expectedMessage),
      label,
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

assert.deepEqual(validateProjectArtifact(runtimeDirectory), {
  layers: 4,
  relations: 4,
  fields: 29,
  manualClientAcceptance: "NOT_RUN",
});

mutateAndReject(
  "update-time defaults",
  "project/rockdev-field-v1.qgs",
  (value) => value.replace('applyOnUpdate="0"', 'applyOnUpdate="1"'),
  "defaults must never apply on update",
);
mutateAndReject(
  "absolute attachment paths",
  "project/rockdev-field-v1.qgs",
  (value) => value.replace(
    '<Option name="RelativeStorage" value="1" type="int"/>',
    '<Option name="RelativeStorage" value="0" type="int"/>',
  ),
  "photo attachment configuration missing",
);
mutateAndReject(
  "external datasource",
  "project/rockdev-field-v1.qgs",
  (value) => value.replace(
    "./rockdev.gpkg|layername=areas",
    "https://legacy.example.invalid/areas",
  ),
  "forbidden boundary text: https://",
);
mutateAndReject(
  "project macro",
  "project/rockdev-field-v1.qgs",
  (value) => value.replace("</properties>", "<Macros/><\/properties>"),
  "forbidden boundary text: <Macros",
);
mutateAndReject(
  "second ledger table",
  "project/rockdev-field-v1.sql",
  (value) => value.replace("COMMIT;", "CREATE TABLE legacy_shadow (id TEXT);\n\nCOMMIT;"),
  "second/legacy ledger",
);
mutateAndReject(
  "fabricated manual pass",
  "project/manual-client-acceptance.template.json",
  (value) => value.replace('"status": "NOT_RUN"', '"status": "PASSED"'),
  "repository template must remain NOT_RUN",
);
mutateAndReject(
  "unexercised support claim",
  "project/client-support-matrix.json",
  (value) => value.replace('"releaseState": "NOT_ACCEPTED"', '"releaseState": "ACCEPTED"'),
  "unrun client matrix must not claim acceptance",
);

console.log("Rockdev field project policy tests passed.");
