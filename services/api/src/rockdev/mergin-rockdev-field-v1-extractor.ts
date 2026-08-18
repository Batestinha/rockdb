import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import {
  canonicalJson,
  MerginFeatureChangeSchema,
  UuidSchema,
  type MerginFeatureChange,
} from "@topomare/contracts";
import {
  MerginGeoPackageExtractionError,
  type MerginGeoPackageExtractionInput,
  type MerginGeoPackageExtractor,
  type NativeMerginChangeset,
} from "./mergin-ce-2025-7-3-http-transport.js";

export const ROCKDEV_FIELD_SCHEMA_V1 = "rockdev-field-v1" as const;

const DEFAULT_MAX_FEATURE_ROWS = 10_000;
const MAX_FEATURE_ROWS = 10_000;
const EXPECTED_APPLICATION_ID = 1_196_444_487;
const EXPECTED_USER_VERSION = 10_300;

type SqliteRow = Record<string, SQLOutputValue>;
type DomainTableName = "areas" | "development_sites" | "boulders" | "photo_submissions";
type RequiredTableName =
  | DomainTableName
  | "gpkg_contents"
  | "gpkg_geometry_columns"
  | "gpkg_spatial_ref_sys"
  | "topomare_field_schema";

interface ExpectedColumn {
  name: string;
  type: string;
  notNull: boolean;
  primaryKey: number;
}

interface ExtractedSnapshot {
  byTable: Record<DomainTableName, Map<string, MerginFeatureChange>>;
  changes: MerginFeatureChange[];
}

const DOMAIN_TABLES: readonly DomainTableName[] = [
  "areas",
  "development_sites",
  "boulders",
  "photo_submissions",
];

const PERMITTED_METADATA_TABLES = new Set([
  "gpkg_2d_gridded_coverage_ancillary",
  "gpkg_2d_gridded_tile_ancillary",
  "gpkg_contents",
  "gpkg_data_column_constraints",
  "gpkg_data_columns",
  "gpkg_extensions",
  "gpkg_geometry_columns",
  "gpkg_metadata",
  "gpkg_metadata_reference",
  "gpkg_spatial_ref_sys",
  "gpkg_tile_matrix",
  "gpkg_tile_matrix_set",
  "gpkgext_relations",
  "layer_styles",
  "qgis_projects",
  "qgis_styles",
  "sqlite_sequence",
  "sqlite_stat1",
  "sqlite_stat4",
  "topomare_field_schema",
]);

const ENTITY_KIND_BY_TABLE = {
  areas: "AREA",
  development_sites: "SITE",
  boulders: "BOULDER",
  photo_submissions: "PHOTO_SUBMISSION",
} as const;

const EXPECTED_COLUMNS: Record<RequiredTableName, ExpectedColumn[]> = {
  gpkg_spatial_ref_sys: [
    { name: "srs_name", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "srs_id", type: "INTEGER", notNull: true, primaryKey: 1 },
    { name: "organization", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "organization_coordsys_id", type: "INTEGER", notNull: true, primaryKey: 0 },
    { name: "definition", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "description", type: "TEXT", notNull: false, primaryKey: 0 },
  ],
  gpkg_contents: [
    { name: "table_name", type: "TEXT", notNull: true, primaryKey: 1 },
    { name: "data_type", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "identifier", type: "TEXT", notNull: false, primaryKey: 0 },
    { name: "description", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "last_change", type: "DATETIME", notNull: true, primaryKey: 0 },
    { name: "min_x", type: "DOUBLE", notNull: false, primaryKey: 0 },
    { name: "min_y", type: "DOUBLE", notNull: false, primaryKey: 0 },
    { name: "max_x", type: "DOUBLE", notNull: false, primaryKey: 0 },
    { name: "max_y", type: "DOUBLE", notNull: false, primaryKey: 0 },
    { name: "srs_id", type: "INTEGER", notNull: false, primaryKey: 0 },
  ],
  gpkg_geometry_columns: [
    { name: "table_name", type: "TEXT", notNull: true, primaryKey: 1 },
    { name: "column_name", type: "TEXT", notNull: true, primaryKey: 2 },
    { name: "geometry_type_name", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "srs_id", type: "INTEGER", notNull: true, primaryKey: 0 },
    { name: "z", type: "TINYINT", notNull: true, primaryKey: 0 },
    { name: "m", type: "TINYINT", notNull: true, primaryKey: 0 },
  ],
  topomare_field_schema: [
    { name: "singleton", type: "INTEGER", notNull: false, primaryKey: 1 },
    { name: "schema_version", type: "TEXT", notNull: true, primaryKey: 0 },
  ],
  areas: [
    { name: "fid", type: "INTEGER", notNull: false, primaryKey: 1 },
    { name: "id", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "parent_area_id", type: "TEXT", notNull: false, primaryKey: 0 },
    { name: "name", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "observed_at", type: "TEXT", notNull: true, primaryKey: 0 },
  ],
  development_sites: [
    { name: "fid", type: "INTEGER", notNull: false, primaryKey: 1 },
    { name: "id", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "area_id", type: "TEXT", notNull: false, primaryKey: 0 },
    { name: "name", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "site_state", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "potential", type: "INTEGER", notNull: false, primaryKey: 0 },
    { name: "transition_reason", type: "TEXT", notNull: false, primaryKey: 0 },
    { name: "observed_at", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "geom", type: "POINT", notNull: true, primaryKey: 0 },
  ],
  boulders: [
    { name: "fid", type: "INTEGER", notNull: false, primaryKey: 1 },
    { name: "id", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "site_id", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "name", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "notes", type: "TEXT", notNull: false, primaryKey: 0 },
    { name: "observed_at", type: "TEXT", notNull: true, primaryKey: 0 },
  ],
  photo_submissions: [
    { name: "fid", type: "INTEGER", notNull: false, primaryKey: 1 },
    { name: "id", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "boulder_id", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "relative_path", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "sha256", type: "TEXT", notNull: false, primaryKey: 0 },
    { name: "byte_size", type: "INTEGER", notNull: false, primaryKey: 0 },
    { name: "mime_type", type: "TEXT", notNull: false, primaryKey: 0 },
    { name: "width", type: "INTEGER", notNull: false, primaryKey: 0 },
    { name: "height", type: "INTEGER", notNull: false, primaryKey: 0 },
    { name: "captured_at", type: "TEXT", notNull: true, primaryKey: 0 },
  ],
};

export interface RockdevFieldV1ExtractorOptions {
  maxFeatureRows?: number;
  temporaryDirectory?: string;
}

export function createRockdevFieldV1GeoPackageExtractor(
  options: RockdevFieldV1ExtractorOptions = {},
): MerginGeoPackageExtractor {
  const maxFeatureRows = boundedInteger(
    options.maxFeatureRows,
    DEFAULT_MAX_FEATURE_ROWS,
    1,
    MAX_FEATURE_ROWS,
    "maxFeatureRows",
  );
  const temporaryDirectory = options.temporaryDirectory ?? tmpdir();

  return async (input) => extract(input, maxFeatureRows, temporaryDirectory);
}

async function extract(
  input: MerginGeoPackageExtractionInput,
  maxFeatureRows: number,
  temporaryDirectory: string,
): Promise<{ fieldSchemaVersion: typeof ROCKDEV_FIELD_SCHEMA_V1; changes: MerginFeatureChange[] }> {
  verifyInputEvidence(input);
  if (input.expectedFieldSchemaVersion !== ROCKDEV_FIELD_SCHEMA_V1) {
    fail("unsupported_field_schema");
  }

  const workspace = await mkdtemp(join(temporaryDirectory, "topomare-mergin-extract-"));
  const databasePath = join(workspace, "rockdev.gpkg");
  let database: DatabaseSync | undefined;
  try {
    await writeFile(databasePath, input.sourceGeoPackage.bytes, {
      flag: "wx",
      mode: 0o600,
    });
    database = new DatabaseSync(databasePath, {
      readOnly: true,
      allowExtension: false,
      enableDoubleQuotedStringLiterals: false,
      timeout: 0,
    });
    database.exec("PRAGMA query_only = ON; PRAGMA trusted_schema = OFF;");
    validateGeoPackage(database);
    const snapshot = readSnapshot(database, maxFeatureRows);
    const changes =
      input.sourceGeoPackage.changeKind === "ADDED"
        ? snapshot.changes
        : changesFromNativeGeoDiff(database, snapshot, input.nativeChangeset);
    return { fieldSchemaVersion: ROCKDEV_FIELD_SCHEMA_V1, changes };
  } catch (error) {
    if (error instanceof MerginGeoPackageExtractionError) throw error;
    throw new MerginGeoPackageExtractionError("geopackage_unreadable");
  } finally {
    try {
      database?.close();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }
}

function verifyInputEvidence(input: MerginGeoPackageExtractionInput): void {
  const bytes = input.sourceGeoPackage.bytes;
  if (bytes.byteLength !== input.sourceGeoPackage.size) fail("geopackage_integrity_failure");
  if (createHash("sha1").update(bytes).digest("hex") !== input.sourceGeoPackage.sha1) {
    fail("geopackage_integrity_failure");
  }
  if (createHash("sha256").update(bytes).digest("hex") !== input.sourceGeoPackage.sha256) {
    fail("geopackage_integrity_failure");
  }
  if (input.sourceGeoPackage.changeKind === "ADDED") {
    if (input.nativeChangeset !== null || input.nativeChangesetSha256 !== null) {
      fail("unexpected_native_changeset");
    }
    return;
  }
  if (input.nativeChangeset === null || input.nativeChangesetSha256 === null) {
    fail("native_changeset_unavailable");
  }
  const actualNativeDigest = createHash("sha256")
    .update(canonicalJson(input.nativeChangeset))
    .digest("hex");
  if (actualNativeDigest !== input.nativeChangesetSha256) {
    fail("native_changeset_integrity_failure");
  }
}

function validateGeoPackage(database: DatabaseSync): void {
  const databases = database.prepare("PRAGMA database_list").all() as SqliteRow[];
  if (
    databases.length !== 1 ||
    databases[0]?.name !== "main" ||
    typeof databases[0].file !== "string"
  ) {
    fail("geopackage_attached_database_rejected");
  }

  const applicationId = scalarNumber(database, "PRAGMA application_id", "application_id");
  if (applicationId !== EXPECTED_APPLICATION_ID) fail("geopackage_header_mismatch");
  const userVersion = scalarNumber(database, "PRAGMA user_version", "user_version");
  if (userVersion !== EXPECTED_USER_VERSION) fail("geopackage_header_mismatch");
  const integrity = database.prepare("PRAGMA integrity_check(1)").get() as SqliteRow | undefined;
  if (integrity?.integrity_check !== "ok") fail("geopackage_integrity_check_failed");
  if ((database.prepare("PRAGMA foreign_key_check").all() as SqliteRow[]).length !== 0) {
    fail("geopackage_foreign_key_violation");
  }

  const tableRows = database
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name COLLATE BINARY",
    )
    .all() as SqliteRow[];
  const tableNames = tableRows.map((row) => requiredString(row, "name"));
  for (const required of ["topomare_field_schema", ...DOMAIN_TABLES]) {
    if (!tableNames.includes(required)) fail("geopackage_schema_drift");
  }
  for (const tableName of tableNames) {
    if (!isPermittedTable(tableName)) fail("geopackage_schema_drift");
  }

  for (const [tableName, columns] of Object.entries(EXPECTED_COLUMNS)) {
    assertExactColumns(database, tableName, columns);
  }
  for (const tableName of DOMAIN_TABLES) assertUniqueStableIds(database, tableName);

  const schemaRows = database
    .prepare(
      "SELECT singleton, schema_version FROM topomare_field_schema ORDER BY singleton",
    )
    .all() as SqliteRow[];
  if (
    schemaRows.length !== 1 ||
    schemaRows[0]?.singleton !== 1 ||
    schemaRows[0]?.schema_version !== ROCKDEV_FIELD_SCHEMA_V1
  ) {
    fail("geopackage_schema_drift");
  }

  const contents = database
    .prepare(
      `
        SELECT table_name, data_type, srs_id
        FROM gpkg_contents
        WHERE table_name IN ('areas', 'development_sites', 'boulders', 'photo_submissions')
        ORDER BY table_name COLLATE BINARY
      `,
    )
    .all() as SqliteRow[];
  const expectedContents: ReadonlyArray<readonly [string, string, number | null]> = [
    ["areas", "attributes", null],
    ["boulders", "attributes", null],
    ["development_sites", "features", 4326],
    ["photo_submissions", "attributes", null],
  ];
  if (
    contents.length !== expectedContents.length ||
    contents.some((row, index) => {
      const expected = expectedContents[index];
      return (
        !expected ||
        row.table_name !== expected[0] ||
        row.data_type !== expected[1] ||
        row.srs_id !== expected[2]
      );
    })
  ) {
    fail("geopackage_schema_drift");
  }

  const geometry = database
    .prepare(
      `
        SELECT table_name, column_name, geometry_type_name, srs_id, z, m
        FROM gpkg_geometry_columns
        WHERE table_name = 'development_sites'
      `,
    )
    .get() as SqliteRow | undefined;
  if (
    !geometry ||
    geometry.table_name !== "development_sites" ||
    geometry.column_name !== "geom" ||
    geometry.geometry_type_name !== "POINT" ||
    geometry.srs_id !== 4326 ||
    geometry.z !== 0 ||
    geometry.m !== 0
  ) {
    fail("geopackage_schema_drift");
  }
}

function assertExactColumns(
  database: DatabaseSync,
  tableName: string,
  expected: ExpectedColumn[],
): void {
  const columns = database
    .prepare(
      `
        SELECT name, type, "notnull" AS not_null, pk, hidden
        FROM pragma_table_xinfo(?)
        ORDER BY cid
      `,
    )
    .all(tableName) as SqliteRow[];
  if (columns.length !== expected.length) fail("geopackage_schema_drift");
  for (const [index, expectedColumn] of expected.entries()) {
    const actual = columns[index];
    if (
      !actual ||
      actual.name !== expectedColumn.name ||
      String(actual.type).toUpperCase() !== expectedColumn.type ||
      actual.not_null !== (expectedColumn.notNull ? 1 : 0) ||
      actual.pk !== expectedColumn.primaryKey ||
      actual.hidden !== 0
    ) {
      fail("geopackage_schema_drift");
    }
  }
}

function assertUniqueStableIds(database: DatabaseSync, tableName: DomainTableName): void {
  const duplicate = database
    .prepare(
      `SELECT id FROM ${tableName} GROUP BY id HAVING count(*) <> 1 ORDER BY id LIMIT 1`,
    )
    .get();
  if (duplicate) fail("duplicate_feature_identity");
  const invalid = database
    .prepare(`SELECT id FROM ${tableName} WHERE id IS NULL OR typeof(id) <> 'text' LIMIT 1`)
    .get();
  if (invalid) fail("invalid_feature_identity");
}

function readSnapshot(database: DatabaseSync, maxFeatureRows: number): ExtractedSnapshot {
  const byTable = {
    areas: new Map<string, MerginFeatureChange>(),
    development_sites: new Map<string, MerginFeatureChange>(),
    boulders: new Map<string, MerginFeatureChange>(),
    photo_submissions: new Map<string, MerginFeatureChange>(),
  } satisfies Record<DomainTableName, Map<string, MerginFeatureChange>>;
  const changes: MerginFeatureChange[] = [];

  for (const tableName of DOMAIN_TABLES) {
    const remaining = maxFeatureRows - changes.length;
    if (remaining <= 0) fail("geopackage_feature_limit_exceeded");
    const rows = database
      .prepare(`SELECT * FROM ${tableName} ORDER BY id COLLATE BINARY LIMIT ?`)
      .all(remaining + 1) as SqliteRow[];
    if (rows.length > remaining) fail("geopackage_feature_limit_exceeded");
    for (const row of rows) {
      const change = rowToChange(tableName, row);
      if (byTable[tableName].has(change.featureId)) fail("duplicate_feature_identity");
      byTable[tableName].set(change.featureId, change);
      changes.push(change);
    }
  }
  return { byTable, changes };
}

function rowToChange(tableName: DomainTableName, row: SqliteRow): MerginFeatureChange {
  const featureId = parseUuid(requiredString(row, "id"));
  let candidate: unknown;
  switch (tableName) {
    case "areas": {
      const parentAreaFeatureId = optionalString(row, "parent_area_id");
      candidate = {
        operation: "UPSERT",
        entityKind: "AREA",
        featureId,
        payload: {
          ...(parentAreaFeatureId ? { parentAreaFeatureId: parseUuid(parentAreaFeatureId) } : {}),
          name: requiredString(row, "name"),
          observedAt: requiredString(row, "observed_at"),
        },
      };
      break;
    }
    case "development_sites": {
      const areaFeatureId = optionalString(row, "area_id");
      const potential = optionalNumber(row, "potential");
      const transitionReason = optionalString(row, "transition_reason");
      candidate = {
        operation: "UPSERT",
        entityKind: "SITE",
        featureId,
        payload: {
          ...(areaFeatureId ? { areaFeatureId: parseUuid(areaFeatureId) } : {}),
          name: requiredString(row, "name"),
          location: {
            type: "Point",
            coordinates: decodeGeoPackagePoint(requiredBytes(row, "geom")),
          },
          state: requiredString(row, "site_state"),
          ...(potential === null ? {} : { potential }),
          ...(transitionReason ? { transitionReason } : {}),
          observedAt: requiredString(row, "observed_at"),
        },
      };
      break;
    }
    case "boulders": {
      const notes = optionalString(row, "notes");
      candidate = {
        operation: "UPSERT",
        entityKind: "BOULDER",
        featureId,
        payload: {
          siteFeatureId: parseUuid(requiredString(row, "site_id")),
          name: requiredString(row, "name"),
          ...(notes ? { notes } : {}),
          observedAt: requiredString(row, "observed_at"),
        },
      };
      break;
    }
    case "photo_submissions": {
      const sha256 = optionalString(row, "sha256");
      const byteSize = optionalNumber(row, "byte_size");
      const mimeType = optionalString(row, "mime_type");
      const width = optionalNumber(row, "width");
      const height = optionalNumber(row, "height");
      candidate = {
        operation: "UPSERT",
        entityKind: "PHOTO_SUBMISSION",
        featureId,
        payload: {
          boulderFeatureId: parseUuid(requiredString(row, "boulder_id")),
          relativePath: requiredString(row, "relative_path"),
          ...(sha256 === null ? {} : { sha256 }),
          ...(byteSize === null ? {} : { byteSize }),
          ...(mimeType === null ? {} : { mimeType }),
          ...(width === null ? {} : { width }),
          ...(height === null ? {} : { height }),
          capturedAt: requiredString(row, "captured_at"),
        },
      };
      break;
    }
  }

  const parsed = MerginFeatureChangeSchema.safeParse(candidate);
  if (!parsed.success) fail("invalid_feature_payload");
  return parsed.data;
}

function changesFromNativeGeoDiff(
  database: DatabaseSync,
  snapshot: ExtractedSnapshot,
  nativeChangeset: NativeMerginChangeset | null,
): MerginFeatureChange[] {
  if (!nativeChangeset || nativeChangeset.length === 0) fail("empty_native_changeset");
  const changes: MerginFeatureChange[] = [];
  const seen = new Set<string>();

  for (const nativeChange of nativeChangeset) {
    if (!isDomainTable(nativeChange.table)) {
      if (!isPermittedMetadataTable(nativeChange.table)) fail("unexpected_changeset_table");
      continue;
    }
    const expectedNames = new Set(EXPECTED_COLUMNS[nativeChange.table].map((column) => column.name));
    const seenColumns = new Set<string>();
    for (const column of nativeChange.changes) {
      if (!expectedNames.has(column.name) || seenColumns.has(column.name)) {
        fail("unexplained_native_changeset");
      }
      seenColumns.add(column.name);
    }

    const featureId = resolveNativeFeatureId(database, nativeChange.table, nativeChange);
    const key = `${ENTITY_KIND_BY_TABLE[nativeChange.table]}:${featureId}`;
    if (seen.has(key)) fail("duplicate_native_feature_change");
    seen.add(key);

    if (nativeChange.type === "delete") {
      if (snapshot.byTable[nativeChange.table].has(featureId)) {
        fail("native_delete_snapshot_mismatch");
      }
      changes.push({
        operation: "DELETE",
        entityKind: ENTITY_KIND_BY_TABLE[nativeChange.table],
        featureId,
      });
      continue;
    }

    const upsert = snapshot.byTable[nativeChange.table].get(featureId);
    if (!upsert) fail("native_upsert_snapshot_mismatch");
    changes.push(upsert);
  }

  if (changes.length === 0) fail("unexplained_native_changeset");
  return changes.sort(compareChanges);
}

function resolveNativeFeatureId(
  database: DatabaseSync,
  tableName: DomainTableName,
  nativeChange: NativeMerginChangeset[number],
): string {
  const idColumn = nativeChange.changes.find((column) => column.name === "id");
  const oldId = parseOptionalUuid(idColumn?.old);
  const newId = parseOptionalUuid(idColumn?.new);
  if (oldId && newId && oldId !== newId) fail("immutable_feature_identity_changed");
  const directId = nativeChange.type === "delete" ? oldId : (newId ?? oldId);
  if (directId) return directId;

  if (nativeChange.type === "delete") fail("native_delete_identity_missing");
  const fidColumn = nativeChange.changes.find((column) => column.name === "fid");
  const fid = optionalSafeInteger(fidColumn?.new) ?? optionalSafeInteger(fidColumn?.old);
  if (fid === null) fail("native_feature_identity_missing");
  const row = database.prepare(`SELECT id FROM ${tableName} WHERE fid = ?`).get(fid) as
    | SqliteRow
    | undefined;
  if (!row) fail("native_upsert_snapshot_mismatch");
  return parseUuid(requiredString(row, "id"));
}

function decodeGeoPackagePoint(bytes: Uint8Array): [number, number] {
  if (bytes.byteLength < 29 || bytes[0] !== 0x47 || bytes[1] !== 0x50 || bytes[2] !== 0) {
    fail("invalid_geopackage_point");
  }
  const flags = bytes[3] ?? 0;
  if ((flags & 0xe0) !== 0 || (flags & 0x10) !== 0) fail("invalid_geopackage_point");
  const headerLittleEndian = (flags & 0x01) === 1;
  const envelopeCode = (flags >> 1) & 0x07;
  const envelopeBytes = [0, 32, 48, 48, 64][envelopeCode];
  if (envelopeBytes === undefined) fail("invalid_geopackage_point");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getInt32(4, headerLittleEndian) !== 4326) fail("invalid_geopackage_point");
  const wkbOffset = 8 + envelopeBytes;
  if (bytes.byteLength !== wkbOffset + 21) fail("invalid_geopackage_point");
  const byteOrder = bytes[wkbOffset];
  if (byteOrder !== 0 && byteOrder !== 1) fail("invalid_geopackage_point");
  const littleEndian = byteOrder === 1;
  if (view.getUint32(wkbOffset + 1, littleEndian) !== 1) fail("invalid_geopackage_point");
  const longitude = view.getFloat64(wkbOffset + 5, littleEndian);
  const latitude = view.getFloat64(wkbOffset + 13, littleEndian);
  if (
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    longitude < -180 ||
    longitude > 180 ||
    latitude < -90 ||
    latitude > 90
  ) {
    fail("invalid_geopackage_point");
  }
  return [longitude, latitude];
}

function isPermittedTable(tableName: string): boolean {
  return (
    tableName === "topomare_field_schema" ||
    isDomainTable(tableName) ||
    isPermittedMetadataTable(tableName)
  );
}

function isPermittedMetadataTable(tableName: string): boolean {
  return PERMITTED_METADATA_TABLES.has(tableName) ||
    /^rtree_development_sites_geom(?:_(?:node|parent|rowid))?$/u.test(tableName);
}

function isDomainTable(value: string): value is DomainTableName {
  return (DOMAIN_TABLES as readonly string[]).includes(value);
}

function compareChanges(left: MerginFeatureChange, right: MerginFeatureChange): number {
  const priority = { AREA: 0, SITE: 1, BOULDER: 2, PHOTO_SUBMISSION: 3 } as const;
  return priority[left.entityKind] - priority[right.entityKind] ||
    (left.featureId < right.featureId ? -1 : left.featureId > right.featureId ? 1 : 0);
}

function scalarNumber(database: DatabaseSync, sql: string, field: string): number {
  return requiredNumber((database.prepare(sql).get() ?? {}) as SqliteRow, field);
}

function requiredString(row: SqliteRow, field: string): string {
  const value = row[field];
  if (typeof value !== "string") fail("invalid_feature_payload");
  return value;
}

function optionalString(row: SqliteRow, field: string): string | null {
  const value = row[field];
  if (value === null) return null;
  if (typeof value !== "string") fail("invalid_feature_payload");
  return value;
}

function requiredNumber(row: SqliteRow, field: string): number {
  const value = row[field];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) fail("invalid_feature_payload");
  return value;
}

function optionalNumber(row: SqliteRow, field: string): number | null {
  const value = row[field];
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) fail("invalid_feature_payload");
  return value;
}

function requiredBytes(row: SqliteRow, field: string): Uint8Array {
  const value = row[field];
  if (!(value instanceof Uint8Array)) fail("invalid_feature_payload");
  return value;
}

function parseUuid(value: string): string {
  const parsed = UuidSchema.safeParse(value);
  if (!parsed.success) fail("invalid_feature_identity");
  return parsed.data;
}

function parseOptionalUuid(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") fail("invalid_feature_identity");
  return parseUuid(value);
}

function optionalSafeInteger(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    fail("native_feature_identity_missing");
  }
  return value;
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
  label: string,
): number {
  const parsed = value ?? fallback;
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new TypeError(`${label} must be a safe integer from ${minimum} to ${maximum}`);
  }
  return parsed;
}

function fail(code: string): never {
  throw new MerginGeoPackageExtractionError(code);
}
