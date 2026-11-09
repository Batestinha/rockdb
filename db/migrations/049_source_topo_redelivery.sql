-- A later delivery of the same photo may add lines the reader found since (2026-11-09: a stand
-- start drawn on its sit start's line). Each delivery stays immutable; a photo can now have
-- more than one, told apart by what was declared with it.
ALTER TABLE catalog.source_topo_deliveries DROP CONSTRAINT source_topo_deliveries_source_document_id_image_sha256_key;
CREATE UNIQUE INDEX source_topo_deliveries_request ON catalog.source_topo_deliveries(source_document_id,image_sha256,request_sha256);
CREATE INDEX source_topo_deliveries_photo ON catalog.source_topo_deliveries(source_document_id,image_sha256,sequence DESC);
