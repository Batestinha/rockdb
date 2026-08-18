import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  createRockdevFieldV1GeoPackageExtractor,
  ROCKDEV_FIELD_SCHEMA_V1,
} from "../src/rockdev/mergin-rockdev-field-v1-extractor.js";
import type {
  MerginGeoPackageExtractionInput,
  NativeMerginChangeset,
} from "../src/rockdev/mergin-ce-2025-7-3-http-transport.js";

const schemaSql = await readFile(
  new URL("../../../ops/mergin-production/project/rockdev-field-v1.sql", import.meta.url),
  "utf8",
);

const AREA_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14001";
const DELETED_AREA_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14002";
const SITE_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14003";
const BOULDER_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14004";
const PHOTO_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14005";
const workspaces: string[] = [];

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function createGeoPackage(
  mutate?: (database: DatabaseSync) => void,
  sourceSchemaSql = schemaSql,
): Promise<Uint8Array> {
  const workspace = await mkdtemp(join(tmpdir(), "topomare-field-extractor-test-"));
  workspaces.push(workspace);
  const path = join(workspace, "rockdev.gpkg");
  const database = new DatabaseSync(path);
  try {
    database.exec(sourceSchemaSql);
    database.prepare(
      `INSERT INTO areas (id, parent_area_id, name, observed_at) VALUES (?, NULL, ?, ?)`,
    ).run(AREA_ID, "North sector", "2026-08-17T09:00:00.000Z");
    database.prepare(
      `
        INSERT INTO development_sites (
          id, area_id, name, site_state, potential, transition_reason, observed_at, geom
        ) VALUES (?, ?, ?, 'POTENTIAL_UNVISITED', NULL, NULL, ?, ?)
      `,
    ).run(
      SITE_ID,
      AREA_ID,
      "Granite ridge",
      "2026-08-17T09:01:00.000Z",
      geoPackagePoint(-8.61308, 41.1413),
    );
    database.prepare(
      `INSERT INTO boulders (id, site_id, name, notes, observed_at) VALUES (?, ?, ?, ?, ?)`,
    ).run(
      BOULDER_ID,
      SITE_ID,
      "Shark fin",
      "Dry landing",
      "2026-08-17T09:02:00.000Z",
    );
    database.prepare(
      `
        INSERT INTO photo_submissions (
          id, boulder_id, relative_path, sha256, byte_size,
          mime_type, width, height, captured_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
    ).run(
      PHOTO_ID,
      BOULDER_ID,
      `photos/${PHOTO_ID}.jpg`,
      "a".repeat(64),
      12_345,
      "image/jpeg",
      1600,
      1200,
      "2026-08-17T09:03:00.000Z",
    );
    mutate?.(database);
  } finally {
    database.close();
  }
  return new Uint8Array(await readFile(path));
}

function extractionInput(
  bytes: Uint8Array,
  input?: {
    changeKind?: "ADDED" | "UPDATED";
    nativeChangeset?: NativeMerginChangeset | null;
    fieldSchemaVersion?: string;
  },
): MerginGeoPackageExtractionInput {
  const changeKind = input?.changeKind ?? "ADDED";
  const nativeChangeset = input?.nativeChangeset ?? null;
  return {
    providerNamespace: "topomare-ce",
    upstreamProjectId: randomUUID(),
    projectPath: "field/rockdev",
    projectVersion: 1,
    expectedFieldSchemaVersion: input?.fieldSchemaVersion ?? ROCKDEV_FIELD_SCHEMA_V1,
    merginAuthor: "field-scout",
    sourceGeoPackage: {
      path: "rockdev.gpkg",
      bytes,
      size: bytes.byteLength,
      sha1: createHash("sha1").update(bytes).digest("hex"),
      sha256: createHash("sha256").update(bytes).digest("hex"),
      changeKind,
    },
    nativeChangeset,
    nativeChangesetSha256: nativeChangeset
      ? createHash("sha256").update(canonicalJson(nativeChangeset)).digest("hex")
      : null,
  };
}

describe("Rockdev field-v1 GeoPackage extractor", () => {
  it("deterministically extracts a complete added snapshot", async () => {
    const bytes = await createGeoPackage();
    const result = await createRockdevFieldV1GeoPackageExtractor()(extractionInput(bytes));

    expect(result).toEqual({
      fieldSchemaVersion: ROCKDEV_FIELD_SCHEMA_V1,
      changes: [
        {
          operation: "UPSERT",
          entityKind: "AREA",
          featureId: AREA_ID,
          payload: { name: "North sector", observedAt: "2026-08-17T09:00:00.000Z" },
        },
        {
          operation: "UPSERT",
          entityKind: "SITE",
          featureId: SITE_ID,
          payload: {
            areaFeatureId: AREA_ID,
            name: "Granite ridge",
            location: { type: "Point", coordinates: [-8.61308, 41.1413] },
            state: "POTENTIAL_UNVISITED",
            observedAt: "2026-08-17T09:01:00.000Z",
          },
        },
        {
          operation: "UPSERT",
          entityKind: "BOULDER",
          featureId: BOULDER_ID,
          payload: {
            siteFeatureId: SITE_ID,
            name: "Shark fin",
            notes: "Dry landing",
            observedAt: "2026-08-17T09:02:00.000Z",
          },
        },
        {
          operation: "UPSERT",
          entityKind: "PHOTO_SUBMISSION",
          featureId: PHOTO_ID,
          payload: {
            boulderFeatureId: BOULDER_ID,
            relativePath: `photos/${PHOTO_ID}.jpg`,
            sha256: "a".repeat(64),
            byteSize: 12_345,
            mimeType: "image/jpeg",
            width: 1600,
            height: 1200,
            capturedAt: "2026-08-17T09:03:00.000Z",
          },
        },
      ],
    });
  });

  it("extracts a stock-client photo without optional declaration hints", async () => {
    const bytes = await createGeoPackage((database) => {
      database.prepare(
        `
          UPDATE photo_submissions
          SET sha256 = NULL, byte_size = NULL, mime_type = NULL, width = NULL, height = NULL
          WHERE id = ?
        `,
      ).run(PHOTO_ID);
    });
    const result = await createRockdevFieldV1GeoPackageExtractor()(extractionInput(bytes));

    expect(result.changes).toContainEqual({
      operation: "UPSERT",
      entityKind: "PHOTO_SUBMISSION",
      featureId: PHOTO_ID,
      payload: {
        boulderFeatureId: BOULDER_ID,
        relativePath: `photos/${PHOTO_ID}.jpg`,
        capturedAt: "2026-08-17T09:03:00.000Z",
      },
    });
  });

  it("uses native row identity to extract only exact updated and deleted features", async () => {
    const bytes = await createGeoPackage((database) => {
      database.prepare(
        `
          UPDATE development_sites
          SET site_state = 'SCOUTED', potential = 2,
              transition_reason = 'Walked approach', observed_at = ?
          WHERE id = ?
        `,
      ).run("2026-08-17T10:00:00.000Z", SITE_ID);
    });
    const nativeChangeset: NativeMerginChangeset = [
      {
        table: "gpkg_contents",
        type: "update",
        changes: [
          {
            column: 4,
            name: "last_change",
            type: "text",
            old: "2026-08-17T00:00:00.000Z",
            new: "2026-08-17T10:00:00.000Z",
          },
        ],
      },
      {
        table: "development_sites",
        type: "update",
        changes: [
          { column: 1, name: "id", type: "text", old: SITE_ID, new: SITE_ID },
          {
            column: 4,
            name: "site_state",
            type: "text",
            old: "POTENTIAL_UNVISITED",
            new: "SCOUTED",
          },
          { column: 5, name: "potential", type: "integer", old: null, new: 2 },
        ],
      },
      {
        table: "areas",
        type: "delete",
        changes: [{ column: 1, name: "id", type: "text", old: DELETED_AREA_ID }],
      },
    ];
    const result = await createRockdevFieldV1GeoPackageExtractor()(
      extractionInput(bytes, { changeKind: "UPDATED", nativeChangeset }),
    );

    expect(result).toEqual({
      fieldSchemaVersion: ROCKDEV_FIELD_SCHEMA_V1,
      changes: [
        {
          operation: "DELETE",
          entityKind: "AREA",
          featureId: DELETED_AREA_ID,
        },
        {
          operation: "UPSERT",
          entityKind: "SITE",
          featureId: SITE_ID,
          payload: {
            areaFeatureId: AREA_ID,
            name: "Granite ridge",
            location: { type: "Point", coordinates: [-8.61308, 41.1413] },
            state: "SCOUTED",
            potential: 2,
            transitionReason: "Walked approach",
            observedAt: "2026-08-17T10:00:00.000Z",
          },
        },
      ],
    });
  });

  it.each([
    {
      label: "schema drift",
      mutate: (database: DatabaseSync) => database.exec("ALTER TABLE areas ADD COLUMN future TEXT"),
      code: "geopackage_schema_drift",
    },
    {
      label: "invalid point geometry",
      mutate: (database: DatabaseSync) =>
        database.prepare("UPDATE development_sites SET geom = x'00' WHERE id = ?").run(SITE_ID),
      code: "invalid_geopackage_point",
    },
  ])("fails closed for $label", async ({ mutate, code }) => {
    const bytes = await createGeoPackage(mutate);
    await expect(createRockdevFieldV1GeoPackageExtractor()(extractionInput(bytes))).rejects.toMatchObject({
      code,
    });
  });

  it("rejects a GeoPackage that does not declare GeoPackage 1.3", async () => {
    const bytes = await createGeoPackage((database) => database.exec("PRAGMA user_version = 1"));

    await expect(
      createRockdevFieldV1GeoPackageExtractor()(extractionInput(bytes)),
    ).rejects.toMatchObject({ code: "geopackage_header_mismatch" });
  });

  it("rejects GeoPackage 1.3 core-column type drift", async () => {
    const driftedSchemaSql = schemaSql.replace(
      "last_change DATETIME NOT NULL",
      "last_change TEXT NOT NULL",
    );
    expect(driftedSchemaSql).not.toBe(schemaSql);
    const bytes = await createGeoPackage(undefined, driftedSchemaSql);

    await expect(
      createRockdevFieldV1GeoPackageExtractor()(extractionInput(bytes)),
    ).rejects.toMatchObject({ code: "geopackage_schema_drift" });
  });

  it("rejects unexplained native changes, digest drift, and an unsupported registered schema", async () => {
    const bytes = await createGeoPackage();
    const unexplained: NativeMerginChangeset = [
      {
        table: "future_domain_table",
        type: "insert",
        changes: [{ column: 1, name: "id", type: "text", new: SITE_ID }],
      },
    ];
    await expect(
      createRockdevFieldV1GeoPackageExtractor()(
        extractionInput(bytes, { changeKind: "UPDATED", nativeChangeset: unexplained }),
      ),
    ).rejects.toMatchObject({ code: "unexpected_changeset_table" });

    const corrupt = extractionInput(bytes);
    corrupt.sourceGeoPackage.sha256 = "0".repeat(64);
    await expect(createRockdevFieldV1GeoPackageExtractor()(corrupt)).rejects.toMatchObject({
      code: "geopackage_integrity_failure",
    });

    await expect(
      createRockdevFieldV1GeoPackageExtractor()(
        extractionInput(bytes, { fieldSchemaVersion: "future-field-schema" }),
      ),
    ).rejects.toMatchObject({ code: "unsupported_field_schema" });
  });

  it("enforces a bounded feature count before returning any changes", async () => {
    const bytes = await createGeoPackage();
    await expect(
      createRockdevFieldV1GeoPackageExtractor({ maxFeatureRows: 3 })(extractionInput(bytes)),
    ).rejects.toMatchObject({ code: "geopackage_feature_limit_exceeded" });
  });
});

function geoPackagePoint(longitude: number, latitude: number): Uint8Array {
  const bytes = new Uint8Array(29);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0x47;
  bytes[1] = 0x50;
  bytes[2] = 0;
  bytes[3] = 1;
  view.setInt32(4, 4326, true);
  bytes[8] = 1;
  view.setUint32(9, 1, true);
  view.setFloat64(13, longitude, true);
  view.setFloat64(21, latitude, true);
  return bytes;
}

function canonicalJson(value: unknown): string {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  }
  throw new TypeError("non-canonical test value");
}
