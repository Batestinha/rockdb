PRAGMA application_id = 1196444487;
PRAGMA user_version = 10300;
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = DELETE;

BEGIN IMMEDIATE;

CREATE TABLE gpkg_spatial_ref_sys (
  srs_name TEXT NOT NULL,
  srs_id INTEGER NOT NULL PRIMARY KEY,
  organization TEXT NOT NULL,
  organization_coordsys_id INTEGER NOT NULL,
  definition TEXT NOT NULL,
  description TEXT
);

INSERT INTO gpkg_spatial_ref_sys (
  srs_name, srs_id, organization, organization_coordsys_id, definition, description
) VALUES
  ('Undefined Cartesian', -1, 'NONE', -1, 'undefined', 'undefined Cartesian coordinate reference system'),
  ('Undefined Geographic', 0, 'NONE', 0, 'undefined', 'undefined geographic coordinate reference system'),
  (
    'WGS 84 geodetic',
    4326,
    'EPSG',
    4326,
    'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]',
    'longitude/latitude coordinates in decimal degrees on the WGS 84 spheroid'
  );

CREATE TABLE gpkg_contents (
  table_name TEXT NOT NULL PRIMARY KEY,
  data_type TEXT NOT NULL,
  identifier TEXT UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  last_change DATETIME NOT NULL,
  min_x DOUBLE,
  min_y DOUBLE,
  max_x DOUBLE,
  max_y DOUBLE,
  srs_id INTEGER,
  CONSTRAINT fk_gc_r_srs_id FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys (srs_id)
);

CREATE TABLE gpkg_geometry_columns (
  table_name TEXT NOT NULL,
  column_name TEXT NOT NULL,
  geometry_type_name TEXT NOT NULL,
  srs_id INTEGER NOT NULL,
  z TINYINT NOT NULL,
  m TINYINT NOT NULL,
  CONSTRAINT pk_geom_cols PRIMARY KEY (table_name, column_name),
  CONSTRAINT uk_gc_table_name UNIQUE (table_name),
  CONSTRAINT fk_gc_tn FOREIGN KEY (table_name) REFERENCES gpkg_contents (table_name),
  CONSTRAINT fk_gc_srs FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys (srs_id)
);

CREATE TABLE development_sites (
  fid INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  site_state TEXT NOT NULL CHECK (
    site_state IN (
      'POTENTIAL_UNVISITED',
      'SCOUTED',
      'BUSTED',
      'DEVELOPMENT_STARTED',
      'DEVELOPMENT_ADVANCED'
    )
  ),
  potential INTEGER,
  geom POINT NOT NULL,
  CONSTRAINT valid_scouting_potential CHECK (
    (site_state = 'SCOUTED' AND potential BETWEEN 1 AND 3)
    OR (site_state <> 'SCOUTED' AND potential IS NULL)
  )
);

INSERT INTO gpkg_contents (
  table_name, data_type, identifier, description, last_change,
  min_x, min_y, max_x, max_y, srs_id
) VALUES (
  'development_sites',
  'features',
  'development_sites',
  'Topomare Rockdev acceptance sites',
  '2026-08-16T00:00:00.000Z',
  -8.61308,
  41.1413,
  -8.61308,
  41.1413,
  4326
);

INSERT INTO gpkg_geometry_columns (
  table_name, column_name, geometry_type_name, srs_id, z, m
) VALUES ('development_sites', 'geom', 'POINT', 4326, 0, 0);

CREATE TABLE photo_submissions (
  fid INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  site_id TEXT NOT NULL,
  relative_path TEXT NOT NULL UNIQUE,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64)
);

INSERT INTO gpkg_contents (
  table_name, data_type, identifier, description, last_change, srs_id
) VALUES (
  'photo_submissions',
  'attributes',
  'photo_submissions',
  'Topomare Rockdev acceptance photo submissions',
  '2026-08-16T00:00:00.000Z',
  NULL
);

INSERT INTO development_sites (
  fid, id, name, site_state, potential, geom
) VALUES (
  1,
  '018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d',
  'Acceptance boulder field',
  'POTENTIAL_UNVISITED',
  NULL,
  X'47500001E61000000101000000D2A92B9FE53921C060764F1E16924440'
);

COMMIT;

PRAGMA integrity_check;
