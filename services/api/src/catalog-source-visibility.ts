// Called only with fixed SQL parameter positions. Every presentation reference
// must be visible before search ranking, counting, or pagination can occur.
export function visibleSourcePresentationsSql(visibilityParameter: "$1" | "$4" | "$10"): string {
  return `visible_source_references AS (
    SELECT id FROM visible_place_paths
    UNION ALL SELECT p.entity_id FROM catalog.problems p JOIN visible_place_paths v ON v.id=p.boulder_entity_id
      JOIN catalog.entities e ON e.id=p.entity_id WHERE e.state='PUBLISHED' AND e.visibility=ANY(${visibilityParameter}::catalog.visibility[])
    UNION ALL SELECT r.entity_id FROM catalog.routes r JOIN visible_place_paths v ON v.id=r.place_entity_id
      JOIN catalog.entities e ON e.id=r.entity_id WHERE e.state='PUBLISHED' AND e.visibility=ANY(${visibilityParameter}::catalog.visibility[])
    UNION ALL SELECT p.entity_id FROM catalog.pitches p JOIN catalog.routes r ON r.entity_id=p.route_entity_id
      JOIN visible_place_paths v ON v.id=r.place_entity_id
      JOIN catalog.entities re ON re.id=r.entity_id AND re.state='PUBLISHED' AND re.visibility=ANY(${visibilityParameter}::catalog.visibility[])
      JOIN catalog.entities e ON e.id=p.entity_id WHERE e.state='PUBLISHED' AND e.visibility=ANY(${visibilityParameter}::catalog.visibility[])
    UNION ALL SELECT f.entity_id FROM catalog.access_features f JOIN visible_place_paths v ON v.id=f.place_entity_id
      JOIN catalog.entities e ON e.id=f.entity_id WHERE e.state='PUBLISHED' AND e.visibility='MEMBERS'
        AND e.visibility=ANY(${visibilityParameter}::catalog.visibility[])
  ), visible_source_presentations AS (
    SELECT p.*,e.kind::text AS entity_kind,e.visibility::text AS visibility,e.current_version,e.updated_at
    FROM catalog.source_presentations p JOIN catalog.entities e ON e.id=p.entity_id
    JOIN visible_place_paths place ON place.id=p.place_entity_id
    WHERE e.state='PUBLISHED' AND e.visibility='MEMBERS'
      AND e.visibility=ANY(${visibilityParameter}::catalog.visibility[])
      AND NOT EXISTS (
        SELECT 1 FROM catalog.source_presentation_references r
        WHERE r.entity_id=p.entity_id AND r.entity_version=e.current_version
          AND NOT EXISTS(SELECT 1 FROM visible_source_references target WHERE target.id=r.target_entity_id)
      )
  )`;
}
