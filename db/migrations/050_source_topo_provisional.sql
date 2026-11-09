-- A guide's own photo, printed lines and all, passed on to be shown read-only until its cleaned photo
-- replaces it (user, 2026-11-09).
ALTER TABLE catalog.source_topo_deliveries ADD COLUMN provisional boolean NOT NULL DEFAULT false;
