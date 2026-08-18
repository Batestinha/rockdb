#!/usr/bin/env node

import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const defaultRuntimeDirectory = resolve(scriptDirectory, "..");

const EXPECTED_LAYERS = {
  areas: {
    id: "areas_rockdev_field_v1",
    geometry: "NoGeometry",
    fields: ["fid", "id", "parent_area_id", "name", "observed_at"],
  },
  development_sites: {
    id: "development_sites_rockdev_field_v1",
    geometry: "Point",
    fields: [
      "fid",
      "id",
      "area_id",
      "name",
      "site_state",
      "potential",
      "transition_reason",
      "observed_at",
    ],
  },
  boulders: {
    id: "boulders_rockdev_field_v1",
    geometry: "NoGeometry",
    fields: ["fid", "id", "site_id", "name", "notes", "observed_at"],
  },
  photo_submissions: {
    id: "photo_submissions_rockdev_field_v1",
    geometry: "NoGeometry",
    fields: [
      "fid",
      "id",
      "boulder_id",
      "relative_path",
      "sha256",
      "byte_size",
      "mime_type",
      "width",
      "height",
      "captured_at",
    ],
  },
};

const EXPECTED_COLUMNS = {
  areas: [
    ["fid", "INTEGER", 0, 1],
    ["id", "TEXT", 1, 0],
    ["parent_area_id", "TEXT", 0, 0],
    ["name", "TEXT", 1, 0],
    ["observed_at", "TEXT", 1, 0],
  ],
  development_sites: [
    ["fid", "INTEGER", 0, 1],
    ["id", "TEXT", 1, 0],
    ["area_id", "TEXT", 0, 0],
    ["name", "TEXT", 1, 0],
    ["site_state", "TEXT", 1, 0],
    ["potential", "INTEGER", 0, 0],
    ["transition_reason", "TEXT", 0, 0],
    ["observed_at", "TEXT", 1, 0],
    ["geom", "POINT", 1, 0],
  ],
  boulders: [
    ["fid", "INTEGER", 0, 1],
    ["id", "TEXT", 1, 0],
    ["site_id", "TEXT", 1, 0],
    ["name", "TEXT", 1, 0],
    ["notes", "TEXT", 0, 0],
    ["observed_at", "TEXT", 1, 0],
  ],
  photo_submissions: [
    ["fid", "INTEGER", 0, 1],
    ["id", "TEXT", 1, 0],
    ["boulder_id", "TEXT", 1, 0],
    ["relative_path", "TEXT", 1, 0],
    ["sha256", "TEXT", 1, 0],
    ["byte_size", "INTEGER", 1, 0],
    ["mime_type", "TEXT", 1, 0],
    ["width", "INTEGER", 1, 0],
    ["height", "INTEGER", 1, 0],
    ["captured_at", "TEXT", 1, 0],
  ],
};

const EXPECTED_RELATIONS = {
  areas_parent: {
    referencingLayer: "areas_rockdev_field_v1",
    referencedLayer: "areas_rockdev_field_v1",
    referencingField: "parent_area_id",
    referencedField: "id",
  },
  sites_area: {
    referencingLayer: "development_sites_rockdev_field_v1",
    referencedLayer: "areas_rockdev_field_v1",
    referencingField: "area_id",
    referencedField: "id",
  },
  boulders_site: {
    referencingLayer: "boulders_rockdev_field_v1",
    referencedLayer: "development_sites_rockdev_field_v1",
    referencingField: "site_id",
    referencedField: "id",
  },
  photos_boulder: {
    referencingLayer: "photo_submissions_rockdev_field_v1",
    referencedLayer: "boulders_rockdev_field_v1",
    referencingField: "boulder_id",
    referencedField: "id",
  },
};

const EXPECTED_SCENARIOS = [
  "desktop-form-and-relation-round-trip",
  "mobile-offline-form-and-attachment-round-trip",
  "two-actor-offline-concurrency",
  "stale-client-retry-and-rebase",
  "attachment-manifest-and-byte-verification",
  "disabled-account-denial",
  "configuration-only-domain-no-op",
];

function invariant(condition, message) {
  if (!condition) throw new Error(`project artifact rejected: ${message}`);
}

function sameArray(actual, expected, message) {
  invariant(JSON.stringify(actual) === JSON.stringify(expected), message);
}

function attributes(fragment) {
  const result = {};
  for (const match of fragment.matchAll(/([A-Za-z_:][A-Za-z0-9_.:-]*)="([^"]*)"/gu)) {
    result[match[1]] = match[2];
  }
  return result;
}

function oneSection(xml, tag, context) {
  const matches = [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "gu"))];
  invariant(matches.length === 1, `${context} must contain exactly one <${tag}> section`);
  return matches[0][1];
}

function oneFieldBlock(fieldConfiguration, fieldName, layerName) {
  const pattern = new RegExp(
    `<field\\s+name="${fieldName}"[^>]*>([\\s\\S]*?)</field>`,
    "gu",
  );
  const matches = [...fieldConfiguration.matchAll(pattern)];
  invariant(matches.length === 1, `${layerName}.${fieldName} form widget must exist exactly once`);
  return matches[0][1];
}

function validateXmlNesting(xml) {
  invariant(
    !/&(?!amp;|lt;|gt;|quot;|apos;|#[0-9]+;|#x[0-9A-Fa-f]+;)/u.test(xml),
    "QGIS project contains an unescaped XML entity",
  );
  const withoutOpaqueSections = xml
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/gu, "")
    .replace(/<!--([\s\S]*?)-->/gu, "")
    .replace(/<!DOCTYPE[^>]*>/gu, "")
    .replace(/<\?[\s\S]*?\?>/gu, "");
  const stack = [];
  for (const match of withoutOpaqueSections.matchAll(/<[^>]+>/gu)) {
    const token = match[0];
    if (token.startsWith("<!")) continue;
    const closing = token.match(/^<\/([A-Za-z_:][A-Za-z0-9_.:-]*)\s*>$/u);
    if (closing) {
      invariant(stack.pop() === closing[1], `QGIS XML closes ${closing[1]} out of order`);
      continue;
    }
    const opening = token.match(/^<([A-Za-z_:][A-Za-z0-9_.:-]*)\b/u);
    invariant(opening !== null, `QGIS XML contains an invalid tag: ${token.slice(0, 80)}`);
    if (!/\/>$/u.test(token)) stack.push(opening[1]);
  }
  invariant(stack.length === 0, `QGIS XML leaves <${stack.at(-1)}> unclosed`);
}

function validateQgisProject(qgs) {
  validateXmlNesting(qgs);
  invariant(
    /<qgis\s+version="4\.2\.1"\s+projectname="Topomare Rockdev field v1">/u.test(qgs),
    "QGIS project identity/version must remain pinned",
  );
  invariant(qgs.includes("<authid>EPSG:4326</authid>"), "project CRS must be EPSG:4326");
  invariant(
    qgs.includes('<Paths><Absolute type="bool">false</Absolute></Paths>'),
    "all project paths must remain relative",
  );
  const projectBody = qgs.replace(
    "<!DOCTYPE qgis PUBLIC 'http://mrcc.com/qgis.dtd' 'SYSTEM'>",
    "",
  );
  for (const forbidden of [
    "topomare/rockdev-version-companion-v1.json",
    "http://",
    "https://",
    "postgresql:",
    "catalog.",
    "legacy",
    "<Macros",
    "<pythonCode",
    "<attributeactions",
  ]) {
    invariant(
      !projectBody.includes(forbidden),
      `QGIS project contains forbidden boundary text: ${forbidden}`,
    );
  }
  invariant(!/applyOnUpdate="(?!0")/u.test(qgs), "defaults must never apply on update");
  invariant(
    [...qgs.matchAll(/<editforminitcode><!\[CDATA\[\]\]><\/editforminitcode>/gu)].length === 4,
    "every form must have an empty initialization body",
  );

  const mapLayers = [...qgs.matchAll(/<maplayer\b([^>]*)>([\s\S]*?)<\/maplayer>/gu)];
  invariant(mapLayers.length === 4, "QGIS project must contain exactly four vector layers");
  const layerByTable = new Map();
  for (const match of mapLayers) {
    const layerAttributes = attributes(match[1]);
    const body = match[2];
    const sourceMatch = body.match(/<datasource>([^<]+)<\/datasource>/u);
    invariant(sourceMatch !== null, "every project layer requires one datasource");
    const source = sourceMatch[1];
    const tableMatch = source.match(/^\.\/rockdev\.gpkg\|layername=([a-z_]+)$/u);
    invariant(tableMatch !== null, `only project-relative rockdev.gpkg sources are allowed: ${source}`);
    invariant(!layerByTable.has(tableMatch[1]), `duplicate QGIS layer for ${tableMatch[1]}`);
    invariant(layerAttributes.type === "vector", `${tableMatch[1]} must be a vector layer`);
    invariant(layerAttributes.readOnly === "0", `${tableMatch[1]} must remain form-editable`);
    invariant(
      layerAttributes.autoRefreshTime === "0" && layerAttributes.autoRefreshMode === "Disabled",
      `${tableMatch[1]} must not perform background refresh writes`,
    );
    layerByTable.set(tableMatch[1], { body, attributes: layerAttributes });
  }

  for (const [tableName, expected] of Object.entries(EXPECTED_LAYERS)) {
    const layer = layerByTable.get(tableName);
    invariant(layer, `missing QGIS layer ${tableName}`);
    invariant(layer.attributes.geometry === expected.geometry, `${tableName} geometry type drifted`);
    invariant(layer.body.includes(`<id>${expected.id}</id>`), `${tableName} stable layer ID drifted`);
    const fields = oneSection(layer.body, "fieldConfiguration", tableName);
    const fieldNames = [...fields.matchAll(/<field\s+name="([a-z0-9_]+)"/gu)].map((match) => match[1]);
    sameArray(fieldNames, expected.fields, `${tableName} form fields must exactly match the extractor schema`);
    const defaults = oneSection(layer.body, "defaults", tableName);
    const defaultEntries = [...defaults.matchAll(/<default\s+([^>]*)\/>/gu)].map((match) =>
      attributes(match[1]),
    );
    sameArray(
      defaultEntries.map((entry) => entry.field),
      expected.fields,
      `${tableName} must declare one ordered default per domain field`,
    );
    invariant(
      defaultEntries.every((entry) => entry.applyOnUpdate === "0"),
      `${tableName} defaults must be create-only`,
    );
    const editable = oneSection(layer.body, "editable", tableName);
    const editableEntries = [...editable.matchAll(/<field\s+([^>]*)\/>/gu)].map((match) =>
      attributes(match[1]),
    );
    sameArray(
      editableEntries.map((entry) => entry.name),
      expected.fields,
      `${tableName} editable policy must cover every field exactly once`,
    );
    invariant(
      editableEntries.find((entry) => entry.name === "fid")?.editable === "0" &&
        editableEntries.find((entry) => entry.name === "id")?.editable === "0",
      `${tableName} FID and stable UUID must be read-only`,
    );
    invariant(
      oneFieldBlock(fields, "id", tableName).includes('<editWidget type="UuidGenerator">'),
      `${tableName}.id must use the UUID generator`,
    );
    const constraints = oneSection(layer.body, "constraints", tableName);
    const constrainedFields = [...constraints.matchAll(/<constraint\s+[^>]*field="([a-z0-9_]+)"/gu)].map(
      (match) => match[1],
    );
    sameArray(constrainedFields, expected.fields, `${tableName} must constrain every form field`);
  }

  invariant(
    layerByTable.get("development_sites").body.includes("<authid>EPSG:4326</authid>"),
    "development site geometry must remain WGS84",
  );

  const relationSection = oneSection(qgs, "relations", "project");
  const relationMatches = [...relationSection.matchAll(/<relation\s+([^>]*)>([\s\S]*?)<\/relation>/gu)];
  invariant(relationMatches.length === 4, "project must contain exactly four UUID relations");
  const seenRelations = [];
  for (const relationMatch of relationMatches) {
    const relationAttributes = attributes(relationMatch[1]);
    const expected = EXPECTED_RELATIONS[relationAttributes.id];
    invariant(expected, `unexpected project relation ${relationAttributes.id}`);
    seenRelations.push(relationAttributes.id);
    invariant(relationAttributes.strength === "Association", `${relationAttributes.id} strength drifted`);
    invariant(
      relationAttributes.referencingLayer === expected.referencingLayer &&
        relationAttributes.referencedLayer === expected.referencedLayer,
      `${relationAttributes.id} layer binding drifted`,
    );
    const fieldRef = relationMatch[2].match(/<fieldRef\s+([^>]*)\/>/u);
    invariant(fieldRef !== null, `${relationAttributes.id} requires one field reference`);
    const fieldAttributes = attributes(fieldRef[1]);
    invariant(
      fieldAttributes.referencingField === expected.referencingField &&
        fieldAttributes.referencedField === expected.referencedField,
      `${relationAttributes.id} must bind stable UUID fields`,
    );
    invariant(
      fieldAttributes.referencedField !== "fid" && fieldAttributes.referencingField !== "fid",
      `${relationAttributes.id} must never use a GeoPackage FID as domain identity`,
    );
  }
  sameArray(seenRelations.sort(), Object.keys(EXPECTED_RELATIONS).sort(), "relation inventory drifted");

  for (const [tableName, fieldName, relationId] of [
    ["areas", "parent_area_id", "areas_parent"],
    ["development_sites", "area_id", "sites_area"],
    ["boulders", "site_id", "boulders_site"],
    ["photo_submissions", "boulder_id", "photos_boulder"],
  ]) {
    const fields = oneSection(layerByTable.get(tableName).body, "fieldConfiguration", tableName);
    const field = oneFieldBlock(fields, fieldName, tableName);
    invariant(field.includes('<editWidget type="RelationReference">'), `${tableName}.${fieldName} must use RelationReference`);
    invariant(
      field.includes(`<Option name="Relation" value="${relationId}" type="QString"/>`),
      `${tableName}.${fieldName} relation widget drifted`,
    );
  }

  const photoFields = oneSection(
    layerByTable.get("photo_submissions").body,
    "fieldConfiguration",
    "photo_submissions",
  );
  const attachment = oneFieldBlock(photoFields, "relative_path", "photo_submissions");
  for (const required of [
    '<editWidget type="ExternalResource">',
    '<Option name="DocumentViewer" value="1" type="int"/>',
    '<Option name="FileWidget" value="true" type="bool"/>',
    '<Option name="FileWidgetButton" value="true" type="bool"/>',
    '<Option name="RelativeStorage" value="1" type="int"/>',
    '<Option name="StorageMode" value="0" type="int"/>',
    '<Option name="StorageType" value="" type="QString"/>',
  ]) {
    invariant(attachment.includes(required), `photo attachment configuration missing ${required}`);
  }
  invariant(!attachment.includes("DefaultRoot"), "attachment paths must resolve from the project root");
  for (const declaredType of ["image/jpeg", "image/png", "image/webp"]) {
    invariant(photoFields.includes(`value="${declaredType}"`), `photo MIME form omits ${declaredType}`);
  }
  invariant(
    layerByTable.get("photo_submissions").body.includes("Rockdev verifies it against downloaded bytes."),
    "photo form must identify declared metadata as untrusted until byte verification",
  );
  for (const state of [
    "POTENTIAL_UNVISITED",
    "SCOUTED",
    "BUSTED",
    "DEVELOPMENT_STARTED",
    "DEVELOPMENT_ADVANCED",
  ]) {
    invariant(
      layerByTable.get("development_sites").body.includes(`value="${state}"`),
      `site-state form omits ${state}`,
    );
  }
  for (const [tableName, relationIds] of [
    ["areas", ["areas_parent", "sites_area"]],
    ["development_sites", ["boulders_site"]],
    ["boulders", ["photos_boulder"]],
  ]) {
    for (const relationId of relationIds) {
      invariant(
        layerByTable.get(tableName).body.includes(`<widget name="${relationId}">`),
        `${tableName} form must expose relation ${relationId}`,
      );
    }
  }
}

function validateGeoPackageSchema(sql) {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "topomare-rockdev-field-project-"));
  const databasePath = join(temporaryDirectory, "rockdev.gpkg");
  let database;
  try {
    database = new DatabaseSync(databasePath, { allowExtension: false });
    database.exec(sql);
    invariant(
      database.prepare("PRAGMA application_id").get().application_id === 1_196_444_487,
      "GeoPackage application_id drifted",
    );
    invariant(database.prepare("PRAGMA user_version").get().user_version === 1, "GeoPackage user_version drifted");
    invariant(
      database.prepare("PRAGMA integrity_check(1)").get().integrity_check === "ok",
      "generated GeoPackage fails integrity_check",
    );
    invariant(
      database.prepare("PRAGMA foreign_key_check").all().length === 0,
      "generated GeoPackage fails foreign_key_check",
    );
    const tableNames = database
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name COLLATE BINARY")
      .all()
      .map((row) => row.name);
    sameArray(
      tableNames,
      [
        "areas",
        "boulders",
        "development_sites",
        "gpkg_contents",
        "gpkg_geometry_columns",
        "gpkg_spatial_ref_sys",
        "photo_submissions",
        "sqlite_sequence",
        "topomare_field_schema",
      ],
      "GeoPackage table inventory drifted or introduced a second/legacy ledger",
    );
    invariant(
      database.prepare("SELECT count(*) AS count FROM sqlite_schema WHERE type IN ('trigger', 'view')").get()
        .count === 0,
      "field schema must not contain triggers or views with implicit writes",
    );
    for (const [tableName, expectedColumns] of Object.entries(EXPECTED_COLUMNS)) {
      const actualColumns = database
        .prepare(`PRAGMA table_info(${tableName})`)
        .all()
        .map((row) => [row.name, row.type, row.notnull, row.pk]);
      sameArray(actualColumns, expectedColumns, `${tableName} SQL columns drifted from the extractor contract`);
      invariant(
        database.prepare(`SELECT count(*) AS count FROM ${tableName}`).get().count === 0,
        `${tableName} release schema must contain no fixture/domain rows`,
      );
    }
    const schema = database.prepare("SELECT singleton, schema_version FROM topomare_field_schema").all();
    invariant(
      schema.length === 1 && schema[0].singleton === 1 && schema[0].schema_version === "rockdev-field-v1",
      "field schema marker drifted",
    );
    const geometry = database
      .prepare("SELECT table_name, column_name, geometry_type_name, srs_id, z, m FROM gpkg_geometry_columns")
      .all();
    invariant(
      JSON.stringify(geometry) ===
        JSON.stringify([
          {
            table_name: "development_sites",
            column_name: "geom",
            geometry_type_name: "POINT",
            srs_id: 4326,
            z: 0,
            m: 0,
          },
        ]),
      "GeoPackage geometry registration drifted",
    );
    const foreignKeys = {
      areas: database.prepare("PRAGMA foreign_key_list(areas)").all(),
      development_sites: database.prepare("PRAGMA foreign_key_list(development_sites)").all(),
      boulders: database.prepare("PRAGMA foreign_key_list(boulders)").all(),
      photo_submissions: database.prepare("PRAGMA foreign_key_list(photo_submissions)").all(),
    };
    const bindings = Object.fromEntries(
      Object.entries(foreignKeys).map(([tableName, rows]) => [
        tableName,
        rows.map((row) => [row.from, row.table, row.to, row.on_delete]),
      ]),
    );
    sameArray(bindings.areas, [["parent_area_id", "areas", "id", "RESTRICT"]], "areas FK drifted");
    sameArray(
      bindings.development_sites,
      [["area_id", "areas", "id", "RESTRICT"]],
      "development_sites FK drifted",
    );
    sameArray(bindings.boulders, [["site_id", "development_sites", "id", "RESTRICT"]], "boulders FK drifted");
    sameArray(
      bindings.photo_submissions,
      [["boulder_id", "boulders", "id", "RESTRICT"]],
      "photo_submissions FK drifted",
    );
  } finally {
    database?.close();
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function validateSupportMatrix(matrix) {
  invariant(matrix.schemaVersion === "topomare.mergin-client-support-matrix.v1", "support matrix schema drifted");
  invariant(matrix.fieldSchemaVersion === "rockdev-field-v1", "support matrix field schema drifted");
  invariant(matrix.releaseState === "NOT_ACCEPTED", "unrun client matrix must not claim acceptance");
  invariant(
    matrix.server?.image ===
      "lutraconsulting/merginmaps-backend:2025.7.3@sha256:1d2982f32e14665814b254cc45caa467ef11b81f66368d0335279878c5263e40" &&
      matrix.server?.reportedVersion === "2025.6.2" &&
      matrix.server?.buildHash === "8e650d6ba51695ba3071b0a7ed34e864e1773aa8",
    "support matrix server identity drifted",
  );
  invariant(Array.isArray(matrix.requiredAcceptanceLanes), "support matrix requires client lanes");
  const desktop = matrix.requiredAcceptanceLanes.find((lane) => lane.id === "desktop-linux-x86_64");
  const mobile = matrix.requiredAcceptanceLanes.find((lane) => lane.id === "mobile-android-arm64");
  invariant(
    matrix.requiredAcceptanceLanes.length === 2 &&
      desktop?.qgisVersion === "4.2.1" &&
      desktop?.merginPluginVersion === "2026.5.0" &&
      desktop?.status === "NOT_RUN",
    "desktop client release-candidate pin drifted",
  );
  invariant(
    mobile?.merginMobileVersion === "2026.3.2" &&
      mobile?.artifactSha256 === "913efaa01273acb2afc28dde90099a876bfd672bdfdddc145e793fbaf18d8241" &&
      mobile?.status === "NOT_RUN",
    "mobile client release-candidate pin drifted",
  );
  sameArray(matrix.requiredScenarios, EXPECTED_SCENARIOS, "support matrix scenario inventory drifted");
  for (const value of Object.values(matrix.sources ?? {})) {
    invariant(typeof value === "string" && value.startsWith("https://"), "matrix release sources must be HTTPS URLs");
  }
}

function validateManualTemplate(template, rawTemplate) {
  invariant(
    template.schemaVersion === "topomare.mergin-manual-client-acceptance.v1",
    "manual acceptance template schema drifted",
  );
  invariant(template.fieldSchemaVersion === "rockdev-field-v1", "manual template field schema drifted");
  invariant(template.status === "NOT_RUN", "repository template must remain NOT_RUN");
  sameArray(
    template.scenarios?.map((scenario) => scenario.id),
    EXPECTED_SCENARIOS,
    "manual template scenario inventory drifted",
  );
  invariant(
    template.scenarios.every(
      (scenario) => scenario.status === "NOT_RUN" && scenario.evidence === null && scenario.notes === null,
    ),
    "repository template must not contain fabricated scenario results",
  );
  invariant(
    Object.values(template.requiredObservations ?? {}).every((value) => value === null),
    "repository template must not contain fabricated observations",
  );
  invariant(
    template.decision?.result === "NOT_RUN" &&
      template.decision?.approvedBy === null &&
      template.decision?.approvedAt === null,
    "repository template must not contain an approval claim",
  );
  for (const field of [
    "startedAt",
    "completedAt",
    "releaseCommit",
    "projectArtifactSha256",
    "geoPackageSha256",
    "upstreamProjectId",
    "upstreamProjectPath",
    "baselineProjectVersion",
    "finalProjectVersion",
  ]) {
    invariant(template[field] === null, `repository template field ${field} must remain redacted`);
  }
  invariant(
    template.actors?.length === 3 &&
      template.actors.every(
        (actor) => actor.opaqueTopomareUserId === null && actor.accountProjectionEvidence === null,
      ),
    "repository template must contain only redacted actor slots",
  );
  invariant(!/\b(?:PASS|PASSED|APPROVED)\b/u.test(rawTemplate), "template must not imply a completed pass");
  invariant(!/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/iu.test(rawTemplate), "template contains an email-like value");
  invariant(!/\b(?:password|bearer|access[_ -]?token)\b/iu.test(rawTemplate), "template contains login material");
  invariant(!/\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}\b/u.test(rawTemplate), "template contains an IP address");
}

export function validateProjectArtifact(runtimeDirectory = defaultRuntimeDirectory) {
  const projectDirectory = join(runtimeDirectory, "project");
  const qgs = readFileSync(join(projectDirectory, "rockdev-field-v1.qgs"), "utf8");
  const sql = readFileSync(join(projectDirectory, "rockdev-field-v1.sql"), "utf8");
  const matrixRaw = readFileSync(join(projectDirectory, "client-support-matrix.json"), "utf8");
  const templateRaw = readFileSync(
    join(projectDirectory, "manual-client-acceptance.template.json"),
    "utf8",
  );
  validateQgisProject(qgs);
  validateGeoPackageSchema(sql);
  validateSupportMatrix(JSON.parse(matrixRaw));
  validateManualTemplate(JSON.parse(templateRaw), templateRaw);
  return {
    layers: Object.keys(EXPECTED_LAYERS).length,
    relations: Object.keys(EXPECTED_RELATIONS).length,
    fields: Object.values(EXPECTED_LAYERS).reduce((count, layer) => count + layer.fields.length, 0),
    manualClientAcceptance: "NOT_RUN",
  };
}

function main() {
  const args = process.argv.slice(2);
  invariant(args.length === 0 || (args.length === 2 && args[0] === "--runtime-dir"), "usage: validate-project.mjs [--runtime-dir PATH]");
  const result = validateProjectArtifact(args.length === 0 ? defaultRuntimeDirectory : resolve(args[1]));
  console.log(
    `Rockdev field project artifact validated (${result.layers} layers, ${result.relations} relations, ${result.fields} fields; manual client acceptance ${result.manualClientAcceptance}).`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
