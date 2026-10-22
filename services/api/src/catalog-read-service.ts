import {
  CatalogBreadcrumbSchema,
  CatalogCharacteristicV3Schema,
  CatalogRockdevAccessSummaryV3Schema,
  CatalogTopoMediaPresentationSchema,
  CatalogMediaPresentationAssetSchema,
  type CatalogReadEntityKind,
  type CatalogSearchPage,
  type CatalogSearchResult,
  type CatalogSearchSort,
  type CatalogSortDirection,
  type CatalogTreeNode,
  type CatalogTreePage,
  type CharacteristicFilter,
} from "@topomare/rockdb-contracts";
import type { DatabasePool } from "./database.js";
import {sharedApproachPathFilterSql} from "./catalog-shared-approach-read.js";
import { visibleSourcePresentationsSql } from "./catalog-source-visibility.js";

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
  characteristicFilters?:CharacteristicFilter[];
}

export interface CatalogTreeInput {
  limit: number;
  offset: number;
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
  characteristics:unknown;
  access_summary:unknown;
  summary: string | null;
  topo_media: unknown;
  source_origin: "ROCKINGEST"|"ROCKDEV" | null;
  source_media: unknown;
  source_uncertainty: number | null;
  route_type: CatalogSearchResult["routeType"] | null;
  pitch_number: number | null;
  length_metres: number | null;
  visibility: CatalogSearchResult["visibility"] | null;
  current_version: number | null;
  updated_at: Date | string | null;
  rank: number | null;
  total_count: number;
}

// Parameter positions are fixed by the two queries, never supplied by callers.
function visiblePlacePathsSql(visibilityParameter: "$4" | "$10"): string {
  return `visible_place_paths AS (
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
            AND entities.visibility = ANY(${visibilityParameter}::catalog.visibility[])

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
                   'entityKind', 'PLACE',
                   'placeKind', parent.place_kind,
                   'name', parent.name
                 ))
          FROM catalog.places AS child
          JOIN catalog.entities AS child_entity ON child_entity.id = child.entity_id
          JOIN visible_place_paths AS parent ON parent.id = child.parent_entity_id
          WHERE child_entity.state = 'PUBLISHED'
            AND child_entity.visibility = ANY(${visibilityParameter}::catalog.visibility[])
        )`;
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
        WITH RECURSIVE ${visiblePlacePathsSql("$10")}, ${visibleSourcePresentationsSql("$10")}, core_searchable AS (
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
                 NULL::text AS route_type,
                 NULL::integer AS pitch_number,
                 NULL::float8 AS length_metres,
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
                 problems.presentation_name,
                 problems.boulder_entity_id,
                 boulder.ancestor_ids || boulder.id,
                 boulder.ancestors || jsonb_build_array(jsonb_build_object(
                   'id', boulder.id,
                   'entityKind', 'PLACE',
                   'placeKind', boulder.place_kind,
                   'name', boulder.name
                 )),
                 problems.grade_system,
                 problems.grade_value,
                 nullif(left(btrim(problems.description), 320), ''),
                 NULL::jsonb,
                 NULL::text, NULL::integer, NULL::float8,
                 problem_entity.visibility::text,
                 problem_entity.current_version,
                 problem_entity.updated_at,
                 CASE WHEN $1 = '' THEN 0::float8 ELSE GREATEST(
                   similarity(
                     unaccent(lower(problems.presentation_name)),
                     unaccent(lower($1))
                   ),
                   word_similarity(
                     unaccent(lower($1)),
                     unaccent(lower(problems.presentation_name))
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
              OR unaccent(problems.presentation_name) ILIKE '%' || unaccent($1) || '%'
              OR problems.search_document @@ websearch_to_tsquery('simple', $1)
              OR concat_ws(' ', problems.grade_system, problems.grade_value) ILIKE '%' || $1 || '%'
              OR word_similarity(
                unaccent(lower($1)),
                unaccent(lower(problems.presentation_name))
              ) >= 0.3
            )

          UNION ALL


          SELECT entity.id,
                 'ROUTE'::text,
                 NULL::text,
                 coalesce(nullif(route.canonical_name, ''), 'Unnamed route'),
                 route.place_entity_id,
                 place.ancestor_ids || place.id,
                 place.ancestors || jsonb_build_array(jsonb_build_object(
                   'id', place.id, 'entityKind', 'PLACE', 'placeKind', place.place_kind, 'name', place.name)),
                 route.grade_system,
                 route.grade_value,
                 nullif(left(btrim(route.description), 320), ''),
                 NULL::jsonb,
                 route.route_type,
                 NULL::integer,
                 route.length_metres,
                 entity.visibility::text,
                 entity.current_version,
                 entity.updated_at,
                 CASE WHEN $1 = '' THEN 0::float8 ELSE GREATEST(
                   similarity(unaccent(lower(coalesce(nullif(route.canonical_name, ''), 'Unnamed route'))), unaccent(lower($1))),
                   word_similarity(unaccent(lower($1)), unaccent(lower(coalesce(nullif(route.canonical_name, ''), 'Unnamed route')))),
                   ts_rank(route.search_document, websearch_to_tsquery('simple', $1)),
                   CASE WHEN concat_ws(' ', route.grade_system, route.grade_value) ILIKE '%' || $1 || '%'
                     THEN 0.8 ELSE 0 END
                 )::float8 END AS rank
          FROM catalog.routes AS route
          JOIN catalog.entities AS entity ON entity.id = route.entity_id
          JOIN visible_place_paths AS place ON place.id = route.place_entity_id
          WHERE entity.state = 'PUBLISHED'
            AND entity.visibility = ANY($10::catalog.visibility[])
            AND ($1 = ''
              OR unaccent(coalesce(nullif(route.canonical_name, ''), 'Unnamed route')) ILIKE '%' || unaccent($1) || '%'
              OR route.search_document @@ websearch_to_tsquery('simple', $1)
              OR concat_ws(' ', route.grade_system, route.grade_value) ILIKE '%' || $1 || '%'
              OR word_similarity(unaccent(lower($1)), unaccent(lower(coalesce(nullif(route.canonical_name, ''), 'Unnamed route')))) >= 0.3)

          UNION ALL

          SELECT entity.id,
                 'PITCH'::text,
                 NULL::text,
                 coalesce(pitch.canonical_name, 'Pitch ' || pitch.pitch_number::text),
                 pitch.route_entity_id,
                 place.ancestor_ids || place.id || route.entity_id,
                 place.ancestors || jsonb_build_array(jsonb_build_object(
                   'id', place.id, 'entityKind', 'PLACE', 'placeKind', place.place_kind, 'name', place.name)) || jsonb_build_array(jsonb_build_object(
                   'id', route.entity_id, 'entityKind', 'ROUTE', 'name', coalesce(nullif(route.canonical_name, ''), 'Unnamed route'))),
                 pitch.grade_system,
                 pitch.grade_value,
                 nullif(left(btrim(pitch.description), 320), ''),
                 NULL::jsonb,
                 NULL::text,
                 pitch.pitch_number,
                 pitch.length_metres,
                 entity.visibility::text,
                 entity.current_version,
                 entity.updated_at,
                 CASE WHEN $1 = '' THEN 0::float8 ELSE GREATEST(
                   similarity(unaccent(lower(coalesce(pitch.canonical_name, 'Pitch ' || pitch.pitch_number::text))), unaccent(lower($1))),
                   word_similarity(unaccent(lower($1)), unaccent(lower(coalesce(pitch.canonical_name, 'Pitch ' || pitch.pitch_number::text)))),
                   ts_rank(pitch.search_document, websearch_to_tsquery('simple', $1)),
                   CASE WHEN concat_ws(' ', pitch.grade_system, pitch.grade_value) ILIKE '%' || $1 || '%'
                     THEN 0.8 ELSE 0 END
                 )::float8 END AS rank
          FROM catalog.pitches AS pitch
          JOIN catalog.entities AS entity ON entity.id = pitch.entity_id
          JOIN catalog.routes AS route ON route.entity_id = pitch.route_entity_id
          JOIN catalog.entities AS route_entity ON route_entity.id = route.entity_id
          JOIN visible_place_paths AS place ON place.id = route.place_entity_id
          WHERE entity.state = 'PUBLISHED'
            AND entity.visibility = ANY($10::catalog.visibility[])
            AND route_entity.state = 'PUBLISHED'
            AND route_entity.visibility = ANY($10::catalog.visibility[])
            AND ($1 = ''
              OR unaccent(coalesce(pitch.canonical_name, 'Pitch ' || pitch.pitch_number::text)) ILIKE '%' || unaccent($1) || '%'
              OR pitch.search_document @@ websearch_to_tsquery('simple', $1)
              OR concat_ws(' ', pitch.grade_system, pitch.grade_value) ILIKE '%' || $1 || '%'
              OR word_similarity(unaccent(lower($1)), unaccent(lower(coalesce(pitch.canonical_name, 'Pitch ' || pitch.pitch_number::text)))) >= 0.3)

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
                   'entityKind', 'PLACE',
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
                 NULL::text, NULL::integer, NULL::float8,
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
                   string_agg(problems.presentation_name, ' ' ORDER BY lines.sort_order) AS problem_names,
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
        ), searchable AS (
          SELECT core.*,NULL::text AS source_origin,NULL::jsonb AS source_media,NULL::float8 AS source_uncertainty
          FROM core_searchable core
          UNION ALL
          SELECT source.entity_id,source.entity_kind,NULL::text,source.canonical_name,source.place_entity_id,
            place.ancestor_ids || place.id,
            place.ancestors || jsonb_build_array(jsonb_build_object(
              'id',place.id,'entityKind','PLACE','placeKind',place.place_kind,'name',place.name)),
            NULL::text,NULL::text,
            CASE WHEN source.entity_kind='ACCESS_MAP' THEN CASE
              WHEN source.published_change #>> '{geography,state}'='image_only' THEN 'Image-only source map'
              ELSE 'Verified source map' END
              WHEN source.entity_kind='PLACE_CONTEXT' THEN nullif(left(source.published_change #>> '{observation,sourceWording}',320),'')
              ELSE NULL::text END,
            NULL::jsonb,NULL::text,NULL::integer,NULL::float8,
            source.visibility,source.current_version,source.updated_at,
            CASE WHEN $1='' THEN 0::float8 ELSE GREATEST(
              similarity(unaccent(lower(source.canonical_name)),unaccent(lower($1))),
              word_similarity(unaccent(lower($1)),unaccent(lower(source.canonical_name))))::float8 END,
            'ROCKINGEST'::text,
            CASE WHEN asset.id IS NULL THEN NULL::jsonb ELSE jsonb_build_object(
              'assetId',asset.id,'objectKey',asset.object_key,'sha256',asset.sha256,
              'mimeType',asset.mime_type,'byteSize',asset.byte_size,'width',asset.width,'height',asset.height,
              'canonicalPixelSha256',asset.canonical_pixel_sha256,'pixelDecoderSha256',asset.pixel_decoder_sha256) END,
            CASE WHEN source.entity_kind='ACCESS_FEATURE' THEN (source.published_change->>'uncertaintyMeters')::float8 ELSE NULL::float8 END
          FROM visible_source_presentations source JOIN visible_place_paths place ON place.id=source.place_entity_id
          LEFT JOIN catalog.source_media_checkpoints checkpoint ON checkpoint.id=source.media_checkpoint_id
          LEFT JOIN catalog.media_assets asset ON asset.id=checkpoint.asset_id
          WHERE $1='' OR unaccent(source.canonical_name) ILIKE '%'||unaccent($1)||'%'
            OR word_similarity(unaccent(lower($1)),unaccent(lower(source.canonical_name)))>=0.3
          UNION ALL
          SELECT access.entity_id,'ACCESS_FEATURE'::text,NULL::text,coalesce(access.canonical_name,'Unnamed approach'),parent.id,
            parent.ancestor_ids||parent.id,
            parent.ancestors||jsonb_build_array(jsonb_build_object(
              'id',parent.id,'entityKind','PLACE','placeKind',parent.place_kind,'name',parent.name)),
            NULL::text,NULL::text,
            CASE access.feature_kind WHEN 'APPROACH' THEN round(access.distance_metres)::text||' m approach'
              WHEN 'PARKING' THEN CASE WHEN access.capacity IS NULL THEN 'Parking' ELSE 'Parking · '||access.capacity::text||' spaces' END
              ELSE nullif(left(btrim(access.notes),320),'') END,
            NULL::jsonb,NULL::text,NULL::integer,NULL::float8,
            entity.visibility::text,entity.current_version,entity.updated_at,
            CASE WHEN $1='' THEN 0::float8 ELSE GREATEST(
              similarity(unaccent(lower(access.canonical_name)),unaccent(lower($1))),
              word_similarity(unaccent(lower($1)),unaccent(lower(access.canonical_name))))::float8 END,
            'ROCKDEV'::text,NULL::jsonb,NULL::float8
          FROM catalog.rockdev_access_features access
          JOIN catalog.entities entity ON entity.id=access.entity_id
          JOIN LATERAL (SELECT coalesce(access.place_entity_id,
            (SELECT marker.place_entity_id FROM catalog.rockdev_access_features marker
              WHERE marker.entity_id=access.destination_entity_id AND marker.feature_kind='SECTOR_MARKER'),
            (SELECT place.entity_id FROM catalog.places place WHERE place.entity_id=access.destination_entity_id),
            (SELECT served.place_entity_id FROM catalog.rockdev_parking_served_places served
              WHERE served.parking_entity_id=access.entity_id ORDER BY served.sort_order LIMIT 1)) parent_id) binding ON true
          JOIN visible_place_paths parent ON parent.id=binding.parent_id
          WHERE entity.state='PUBLISHED' AND entity.visibility=ANY($10::catalog.visibility[])
            AND ($1='' OR unaccent(access.canonical_name) ILIKE '%'||unaccent($1)||'%'
              OR unaccent(coalesce(access.notes,'')) ILIKE '%'||unaccent($1)||'%'
              OR word_similarity(unaccent(lower($1)),unaccent(lower(access.canonical_name)))>=0.3)
        ), filtered AS (
          SELECT *
          FROM searchable
          WHERE ($2::text IS NULL OR entity_kind = $2)
            AND ($3::text IS NULL OR place_kind = $3)
            AND ($4::text IS NULL OR lower(grade_system) = lower($4))
            AND ($5::uuid IS NULL OR $5 = ANY(ancestor_ids))
            AND NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements($11::jsonb) filter(value)
              WHERE (searchable.entity_kind='ACCESS_FEATURE' OR filter.value->>'key' NOT IN('APPROACH_DISTANCE','APPROACH_STEEPNESS','APPROACH_SAFETY')) AND NOT EXISTS (
                SELECT 1 FROM catalog.entity_characteristics characteristic
                WHERE characteristic.entity_id=searchable.id AND characteristic.key=filter.value->>'key'
                  AND (NOT (filter.value ? 'acceptedStars') OR characteristic.payload->>'stars' IN
                    (SELECT jsonb_array_elements_text(filter.value->'acceptedStars')))
                  AND (filter.value->>'key'<>'HIGHBALL' OR NOT (filter.value ? 'minimumKnownHeightMetres')
                    OR (characteristic.payload ? 'heightMetres' AND (characteristic.payload->>'heightMetres')::float8 >=
                      (filter.value->>'minimumKnownHeightMetres')::float8))
                  AND (filter.value->>'key'<>'TIDE_DEPENDENT' OR NOT (filter.value ? 'usableAtHeightMetres')
                    OR (characteristic.payload ? 'maximumUsableHeightMetres'
                      AND (characteristic.payload->>'maximumUsableHeightMetres')::float8 >=
                        (filter.value->>'usableAtHeightMetres')::float8))
              )
            )
            AND ${sharedApproachPathFilterSql("$11","$10")}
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
               page.grade_value, page.summary, page.topo_media,
               page.route_type, page.pitch_number, page.length_metres, page.visibility,
               page.current_version, page.updated_at, page.rank,
               page.source_origin, page.source_media, page.source_uncertainty,
               coalesce((SELECT jsonb_agg(jsonb_build_object('key',characteristic.key,
                 'valueSchemaVersion',characteristic.value_schema_version,'resolution',characteristic.resolution,
                 'value',characteristic.payload) ORDER BY characteristic.key)
                 FROM catalog.entity_characteristics characteristic WHERE characteristic.entity_id=page.id),'[]'::jsonb) characteristics,
               (SELECT CASE access.feature_kind
                 WHEN 'PARKING' THEN jsonb_strip_nulls(jsonb_build_object('featureKind','PARKING','geometry',ST_AsGeoJSON(access.geometry)::jsonb,
                   'capacity',access.capacity,'servedPlaceIds',coalesce((SELECT jsonb_agg(served.place_entity_id ORDER BY served.sort_order)
                     FROM catalog.rockdev_parking_served_places served WHERE served.parking_entity_id=access.entity_id),'[]'::jsonb)))
                 WHEN 'SECTOR_MARKER' THEN jsonb_build_object('featureKind','SECTOR_MARKER','geometry',ST_AsGeoJSON(access.geometry)::jsonb,
                   'placeId',access.place_entity_id)
                 WHEN 'APPROACH' THEN jsonb_strip_nulls(jsonb_build_object('featureKind','APPROACH',
                   'geometry',ST_AsGeoJSON(access.geometry)::jsonb,'parkingId',access.parking_entity_id,
                   'destinationId',access.destination_entity_id,'direction',access.direction,
                   'distanceMetres',access.distance_metres,'estimatedMinutes',access.estimated_minutes)) END
                 FROM catalog.rockdev_access_features access WHERE access.entity_id=page.id) access_summary,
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
        JSON.stringify(input.characteristicFilters??[]),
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
        ...(row.route_type ? { routeType: row.route_type } : {}),
        ...(row.pitch_number ? { pitchNumber: row.pitch_number } : {}),
        ...(row.length_metres ? { lengthMetres: row.length_metres } : {}),
        name: row.name,
        ...(row.parent_id ? { parentId: row.parent_id } : {}),
        ancestors: CatalogBreadcrumbSchema.array().parse(row.ancestors),
        ...(row.grade_system ? { gradeSystem: row.grade_system } : {}),
        ...(row.grade_value ? { gradeValue: row.grade_value } : {}),
        characteristics:CatalogCharacteristicV3Schema.array().parse(row.characteristics),
        ...(row.summary ? { summary: row.summary } : {}),
        ...(row.topo_media
          ? { topoMedia: CatalogTopoMediaPresentationSchema.parse(row.topo_media) }
          : {}),
        ...(row.source_origin ? { sourceOrigin: row.source_origin } : {}),
        ...(row.source_media ? { sourceMedia: CatalogMediaPresentationAssetSchema.parse(row.source_media) } : {}),
        ...(row.source_uncertainty !== null ? { sourceUncertaintyMeters: row.source_uncertainty } : {}),
        ...(row.access_summary?{access:CatalogRockdevAccessSummaryV3Schema.parse(row.access_summary)}:{}),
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
  ): Promise<CatalogTreePage> {
    const result = await this.pool.query<{
      id: string | null;
      entity_kind: CatalogReadEntityKind;
      place_kind: CatalogTreeNode["placeKind"] | null;
      route_type: CatalogTreeNode["routeType"] | null;
      pitch_number: number | null;
      source_origin: "ROCKINGEST"|"ROCKDEV" | null;
      name: string;
      parent_id: string | null;
      grade_system: string | null;
      grade_value: string | null;
      characteristics:unknown;
      access_summary:unknown;
      visibility: CatalogTreeNode["visibility"];
      current_version: number;
      updated_at: Date | string;
      child_count: number;
      total_count: number;
    }>(
      `
        WITH RECURSIVE ${visiblePlacePathsSql("$4")}, ${visibleSourcePresentationsSql("$4")}, visible_routes AS (
          SELECT route.*, entity.visibility::text AS visibility,
                 entity.current_version, entity.updated_at
          FROM catalog.routes AS route
          JOIN catalog.entities AS entity ON entity.id = route.entity_id
          JOIN visible_place_paths AS place ON place.id = route.place_entity_id
          WHERE entity.state = 'PUBLISHED' AND entity.visibility = ANY($4::catalog.visibility[])
        ), core_nodes AS (
          SELECT id, 'PLACE'::text AS entity_kind, place_kind, name, parent_id,
                 NULL::text AS grade_system, NULL::text AS grade_value,
                 NULL::text AS route_type, NULL::integer AS pitch_number,
                 visibility, current_version, updated_at
          FROM visible_place_paths
          UNION ALL
          SELECT entity.id, 'PROBLEM'::text, NULL::text, problem.presentation_name,
                 problem.boulder_entity_id, problem.grade_system, problem.grade_value,
                 NULL::text, NULL::integer, entity.visibility::text,
                 entity.current_version, entity.updated_at
          FROM catalog.problems AS problem
          JOIN catalog.entities AS entity ON entity.id = problem.entity_id
          JOIN visible_place_paths AS boulder ON boulder.id = problem.boulder_entity_id
          WHERE entity.state = 'PUBLISHED' AND entity.visibility = ANY($4::catalog.visibility[])
          UNION ALL
          SELECT entity_id, 'ROUTE'::text, NULL::text, coalesce(nullif(canonical_name, ''), 'Unnamed route'), place_entity_id,
                 grade_system, grade_value, route_type, NULL::integer,
                 visibility, current_version, updated_at
          FROM visible_routes
          UNION ALL
          SELECT entity.id, 'PITCH'::text, NULL::text,
                 coalesce(pitch.canonical_name, 'Pitch ' || pitch.pitch_number::text),
                 pitch.route_entity_id, pitch.grade_system, pitch.grade_value,
                 NULL::text, pitch.pitch_number, entity.visibility::text,
                 entity.current_version, entity.updated_at
          FROM catalog.pitches AS pitch
          JOIN catalog.entities AS entity ON entity.id = pitch.entity_id
          JOIN visible_routes AS route ON route.entity_id = pitch.route_entity_id
          WHERE entity.state = 'PUBLISHED' AND entity.visibility = ANY($4::catalog.visibility[])
        ), visible_nodes AS (
          SELECT core.*,NULL::text AS source_origin FROM core_nodes core
          UNION ALL
          SELECT entity_id,entity_kind,NULL::text,canonical_name,place_entity_id,
            NULL::text,NULL::text,NULL::text,NULL::integer,visibility,current_version,updated_at,'ROCKINGEST'::text
          FROM visible_source_presentations
          UNION ALL
          SELECT access.entity_id,'ACCESS_FEATURE'::text,NULL::text,coalesce(access.canonical_name,'Unnamed approach'),binding.parent_id,
            NULL::text,NULL::text,NULL::text,NULL::integer,entity.visibility::text,entity.current_version,entity.updated_at,
            'ROCKDEV'::text
          FROM catalog.rockdev_access_features access
          JOIN catalog.entities entity ON entity.id=access.entity_id
          JOIN LATERAL (SELECT coalesce(access.place_entity_id,
            (SELECT marker.place_entity_id FROM catalog.rockdev_access_features marker
              WHERE marker.entity_id=access.destination_entity_id AND marker.feature_kind='SECTOR_MARKER'),
            (SELECT place.entity_id FROM catalog.places place WHERE place.entity_id=access.destination_entity_id),
            (SELECT served.place_entity_id FROM catalog.rockdev_parking_served_places served
              WHERE served.parking_entity_id=access.entity_id ORDER BY served.sort_order LIMIT 1)) parent_id) binding ON true
          JOIN visible_place_paths parent ON parent.id=binding.parent_id
          WHERE entity.state='PUBLISHED' AND entity.visibility=ANY($4::catalog.visibility[])
        ), children AS (
          SELECT * FROM visible_nodes
          WHERE parent_id IS NOT DISTINCT FROM $1::uuid
        ), ordered AS (
          SELECT children.*, row_number() OVER (ORDER BY
            CASE WHEN $2 = 'NAME' AND $3 = 'ASC' THEN lower(name) END ASC NULLS LAST,
            CASE WHEN $2 = 'NAME' AND $3 = 'DESC' THEN lower(name) END DESC NULLS LAST,
            CASE WHEN $2 = 'KIND' AND $3 = 'ASC'
              THEN concat_ws(':', entity_kind, place_kind, route_type) END ASC NULLS LAST,
            CASE WHEN $2 = 'KIND' AND $3 = 'DESC'
              THEN concat_ws(':', entity_kind, place_kind, route_type) END DESC NULLS LAST,
            CASE WHEN $2 = 'UPDATED' AND $3 = 'ASC' THEN updated_at END ASC NULLS LAST,
            CASE WHEN $2 = 'UPDATED' AND $3 = 'DESC' THEN updated_at END DESC NULLS LAST,
            lower(name), id
          ) AS position
          FROM children
        ), page AS (
          SELECT * FROM ordered ORDER BY position LIMIT $5 OFFSET $6
        )
        SELECT page.*,
               (SELECT count(*)::integer FROM visible_nodes AS child WHERE child.parent_id = page.id) AS child_count,
               (SELECT count(*)::integer FROM children) AS total_count,
               coalesce((SELECT jsonb_agg(jsonb_build_object('key',characteristic.key,
                 'valueSchemaVersion',characteristic.value_schema_version,'resolution',characteristic.resolution,
                 'value',characteristic.payload) ORDER BY characteristic.key)
                 FROM catalog.entity_characteristics characteristic WHERE characteristic.entity_id=page.id),'[]'::jsonb) characteristics,
               (SELECT CASE access.feature_kind
                 WHEN 'PARKING' THEN jsonb_strip_nulls(jsonb_build_object('featureKind','PARKING',
                   'geometry',ST_AsGeoJSON(access.geometry)::jsonb,'capacity',access.capacity,
                   'servedPlaceIds',coalesce((SELECT jsonb_agg(served.place_entity_id ORDER BY served.sort_order)
                     FROM catalog.rockdev_parking_served_places served WHERE served.parking_entity_id=access.entity_id),'[]'::jsonb)))
                 WHEN 'SECTOR_MARKER' THEN jsonb_build_object('featureKind','SECTOR_MARKER',
                   'geometry',ST_AsGeoJSON(access.geometry)::jsonb,'placeId',access.place_entity_id)
                 WHEN 'APPROACH' THEN jsonb_strip_nulls(jsonb_build_object('featureKind','APPROACH',
                   'geometry',ST_AsGeoJSON(access.geometry)::jsonb,'parkingId',access.parking_entity_id,
                   'destinationId',access.destination_entity_id,'direction',access.direction,
                   'distanceMetres',access.distance_metres,'estimatedMinutes',access.estimated_minutes)) END
                 FROM catalog.rockdev_access_features access WHERE access.entity_id=page.id) access_summary
        FROM (SELECT true) AS metadata LEFT JOIN page ON true
        ORDER BY page.position
      `,
      [input.parentId ?? null, input.sort, input.direction, visibilities, input.limit, input.offset],
    );
    return {
      parentId: input.parentId ?? null,
      total: result.rows[0]?.total_count ?? 0,
      limit: input.limit,
      offset: input.offset,
      nodes: result.rows.flatMap((row): CatalogTreeNode[] => row.id ? [{
        id: row.id,
        entityKind: row.entity_kind,
        ...(row.place_kind ? { placeKind: row.place_kind } : {}),
        ...(row.route_type ? { routeType: row.route_type } : {}),
        ...(row.pitch_number ? { pitchNumber: row.pitch_number } : {}),
        ...(row.source_origin ? { sourceOrigin: row.source_origin } : {}),
        name: row.name,
        ...(row.parent_id ? { parentId: row.parent_id } : {}),
        ...(row.grade_system ? { gradeSystem: row.grade_system } : {}),
        ...(row.grade_value ? { gradeValue: row.grade_value } : {}),
        characteristics:CatalogCharacteristicV3Schema.array().parse(row.characteristics),
        ...(row.access_summary?{access:CatalogRockdevAccessSummaryV3Schema.parse(row.access_summary)}:{}),
        visibility: row.visibility,
        version: row.current_version,
        updatedAt: new Date(row.updated_at).toISOString(),
        childCount: row.child_count,
      }] : []),
    };
  }
}
