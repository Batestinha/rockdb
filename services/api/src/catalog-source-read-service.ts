import { CatalogSourcePresentationPageV2Schema, CatalogSourcePresentationV2Schema,
  type CatalogSourcePresentationV2 } from "@topomare/rockdb-contracts";
import type { DatabasePool } from "./database.js";
import { visibleSourcePresentationsSql } from "./catalog-source-visibility.js";

export interface SourcePresentationQuery {
  placeId?: string;
  entityKind?: "TOPO" | "ACCESS_FEATURE" | "ACCESS_MAP" | "PLACE_CONTEXT";
  query: string;
  limit: number;
  offset: number;
  id?: string;
}

export class CatalogSourceReadService {
  constructor(private readonly pool: DatabasePool) {}

  async list(input: SourcePresentationQuery, visibilities: Array<"PUBLIC" | "MEMBERS" | "PRIVATE">) {
    if (!visibilities.includes("MEMBERS")) return CatalogSourcePresentationPageV2Schema.parse({
      items: [], total: 0, limit: input.limit, offset: input.offset });
    const result = await this.pool.query<{ presentation: unknown; total_count: number }>(`
      WITH RECURSIVE visible_place_paths AS (
        SELECT p.entity_id AS id,p.parent_entity_id,ARRAY[p.entity_id] AS path
        FROM catalog.places p JOIN catalog.entities e ON e.id=p.entity_id
        WHERE p.parent_entity_id IS NULL AND e.state='PUBLISHED' AND e.visibility=ANY($1::catalog.visibility[])
        UNION ALL
        SELECT p.entity_id,p.parent_entity_id,parent.path||p.entity_id
        FROM catalog.places p JOIN catalog.entities e ON e.id=p.entity_id
        JOIN visible_place_paths parent ON parent.id=p.parent_entity_id
        WHERE e.state='PUBLISHED' AND e.visibility=ANY($1::catalog.visibility[])
      ), ${visibleSourcePresentationsSql("$1")}, visible_presentations AS (
        SELECT p.* FROM visible_source_presentations p
        JOIN visible_place_paths place ON place.id=p.place_entity_id
        WHERE ($2::uuid IS NULL OR $2=ANY(place.path))
          AND ($3::text IS NULL OR p.entity_kind=$3)
          AND ($4::text='' OR unaccent(p.canonical_name) ILIKE '%'||unaccent($4)||'%')
          AND ($7::uuid IS NULL OR p.entity_id=$7)
      ), page AS (
        SELECT jsonb_build_object('id',p.entity_id,'version',p.current_version,
          'publishedAt',to_char(p.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'change',p.published_change) || CASE WHEN a.id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
            'checkpointId',cp.id,'media',jsonb_build_object('assetId',a.id,'objectKey',a.object_key,
            'sha256',a.sha256,'mimeType',a.mime_type,'byteSize',a.byte_size,'width',a.width,'height',a.height,
            'canonicalPixelSha256',a.canonical_pixel_sha256,'pixelDecoderSha256',a.pixel_decoder_sha256)) END AS presentation,
          p.canonical_name,p.entity_id
        FROM visible_presentations p LEFT JOIN catalog.source_media_checkpoints cp ON cp.id=p.media_checkpoint_id
        LEFT JOIN catalog.media_assets a ON a.id=cp.asset_id ORDER BY lower(p.canonical_name),p.entity_id LIMIT $5 OFFSET $6
      ) SELECT page.presentation,total.total_count
      FROM (SELECT count(*)::integer AS total_count FROM visible_presentations) total LEFT JOIN page ON true
      ORDER BY lower(page.canonical_name),page.entity_id`,
    [visibilities, input.placeId ?? null, input.entityKind ?? null, input.query.trim(), input.limit, input.offset, input.id ?? null]);
    return CatalogSourcePresentationPageV2Schema.parse({
      items: result.rows.filter(row => row.presentation != null).map(row => CatalogSourcePresentationV2Schema.parse(row.presentation)),
      total: result.rows[0]?.total_count ?? 0, limit: input.limit, offset: input.offset,
    });
  }
  async get(id: string, visibilities: Array<"PUBLIC" | "MEMBERS" | "PRIVATE">): Promise<CatalogSourcePresentationV2 | undefined> {
    return (await this.list({ id, query: "", limit: 1, offset: 0 }, visibilities)).items[0];
  }
}
