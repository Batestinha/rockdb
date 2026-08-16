import type { CatalogSearchResult, CatalogTreeNode } from "@topomare/contracts";
import type { DatabasePool } from "./database.js";

export class CatalogReadService {
  constructor(private readonly pool: DatabasePool) {}

  async search(input: { query: string; limit: number }): Promise<CatalogSearchResult[]> {
    const query = input.query.trim();
    const result = await this.pool.query<{
      id: string;
      entity_kind: "PLACE" | "PROBLEM";
      place_kind: CatalogSearchResult["placeKind"] | null;
      name: string;
      parent_id: string | null;
      visibility: CatalogSearchResult["visibility"];
      current_version: number;
      rank: number;
    }>(
      `
        WITH searchable AS (
          SELECT entities.id,
                 'PLACE'::text AS entity_kind,
                 places.place_kind::text AS place_kind,
                 places.canonical_name AS name,
                 places.parent_entity_id AS parent_id,
                 entities.visibility::text AS visibility,
                 entities.current_version,
                 CASE WHEN $1 = '' THEN 0
                      ELSE GREATEST(
                        similarity(places.canonical_name, $1),
                        similarity(array_to_string(places.aliases, ' '), $1)
                      )
                 END AS rank
          FROM catalog.entities AS entities
          JOIN catalog.places AS places ON places.entity_id = entities.id
          WHERE entities.state = 'PUBLISHED'
            AND entities.visibility IN ('PUBLIC', 'MEMBERS')
            AND (
              $1 = ''
              OR places.canonical_name % $1
              OR array_to_string(places.aliases, ' ') % $1
              OR places.canonical_name ILIKE '%' || $1 || '%'
            )

          UNION ALL

          SELECT entities.id,
                 'PROBLEM'::text AS entity_kind,
                 NULL::text AS place_kind,
                 problems.canonical_name AS name,
                 problems.boulder_entity_id AS parent_id,
                 entities.visibility::text AS visibility,
                 entities.current_version,
                 CASE WHEN $1 = '' THEN 0
                      ELSE GREATEST(
                        similarity(problems.canonical_name, $1),
                        ts_rank(problems.search_document, plainto_tsquery('simple', $1))
                      )
                 END AS rank
          FROM catalog.entities AS entities
          JOIN catalog.problems AS problems ON problems.entity_id = entities.id
          WHERE entities.state = 'PUBLISHED'
            AND entities.visibility IN ('PUBLIC', 'MEMBERS')
            AND (
              $1 = ''
              OR problems.canonical_name % $1
              OR problems.search_document @@ plainto_tsquery('simple', $1)
              OR problems.canonical_name ILIKE '%' || $1 || '%'
            )
        )
        SELECT id, entity_kind, place_kind, name, parent_id,
               visibility, current_version, rank
        FROM searchable
        ORDER BY rank DESC, name, id
        LIMIT $2
      `,
      [query, input.limit],
    );

    return result.rows.map((row) => ({
      id: row.id,
      entityKind: row.entity_kind,
      ...(row.place_kind ? { placeKind: row.place_kind } : {}),
      name: row.name,
      ...(row.parent_id ? { parentId: row.parent_id } : {}),
      visibility: row.visibility,
      version: row.current_version,
      rank: row.rank,
    }));
  }

  async tree(parentId?: string): Promise<CatalogTreeNode[]> {
    const result = await this.pool.query<{
      id: string;
      place_kind: CatalogTreeNode["placeKind"];
      name: string;
      parent_id: string | null;
      visibility: CatalogTreeNode["visibility"];
      current_version: number;
      has_children: boolean;
    }>(
      `
        SELECT entities.id,
               places.place_kind::text AS place_kind,
               places.canonical_name AS name,
               places.parent_entity_id AS parent_id,
               entities.visibility::text AS visibility,
               entities.current_version,
               EXISTS (
                 SELECT 1
                 FROM catalog.places AS child_places
                 JOIN catalog.entities AS child_entities ON child_entities.id = child_places.entity_id
                 WHERE child_places.parent_entity_id = places.entity_id
                   AND child_entities.state = 'PUBLISHED'
                   AND child_entities.visibility IN ('PUBLIC', 'MEMBERS')
               ) AS has_children
        FROM catalog.places AS places
        JOIN catalog.entities AS entities ON entities.id = places.entity_id
        WHERE entities.state = 'PUBLISHED'
          AND entities.visibility IN ('PUBLIC', 'MEMBERS')
          AND (($1::uuid IS NULL AND places.parent_entity_id IS NULL) OR places.parent_entity_id = $1)
        ORDER BY places.canonical_name, entities.id
      `,
      [parentId ?? null],
    );

    return result.rows.map((row) => ({
      id: row.id,
      placeKind: row.place_kind,
      name: row.name,
      ...(row.parent_id ? { parentId: row.parent_id } : {}),
      visibility: row.visibility,
      version: row.current_version,
      hasChildren: row.has_children,
    }));
  }
}
