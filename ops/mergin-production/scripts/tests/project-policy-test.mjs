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
  "blank stable UUID default",
  "project/rockdev-field-v1.qgs",
  (value) => value.replace(
    'expression="uuid(&apos;WithoutBraces&apos;)"',
    'expression=""',
  ),
  "areas default expressions or create-only flags drifted",
);
mutateAndReject(
  "disabled UUID constraint flags",
  "project/rockdev-field-v1.qgs",
  (value) => value.replace(
    '<constraint field="id" constraints="7" notnull_strength="1" unique_strength="1" exp_strength="1"/>',
    '<constraint field="id" constraints="0" notnull_strength="0" unique_strength="0" exp_strength="0"/>',
  ),
  "areas constraint flags or strengths drifted",
);
mutateAndReject(
  "removed attachment escape constraint",
  "project/rockdev-field-v1.qgs",
  (value) => value.replace(
    ' AND NOT regexp_match(&quot;relative_path&quot;, &apos;%[0-9A-Fa-f]{2}&apos;)',
    "",
  ),
  "photo_submissions constraint expressions drifted",
);
mutateAndReject(
  "stale transition reason constraint",
  "project/rockdev-field-v1.qgs",
  (value) => value.replace(
    " AND coalesce(current_value(&apos;transition_reason&apos;), &apos;&apos;) &lt;&gt; coalesce(attribute(@feature, &apos;transition_reason&apos;), &apos;&apos;)",
    "",
  ),
  "development_sites constraint expressions drifted",
);
mutateAndReject(
  "external form init code source",
  "project/rockdev-field-v1.qgs",
  (value) => value.replace(
    "<editforminitcodesource>0</editforminitcodesource>",
    "<editforminitcodesource>2</editforminitcodesource>",
  ),
  "<editforminitcodesource> policy drifted",
);
mutateAndReject(
  "external form init path",
  "project/rockdev-field-v1.qgs",
  (value) => value.replace(
    "<editforminitfilepath></editforminitfilepath>",
    "<editforminitfilepath>forms/init.py</editforminitfilepath>",
  ),
  "<editforminitfilepath> policy drifted",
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
  "GeoPackage version downgrade",
  "project/rockdev-field-v1.sql",
  (value) => value.replace("PRAGMA user_version = 10300;", "PRAGMA user_version = 1;"),
  "GeoPackage user_version must encode GeoPackage 1.3 as 10300",
);
mutateAndReject(
  "GeoPackage last_change affinity drift",
  "project/rockdev-field-v1.sql",
  (value) => value.replace("last_change DATETIME NOT NULL", "last_change TEXT NOT NULL"),
  "gpkg_contents SQL columns drifted",
);
mutateAndReject(
  "field schema marker shape drift",
  "project/rockdev-field-v1.sql",
  (value) => value.replace("schema_version TEXT NOT NULL CHECK", "schema_version VARCHAR NOT NULL CHECK"),
  "topomare_field_schema SQL columns drifted",
);
mutateAndReject(
  "field schema marker check removal",
  "project/rockdev-field-v1.sql",
  (value) => value.replace(
    "schema_version TEXT NOT NULL CHECK (schema_version = 'rockdev-field-v1')",
    "schema_version TEXT NOT NULL",
  ),
  "topomare_field_schema CHECK semantics drifted",
);
mutateAndReject(
  "stable ID uniqueness removal",
  "project/rockdev-field-v1.sql",
  (value) => value.replace("id TEXT NOT NULL UNIQUE", "id TEXT NOT NULL"),
  "areas.id UNIQUE semantics drifted",
);
mutateAndReject(
  "attachment URI check removal",
  "project/rockdev-field-v1.sql",
  (value) => value.replace("    AND instr(relative_path, ':') = 0\n", ""),
  "photo_submissions relative-path CHECK accepts",
);
mutateAndReject(
  "required client SHA hint",
  "project/rockdev-field-v1.sql",
  (value) => value.replace("  sha256 TEXT CHECK (", "  sha256 TEXT NOT NULL CHECK ("),
  "photo_submissions SQL columns drifted",
);
mutateAndReject(
  "scouted-potential check weakening",
  "project/rockdev-field-v1.sql",
  (value) => value.replace(" AND potential IS NOT NULL", ""),
  "development_sites potential/state CHECK drifted",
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
