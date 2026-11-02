-- A guidebook's maps are drawn from the vector map or from orthophotos, chosen per job.
ALTER TABLE catalog.guidebook_jobs ADD COLUMN map_style text NOT NULL DEFAULT 'VECTOR' CHECK(map_style IN('VECTOR','IMAGERY'));
