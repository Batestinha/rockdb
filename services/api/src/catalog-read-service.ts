import {
  CatalogBreadcrumbSchema,
  CatalogTopoMediaPresentationSchema,
  type CatalogReadEntityKind,
  type CatalogSearchPage,
  type CatalogSearchResult,
  type CatalogSearchSort,
  type CatalogSortDirection,
  type CatalogTreeNode,
} from "@topomare/rockdb-contracts";
import type { DatabasePool } from "./database.js";

export interface CatalogSearchInput {
  query: string;
  entityKind?: CatalogReadEntityKind;
  placeKind?: CatalogSearchResult["placeKind"];
  gradeSystem?: string;
  ancestorId?: string;
  sort: CatalogSearchSort;
  direction: CatalogSortDirection;
  limit: number;
  offset: number;
}

export interface CatalogTreeInput {
  parentId?: string;
  sort: Exclude<CatalogSearchSort, "RELEVANCE" | "GRADE">;
  direction: CatalogSortDirection;
}

interface CatalogSearchRow {
  id: string | null;
  entity_kind: CatalogReadEntityKind | null;
  place_kind: CatalogSearchResult["placeKind"] | null;
  name: string | null;
  parent_id: string | null;
  ancestors: unknown;
  grade_system: string | null;
  grade_value: string | null;
  summary: string | null;
  topo_media: unknown;
  visibility: CatalogSearchResult["visibility"] | null;
  current_version: number | null;
  updated_at: Date | string | null;
  rank: number | null;
  total_count: number;
}

export class CatalogReadService {
  constructor(private readonly pool: DatabasePool) {}

  async search(
    input: CatalogSearchInput,
    visibilities: Array<"PUBLIC" | "MEMBERS" | "PRIVATE">,
  ): Promise<CatalogSearchPage> {
    const query = input.query.trim();
    const gradeSystem = input.gradeSystem?.trim() || null;
    const sort = query === "" && input.sort === "RELEVANCE" ? "NAME" : input.sort;
    const direction = query === "" && input.sort === "RELEVANCE" ? "ASC" : input.direction;
    const result = await this.pool.query<CatalogSearchRow>(
      `
        WITH RECURSIVE visible_place_paths AS (
          SELECT places.entity_id AS id,
                 places.parent_entity_id AS parent_id,
                 places.place_kind::text AS place_kind,
                 places.canonical_name AS name,
                 places.aliases,
                 entities.visibility::text AS visibility,
                 entities.current_version,
                 entities.updated_at,
                 ARRAY[]::uuid[] AS ancestor_ids,
                 '[]'::jsonb AS ancestors
          FROM catalog.places AS places
          JOIN catalog.entities AS entities ON entities.id = places.entity_id
          WHERE places.parent_entity_id IS NULL
            AND entities.state = 'PUBLISHED'
            AND entities.visibility = ANY($10::catalog.visibility[])

          UNION ALL

          SELECT child.entity_id,
                 child.parent_entity_id,
                 child.place_kind::text,
                 child.canonical_name,
                 child.aliases,
                 child_entity.visibility::text,
                 child_entity.current_version,
                 child_entity.updated_at,
                 parent.ancestor_ids || parent.id,
                 parent.ancestors || jsonb_build_array(jsonb_build_object(
                   'id', parent.id,
                   'placeKind', parent.place_kind,
                   'name', parent.name
                 ))
          FROM catalog.places AS child
          JOIN catalog.entities AS child_entity ON child_entity.id = child.entity_id
          JOIN visible_place_paths AS parent ON parent.id = child.parent_entity_id
          WHERE child_entity.state = 'PUBLISHED'
            AND child_entity.visibility = ANY($10::catalog.visibility[])
        ), searchable AS (
          SELECT paths.id,
                 'PLACE'::text AS entity_kind,
                 paths.place_kind,
                 paths.name,
                 paths.parent_id,
                 paths.ancestor_ids,
                 paths.ancestors,
                 NULL::text AS grade_system,
                 NULL::text AS grade_value,
                 NULL::text AS summary,
                 NULL::jsonb AS topo_media,
                 paths.visibility,
                 paths.current_version,
                 paths.updated_at,
                 CASE WHEN $1 = '' THEN 0::float8 ELSE GREATEST(
                   similarity(unaccent(lower(paths.name)), unaccent(lower($1))),
                   word_similarity(unaccent(lower($1)), unaccent(lower(paths.name))),
                   coalesce((
                     SELECT max(similarity(unaccent(lower(alias_name)), unaccent(lower($1))))
                     FROM unnest(paths.aliases) AS alias_name
                   ), 0)
                 )::float8 END AS rank
          FROM visible_place_paths AS paths
          WHERE $1 = ''
             OR unaccent(paths.name) ILIKE '%' || unaccent($1) || '%'
             OR unaccent(array_to_string(paths.aliases, ' ')) ILIKE '%' || unaccent($1) || '%'
             OR word_similarity(unaccent(lower($1)), unaccent(lower(paths.name))) >= 0.3

          UNION ALL

          SELECT problem_entity.id,
                 'PROBLEM'::text,
                 NULL::text,
                 problems.canonical_name,
                 problems.boulder_entity_id,
                 boulder.ancestor_ids || boulder.id,
                 boulder.ancestors || jsonb_build_array(jsonb_build_object(
                   'id', boulder.id,
                   'placeKind', boulder.place_kind,
                   'name', boulder.name
                 )),
                 problems.grade_system,
                 problems.grade_value,
                 nullif(left(btrim(problems.description), 320), ''),
                 NULL::jsonb,
                 problem_entity.visibility::text,
                 problem_entity.current_version,
                 problem_entity.updated_at,
                 CASE WHEN $1 = '' THEN 0::float8 ELSE GREATEST(
                   similarity(
                     unaccent(lower(problems.canonical_name)),
                     unaccent(lower($1))
                   ),
                   word_similarity(
                     unaccent(lower($1)),
                     unaccent(lower(problems.canonical_name))
                   ),
                   ts_rank(problems.search_document, websearch_to_tsquery('simple', $1)),
                   CASE
                     WHEN concat_ws(' ', problems.grade_system, problems.grade_value) ILIKE '%' || $1 || '%'
                     THEN 0.8 ELSE 0
                   END
                 )::float8 END AS rank
          FROM catalog.problems AS problems
          JOIN catalog.entities AS problem_entity ON problem_entity.id = problems.entity_id
          JOIN visible_place_paths AS boulder ON boulder.id = problems.boulder_entity_id
          WHERE problem_entity.state = 'PUBLISHED'
            AND problem_entity.visibility = ANY($10::catalog.visibility[])
            AND (
              $1 = ''
              OR unaccent(problems.canonical_name) ILIKE '%' || unaccent($1) || '%'
              OR problems.search_document @@ websearch_to_tsquery('simple', $1)
              OR concat_ws(' ', problems.grade_system, problems.grade_value) ILIKE '%' || $1 || '%'
              OR word_similarity(
                unaccent(lower($1)),
                unaccent(lower(problems.canonical_name))
              ) >= 0.3
            )

          UNION ALL

          SELECT topo_entity.id,
                 'TOPO'::text,
                 NULL::text,
                 coalesce(
                   nullif(btrim(versions.snapshot #>> '{change,localRef}'), ''),
                   'Topo ' || left(topo_entity.id::text, 8)
                 ),
                 context.parent_id,
                 coalesce(boulder.ancestor_ids || boulder.id, ARRAY[]::uuid[]),
                 coalesce(
                   boulder.ancestors || jsonb_build_array(jsonb_build_object(
                     'id', boulder.id,
                     'placeKind', boulder.place_kind,
                     'name', boulder.name
                   )),
                   '[]'::jsonb
                 ),
                 NULL::text,
                 NULL::text,
                 context.line_count::text || CASE WHEN context.line_count = 1
                   THEN ' line' ELSE ' lines' END,
                 jsonb_build_object(
                   'checkpointId', topos.media_checkpoint_id,
                   'photo', jsonb_build_object(
                     'assetId', photo.id,
                     'objectKey', photo.object_key,
                     'sha256', photo.sha256,
                     'mimeType', photo.mime_type,
                     'byteSize', photo.byte_size,
                     'width', photo.width,
                     'height', photo.height,
                     'canonicalPixelSha256', photo.canonical_pixel_sha256,
                     'pixelDecoderSha256', photo.pixel_decoder_sha256
                   ),
                   'export', jsonb_build_object(
                     'assetId', export.id,
                     'objectKey', export.object_key,
                     'sha256', export.sha256,
                     'mimeType', export.mime_type,
                     'byteSize', export.byte_size,
                     'width', export.width,
                     'height', export.height,
                     'canonicalPixelSha256', export.canonical_pixel_sha256,
                     'pixelDecoderSha256', export.pixel_decoder_sha256
                   )
                 ),
                 topo_entity.visibility::text,
                 topo_entity.current_version,
                 topo_entity.updated_at,
                 CASE WHEN $1 = '' THEN 0::float8 ELSE GREATEST(
                   similarity(
                     unaccent(lower(coalesce(versions.snapshot #>> '{change,localRef}', ''))),
                     unaccent(lower($1))
                   ),
                   word_similarity(
                     unaccent(lower($1)),
                     unaccent(lower(coalesce(versions.snapshot #>> '{change,localRef}', '')))
                   ),
                   CASE WHEN unaccent(context.problem_names) ILIKE '%' || unaccent($1) || '%'
                     THEN 0.6 ELSE 0 END
                 )::float8 END
          FROM catalog.topos AS topos
          JOIN catalog.entities AS topo_entity ON topo_entity.id = topos.entity_id
          JOIN catalog.entity_versions AS versions
            ON versions.entity_id = topo_entity.id
           AND versions.version = topo_entity.current_version
          JOIN catalog.media_assets AS photo ON photo.id = topos.photo_asset_id
          JOIN catalog.media_assets AS export ON export.id = topos.export_asset_id
          JOIN LATERAL (
            SELECT count(*)::integer AS line_count,
                   string_agg(problems.canonical_name, ' ' ORDER BY lines.sort_order) AS problem_names,
                   CASE WHEN count(DISTINCT problems.boulder_entity_id) = 1
                     THEN min(problems.boulder_entity_id::text)::uuid
                     ELSE NULL::uuid
                   END AS parent_id
            FROM catalog.topo_lines AS lines
            JOIN catalog.problems AS problems ON problems.entity_id = lines.problem_entity_id
            JOIN catalog.entities AS problem_entity ON problem_entity.id = problems.entity_id
            JOIN visible_place_paths AS visible_boulder
              ON visible_boulder.id = problems.boulder_entity_id
            WHERE lines.topo_entity_id = topos.entity_id
              AND problem_entity.state = 'PUBLISHED'
              AND problem_entity.visibility = ANY($10::catalog.visibility[])
            HAVING count(*) > 0 AND count(*) = (
              SELECT count(*) FROM catalog.topo_lines AS all_lines
              WHERE all_lines.topo_entity_id = topos.entity_id
            )
          ) AS context ON true
          LEFT JOIN visible_place_paths AS boulder ON boulder.id = context.parent_id
          WHERE topo_entity.state = 'PUBLISHED'
            AND topo_entity.visibility = ANY($10::catalog.visibility[])
            AND (
              $1 = ''
              OR unaccent(coalesce(versions.snapshot #>> '{change,localRef}', ''))
                   ILIKE '%' || unaccent($1) || '%'
              OR unaccent(context.problem_names) ILIKE '%' || unaccent($1) || '%'
              OR word_similarity(
                unaccent(lower($1)),
                unaccent(lower(coalesce(versions.snapshot #>> '{change,localRef}', '')))
              ) >= 0.3
            )
        ), filtered AS (
          SELECT *
          FROM searchable
          WHERE ($2::text IS NULL OR entity_kind = $2)
            AND ($3::text IS NULL OR place_kind = $3)
            AND ($4::text IS NULL OR lower(grade_system) = lower($4))
            AND ($5::uuid IS NULL OR $5 = ANY(ancestor_ids))
        ), page AS (
          SELECT *
          FROM filtered
          ORDER BY
            CASE WHEN $6 = 'RELEVANCE' AND $7 = 'DESC' THEN rank END DESC NULLS LAST,
            CASE WHEN $6 = 'RELEVANCE' AND $7 = 'ASC' THEN rank END ASC NULLS LAST,
            CASE WHEN $6 = 'NAME' AND $7 = 'ASC' THEN lower(name) END ASC NULLS LAST,
            CASE WHEN $6 = 'NAME' AND $7 = 'DESC' THEN lower(name) END DESC NULLS LAST,
            CASE WHEN $6 = 'KIND' AND $7 = 'ASC'
                 THEN concat_ws(':', entity_kind, place_kind) END ASC NULLS LAST,
            CASE WHEN $6 = 'KIND' AND $7 = 'DESC'
                 THEN concat_ws(':', entity_kind, place_kind) END DESC NULLS LAST,
            CASE WHEN $6 = 'GRADE' AND $7 = 'ASC'
                 THEN concat_ws(' ', grade_system, grade_value) END ASC NULLS LAST,
            CASE WHEN $6 = 'GRADE' AND $7 = 'DESC'
                 THEN concat_ws(' ', grade_system, grade_value) END DESC NULLS LAST,
            CASE WHEN $6 = 'UPDATED' AND $7 = 'ASC' THEN updated_at END ASC NULLS LAST,
            CASE WHEN $6 = 'UPDATED' AND $7 = 'DESC' THEN updated_at END DESC NULLS LAST,
            lower(name), id
          LIMIT $8 OFFSET $9
        )
        SELECT page.id, page.entity_kind, page.place_kind, page.name,
               page.parent_id, page.ancestors, page.grade_system,
               page.grade_value, page.summary, page.topo_media, page.visibility,
               page.current_version, page.updated_at, page.rank,
               (SELECT count(*)::integer FROM filtered) AS total_count
        FROM (SELECT true) AS metadata
        LEFT JOIN page ON true
      `,
      [
        query,
        input.entityKind ?? null,
        input.placeKind ?? null,
        gradeSystem,
        input.ancestorId ?? null,
        sort,
        direction,
        input.limit,
        input.offset,
        visibilities,
      ],
    );

    const first = result.rows[0];
    const results = result.rows.flatMap((row): CatalogSearchResult[] => {
      if (
        !row.id ||
        !row.entity_kind ||
        !row.name ||
        !row.visibility ||
        !row.current_version ||
        !row.updated_at ||
        row.rank === null
      ) {
        return [];
      }
      return [{
        id: row.id,
        entityKind: row.entity_kind,
        ...(row.place_kind ? { placeKind: row.place_kind } : {}),
        name: row.name,
        ...(row.parent_id ? { parentId: row.parent_id } : {}),
        ancestors: CatalogBreadcrumbSchema.array().parse(row.ancestors),
        ...(row.grade_system ? { gradeSystem: row.grade_system } : {}),
        ...(row.grade_value ? { gradeValue: row.grade_value } : {}),
        ...(row.summary ? { summary: row.summary } : {}),
        ...(row.topo_media
          ? { topoMedia: CatalogTopoMediaPresentationSchema.parse(row.topo_media) }
          : {}),
        visibility: row.visibility,
        version: row.current_version,
        updatedAt: new Date(row.updated_at).toISOString(),
        rank: row.rank,
      }];
    });

    return {
      results,
      total: first?.total_count ?? 0,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async tree(
    input: CatalogTreeInput,
    visibilities: Array<"PUBLIC" | "MEMBERS" | "PRIVATE">,
  ): Promise<CatalogTreeNode[]> {
    const result = await this.pool.query<{
      id: string;
      entity_kind: CatalogReadEntityKind;
      place_kind: CatalogTreeNode["placeKind"] | null;
      name: string;
      parent_id: string | null;
      grade_system: string | null;
      grade_value: string | null;
      visibility: CatalogTreeNode["visibility"];
      current_version: number;
      updated_at: Date | string;
      child_count: number;
    }>(
      `
        WITH children AS (
          SELECT place_entity.id,
                 'PLACE'::text AS entity_kind,
                 places.place_kind::text AS place_kind,
                 places.canonical_name AS name,
                 places.parent_entity_id AS parent_id,
                 NULL::text AS grade_system,
                 NULL::text AS grade_value,
                 place_entity.visibility::text AS visibility,
                 place_entity.current_version,
                 place_entity.updated_at,
                 (
                   SELECT count(*)::integer
                   FROM catalog.places AS child_place
                   JOIN catalog.entities AS child_entity ON child_entity.id = child_place.entity_id
                   WHERE child_place.parent_entity_id = places.entity_id
                     AND child_entity.state = 'PUBLISHED'
                     AND child_entity.visibility = ANY($4::catalog.visibility[])
                 ) + (
                   SELECT count(*)::integer
                   FROM catalog.problems AS child_problem
                   JOIN catalog.entities AS child_entity ON child_entity.id = child_problem.entity_id
                   WHERE child_problem.boulder_entity_id = places.entity_id
                     AND child_entity.state = 'PUBLISHED'
                     AND child_entity.visibility = ANY($4::catalog.visibility[])
                 ) AS child_count
          FROM catalog.places AS places
          JOIN catalog.entities AS place_entity ON place_entity.id = places.entity_id
          WHERE place_entity.state = 'PUBLISHED'
            AND place_entity.visibility = ANY($4::catalog.visibility[])
            AND (
              ($1::uuid IS NULL AND places.parent_entity_id IS NULL)
              OR places.parent_entity_id = $1
            )
            AND ($1::uuid IS NULL OR EXISTS (
              SELECT 1
              FROM catalog.places AS parent_place
              JOIN catalog.entities AS parent_entity ON parent_entity.id = parent_place.entity_id
              WHERE parent_place.entity_id = $1
                AND parent_entity.state = 'PUBLISHED'
                AND parent_entity.visibility = ANY($4::catalog.visibility[])
            ))

          UNION ALL

          SELECT problem_entity.id,
                 'PROBLEM'::text,
                 NULL::text,
                 problems.canonical_name,
                 problems.boulder_entity_id,
                 problems.grade_system,
                 problems.grade_value,
                 problem_entity.visibility::text,
                 problem_entity.current_version,
                 problem_entity.updated_at,
                 0::integer
          FROM catalog.problems AS problems
          JOIN catalog.entities AS problem_entity ON problem_entity.id = problems.entity_id
          WHERE $1::uuid IS NOT NULL
            AND problems.boulder_entity_id = $1
            AND problem_entity.state = 'PUBLISHED'
            AND problem_entity.visibility = ANY($4::catalog.visibility[])
            AND EXISTS (
              SELECT 1
              FROM catalog.places AS parent_place
              JOIN catalog.entities AS parent_entity ON parent_entity.id = parent_place.entity_id
              WHERE parent_place.entity_id = $1
                AND parent_entity.state = 'PUBLISHED'
                AND parent_entity.visibility = ANY($4::catalog.visibility[])
            )
        )
        SELECT * FROM children
        ORDER BY
          CASE WHEN $2 = 'NAME' AND $3 = 'ASC' THEN lower(name) END ASC NULLS LAST,
          CASE WHEN $2 = 'NAME' AND $3 = 'DESC' THEN lower(name) END DESC NULLS LAST,
          CASE WHEN $2 = 'KIND' AND $3 = 'ASC'
               THEN concat_ws(':', entity_kind, place_kind) END ASC NULLS LAST,
          CASE WHEN $2 = 'KIND' AND $3 = 'DESC'
               THEN concat_ws(':', entity_kind, place_kind) END DESC NULLS LAST,
          CASE WHEN $2 = 'UPDATED' AND $3 = 'ASC' THEN updated_at END ASC NULLS LAST,
          CASE WHEN $2 = 'UPDATED' AND $3 = 'DESC' THEN updated_at END DESC NULLS LAST,
          lower(name), id
      `,
      [input.parentId ?? null, input.sort, input.direction, visibilities],
    );

    return result.rows.map((row) => ({
      id: row.id,
      entityKind: row.entity_kind,
      ...(row.place_kind ? { placeKind: row.place_kind } : {}),
      name: row.name,
      ...(row.parent_id ? { parentId: row.parent_id } : {}),
      ...(row.grade_system ? { gradeSystem: row.grade_system } : {}),
      ...(row.grade_value ? { gradeValue: row.grade_value } : {}),
      visibility: row.visibility,
      version: row.current_version,
      updatedAt: new Date(row.updated_at).toISOString(),
      childCount: row.child_count,
    }));
  }
}
