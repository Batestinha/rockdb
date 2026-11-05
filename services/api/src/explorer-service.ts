import {ExplorerQueryV1Schema,ExplorerPageV1Schema,ExplorerItemV1Schema,ExplorerIdSchema} from '@topomare/rockdb-contracts';
import type {PoolClient} from 'pg';
import type {DatabasePool} from './database.js';
import {ProjectionError} from './rockdev-projection-service.js';
import {approachSectorArrival,clipLineAtArrival,lineMetres,type SectorPolygon} from '@topomare/rockexplorer/map/approach-clip';
import {sourceSubjectSql} from '@topomare/rockexplorer/source-subject';
import type {z} from 'zod';
type ExplorerItem=z.infer<typeof ExplorerItemV1Schema>;

// Visibility is applied to individual source claims before aggregation, spatial
// filtering, ranking and counts. Similar names/coordinates never establish identity.
const itemsSql=`WITH RECURSIVE visible_facts AS (
  SELECT * FROM catalog.current_reviewed_facts WHERE source_system='CLIMBING_INGEST'
    AND visibility=ANY($1::catalog.visibility[]) AND operation='upsert'
), subject_facts AS (
  SELECT source_system,source_id,source_subject_id,(array_agg(subject_kind ORDER BY sequence DESC))[1] subject_kind,max(sequence) revision,max(received_at) updated_at,
    -- Rockexplorer's rule, which Rockdev also follows: a person reads the name, so never an identifier.
    ${sourceSubjectSql.name} name,
    ${sourceSubjectSql.parentId} parent_id,
    coalesce(jsonb_object_agg(field,fact->'value'),'{}'::jsonb) details,
    ${sourceSubjectSql.position} geometry,
    ${sourceSubjectSql.footprint} extent,
    jsonb_agg(jsonb_build_object('revisionId',revision_id,'field',field,'value',fact->'value','citation',fact->'citation','derivation',fact->'derivation','visibility',visibility)) provenance
  FROM visible_facts GROUP BY source_system,source_id,source_subject_id
), sector_chain AS (
  SELECT source_id,source_subject_id,parent_id,0 hops FROM subject_facts WHERE subject_kind='sector' AND parent_id IS NOT NULL
  UNION ALL SELECT chain.source_id,chain.source_subject_id,up.parent_id,chain.hops+1 FROM sector_chain chain
  JOIN subject_facts up ON up.source_id=chain.source_id AND up.source_subject_id=chain.parent_id
  WHERE up.subject_kind='sector' AND up.parent_id IS NOT NULL AND chain.hops<8
), source_subjects AS (
  -- A sector never sits inside a sector, here or in Rockdev: it belongs to the area above it.
  SELECT subject.source_system,subject.source_id,subject.source_subject_id,subject.subject_kind,subject.revision,subject.updated_at,subject.name,
    coalesce((SELECT chain.parent_id FROM sector_chain chain WHERE chain.source_id=subject.source_id AND chain.source_subject_id=subject.source_subject_id
      ORDER BY chain.hops DESC LIMIT 1),subject.parent_id) parent_id,subject.details,subject.geometry,subject.extent,subject.provenance
  FROM subject_facts subject
), published AS (
  SELECT 'climbing_ingest:'||(body#>>'{details,sourceBinding,sourceId}')||':'||(body#>>'{details,sourceBinding,sourceSubjectId}') alias,
    min('rockdev:'||source_id||':'||id) canonical_id
  FROM catalog.rockdev_explorer_nodes
  WHERE body#>>'{details,sourceBinding,schemaVersion}'='1' AND body#>>'{details,sourceBinding,sourceSystem}'='CLIMBING_INGEST'
  GROUP BY body#>>'{details,sourceBinding,sourceId}',body#>>'{details,sourceBinding,sourceSubjectId}' HAVING count(*)=1
), same_region AS (
  -- Sources that name one region share it. This works anywhere, so it can't rely on Rockdev.
  -- Once Rockdev publishes the region, every source's areas sit under that one, whichever source it came from.
  SELECT 'climbing_ingest:'||source_id||':'||source_subject_id alias,lower(name) lower_name,
    coalesce((SELECT min('rockdev:'||node.source_id||':'||node.id) FROM catalog.rockdev_explorer_nodes node WHERE node.kind='REGION' AND lower(node.name)=lower(subject.name)),
      min('climbing_ingest:'||source_id||':'||source_subject_id) OVER (PARTITION BY lower(name))) canonical_id
  FROM source_subjects subject WHERE subject_kind='region'
), named_regions AS (
  -- The one place shown for a region a source names, so Rockdev's grouping never adds a second.
  SELECT DISTINCT region.lower_name,coalesce(first.canonical_id,region.canonical_id) id FROM same_region region LEFT JOIN published first ON first.alias=region.canonical_id
), identity_aliases AS (
  SELECT alias,canonical_id FROM published
  UNION ALL
  SELECT region.alias,coalesce(first.canonical_id,region.canonical_id) FROM same_region region LEFT JOIN published first ON first.alias=region.canonical_id
  WHERE region.alias<>region.canonical_id AND NOT EXISTS(SELECT 1 FROM published own WHERE own.alias=region.alias)
  UNION ALL
  -- Separate files of one guide state one area: show it once, under the first file.
  SELECT 'climbing_ingest:'||source_id||':'||source_subject_id,'climbing_ingest:'||same_as_source_id||':'||same_as_subject_id
  FROM catalog.source_area_places WHERE same_as_source_id IS NOT NULL
), raw_items AS (
  SELECT 'rockdev:'||n.source_id||':'||n.id id,
    CASE WHEN n.parent_id IS NOT NULL THEN 'rockdev:'||n.source_id||':'||n.parent_id END parent_id,n.kind,n.name,n.geometry,n.extent,
    n.body || jsonb_build_object('id','rockdev:'||n.source_id||':'||n.id,
      'parentId',CASE WHEN n.parent_id IS NOT NULL THEN 'rockdev:'||n.source_id||':'||n.parent_id END,
      'source','ROCKDEV','sourceId',n.source_id,'subjectId',n.id,
      'rootIds',(SELECT jsonb_agg('rockdev:'||n.source_id||':'||root) FROM unnest(n.root_ids) root),
      'provenance',n.body->'provenance'||jsonb_build_object('documents',coalesce((SELECT jsonb_build_array(jsonb_build_object('title',label.title,'kind',label.kind,'url',label.url,'edition',label.edition,'guide',label.guide)) FROM catalog.source_labels label WHERE label.source_id::text=n.body#>>'{details,sourceBinding,sourceId}'),'[]'::jsonb))||CASE WHEN source.provenance IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('sourceFacts',source.provenance) END) body
  FROM catalog.rockdev_explorer_nodes n
  LEFT JOIN source_subjects source ON n.body#>>'{details,sourceBinding,sourceSystem}'='CLIMBING_INGEST'
    AND n.body#>>'{details,sourceBinding,sourceId}'=source.source_id::text AND n.body#>>'{details,sourceBinding,sourceSubjectId}'=source.source_subject_id
  UNION ALL
  SELECT 'climbing_ingest:'||source_id||':'||source_subject_id,
    CASE WHEN parent_id IS NOT NULL THEN coalesce((SELECT canonical_id FROM identity_aliases WHERE alias='climbing_ingest:'||source_id||':'||parent_id),'climbing_ingest:'||source_id||':'||parent_id)
      ELSE (SELECT coalesce((SELECT named.id FROM named_regions named WHERE named.lower_name=lower(place.region_name)),'rockdev:'||place.rockdev_source_id||':'||place.region_id) FROM catalog.source_area_places place
            WHERE place.source_id=source.source_id AND place.source_subject_id=source.source_subject_id AND place.region_id IS NOT NULL) END,upper(subject_kind),name,
    CASE WHEN geometry IS NOT NULL THEN ST_SetSRID(ST_GeomFromGeoJSON(geometry::text),4326) END,
    CASE WHEN extent IS NOT NULL THEN ST_SetSRID(ST_GeomFromGeoJSON(extent::text),4326) END,
    jsonb_build_object('id','climbing_ingest:'||source_id||':'||source_subject_id,
      'parentId',CASE WHEN parent_id IS NOT NULL THEN coalesce((SELECT canonical_id FROM identity_aliases WHERE alias='climbing_ingest:'||source_id||':'||parent_id),'climbing_ingest:'||source_id||':'||parent_id)
      ELSE (SELECT coalesce((SELECT named.id FROM named_regions named WHERE named.lower_name=lower(place.region_name)),'rockdev:'||place.rockdev_source_id||':'||place.region_id) FROM catalog.source_area_places place
            WHERE place.source_id=source.source_id AND place.source_subject_id=source.source_subject_id AND place.region_id IS NOT NULL) END,
      'source','CLIMBING_INGEST','sourceId',source_id,'subjectId',source_subject_id,'kind',upper(subject_kind),'name',name,
      'description',coalesce(details->>'description',''),'context',false,'geometry',geometry,'extent',extent,
      'revision',revision,'updatedAt',updated_at,'details',details,'media','[]'::jsonb,'rootIds','[]'::jsonb,'provenance',jsonb_build_object('facts',provenance,'documents',coalesce((SELECT jsonb_build_array(jsonb_build_object('title',label.title,'kind',label.kind,'url',label.url,'edition',label.edition,'guide',label.guide)) FROM catalog.source_labels label WHERE label.source_id::text=source.source_id::text),'[]'::jsonb)))
  FROM source_subjects source WHERE NOT EXISTS(SELECT 1 FROM identity_aliases WHERE alias='climbing_ingest:'||source.source_id||':'||source.source_subject_id)
  UNION ALL
  -- A region Rockdev has not published on its own, shown only as the parent of source areas.
  SELECT DISTINCT ON(place.rockdev_source_id,place.region_id) 'rockdev:'||place.rockdev_source_id||':'||place.region_id,NULL,'REGION',place.region_name,place.region_geometry,place.region_extent,
    jsonb_build_object('id','rockdev:'||place.rockdev_source_id||':'||place.region_id,'parentId',NULL,'source','ROCKDEV','sourceId',place.rockdev_source_id,'subjectId',place.region_id,
      'kind','REGION','name',place.region_name,'description','','context',true,'geometry',ST_AsGeoJSON(place.region_geometry)::jsonb,'extent',ST_AsGeoJSON(place.region_extent)::jsonb,
      'revision',0,'updatedAt',place.updated_at,'details','{}'::jsonb,'media','[]'::jsonb,'rootIds','[]'::jsonb,'provenance',jsonb_build_object('source','ROCKDEV_GROUPING'))
  FROM catalog.source_area_places place WHERE place.region_id IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM catalog.rockdev_explorer_nodes node WHERE node.source_id=place.rockdev_source_id AND node.id=place.region_id)
    AND NOT EXISTS(SELECT 1 FROM named_regions named WHERE named.lower_name=lower(place.region_name))
    -- Only for readers who can see an area inside it; otherwise it would be an empty region.
    AND EXISTS(SELECT 1 FROM visible_facts fact WHERE fact.source_id=place.source_id AND fact.source_subject_id=place.source_subject_id)
), problem_parents AS (SELECT DISTINCT parent_id FROM raw_items WHERE kind='PROBLEM' AND parent_id IS NOT NULL),
-- A place from a source sits at the centre of the boulders inside it and is drawn around them, as in Rockdev.
boulders_within(place,geometry,hops) AS (
  SELECT parent_id,geometry,0 FROM raw_items WHERE kind='BOULDER' AND parent_id IS NOT NULL AND geometry IS NOT NULL AND ST_GeometryType(geometry)='ST_Point'
  UNION ALL SELECT up.parent_id,within.geometry,within.hops+1 FROM boulders_within within JOIN raw_items up ON up.id=within.place
  WHERE up.parent_id IS NOT NULL AND within.hops<8
), centres AS (SELECT place,ST_Centroid(ST_Collect(geometry)) centre,
    ST_Buffer(ST_ConvexHull(ST_Collect(geometry))::geography,2)::geometry shape FROM boulders_within GROUP BY place),
items AS (SELECT i.id,i.parent_id,i.kind,i.name,coalesce(c.centre,i.geometry) geometry,coalesce(c.shape,i.extent) extent,
  i.body||jsonb_build_object('hasProblems',p.parent_id IS NOT NULL)
    ||CASE WHEN c.centre IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('geometry',ST_AsGeoJSON(c.centre)::jsonb,'extent',ST_AsGeoJSON(c.shape)::jsonb) END
    -- The community displayed grade replaces the shown grade everywhere; the
    -- delivered grade stays recorded and visible as officialGradeValue.
    ||CASE WHEN g.grade IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('details',coalesce(i.body->'details','{}'::jsonb)
      ||jsonb_build_object('gradeValue',g.grade,'officialGradeValue',coalesce(i.body#>>'{details,gradeValue}',i.body#>>'{details,grade}'),
        'gradeSource',g.source,'communityVotes',g.vote_count)
      ||CASE WHEN jsonb_typeof(i.body#>'{details,grade}')='string' THEN jsonb_build_object('grade',g.grade) ELSE '{}'::jsonb END) END body
  FROM raw_items i LEFT JOIN problem_parents p ON p.parent_id=i.id
  LEFT JOIN centres c ON c.place=i.id AND i.kind IN('REGION','AREA','SECTOR')
  LEFT JOIN community.displayed_grades g ON g.climb_id=i.id AND g.source IN('CONSENSUS','LOCKED') AND g.grade IS NOT NULL)
`;
// Only picked list/detail records traverse ancestry. Map reads do not pay for
// paths, and inaccessible ancestors never enter the authorized items relation.
const browseContextSql=(filterEmptyBoulders=false)=>`, ancestor_paths AS (
  SELECT id start_id,id,parent_id,ARRAY[id] visited,
    jsonb_build_array(jsonb_build_object('id',id,'name',name,'kind',kind)) path FROM picked
  UNION ALL SELECT w.start_id,p.id,p.parent_id,w.visited||p.id,
    jsonb_build_array(jsonb_build_object('id',p.id,'name',p.name,'kind',p.kind))||w.path
  FROM ancestor_paths w JOIN items p ON p.id=w.parent_id
  WHERE NOT p.id=ANY(w.visited) AND cardinality(w.visited)<35
), browse_paths AS (
  SELECT DISTINCT ON(start_id) start_id,path FROM ancestor_paths ORDER BY start_id,cardinality(visited) DESC
), browse_parents AS (SELECT DISTINCT parent_id FROM items WHERE parent_id IS NOT NULL
  ${filterEmptyBoulders?"AND (NOT $16::boolean OR kind<>'BOULDER' OR body->>'hasProblems'='true')":''})`;
// Every place is on the map at once, and selecting one loads its details. Fact-by-fact evidence
// took 53 of 58 MB for 2,246 places, over the 32 MB a page accepts, so the map showed nothing.
const mapBody=`body #- '{provenance,facts}' #- '{provenance,sourceFacts}'
  #- '{details,spatial_observation}' #- '{details,map_position}' #- '{details,subject_relation}'`;
const browseBody=`body||jsonb_build_object('path',(SELECT path FROM browse_paths WHERE start_id=picked.id),
  'hasChildren',EXISTS(SELECT 1 FROM browse_parents WHERE parent_id=picked.id))`;
export class ExplorerService {
  constructor(private readonly pool:DatabasePool){}
  /** Bounding boxes of every mapped place, for warming shared imagery. Bounds only; no names or details. */
  /** Approaches keep their authored line; readers see it stop where it first reaches its owning sector's
   * current footprint, so republished sector borders move the arrival without republishing the approach. */
  private async clipApproaches(items:ExplorerItem[]):Promise<ExplorerItem[]>{
    const sectorIds=(item:ExplorerItem)=>(Array.isArray(item.details.sectors)?item.details.sectors:[]).filter((id):id is string=>typeof id==='string');
    const approaches=items.filter(item=>item.kind==='APPROACH'&&item.source==='ROCKDEV'&&item.geometry?.type==='LineString'&&sectorIds(item).length);
    if(!approaches.length)return items;
    const footprints=new Map<string,SectorPolygon>((await this.pool.query<{key:string;footprint:SectorPolygon}>(
      `SELECT source_id||':'||id key,ST_AsGeoJSON(CASE WHEN GeometryType(extent)='POLYGON' THEN extent ELSE ST_GeometryN(extent,1) END,15)::jsonb footprint
       FROM catalog.rockdev_explorer_nodes WHERE kind='SECTOR' AND (GeometryType(extent)='POLYGON' OR GeometryType(extent)='MULTIPOLYGON' AND ST_NumGeometries(extent)=1)
         AND source_id||':'||id=ANY($1::text[])`,
      [[...new Set(approaches.flatMap(item=>sectorIds(item).map(id=>`${item.sourceId}:${id}`)))]])).rows.map(row=>[row.key,row.footprint]));
    return items.map(item=>{
      if(!approaches.includes(item))return item;
      const line=(item.geometry as {coordinates:[number,number][]}).coordinates;
      // A shared path is drawn until it has reached every owning sector it reaches.
      const arrival=sectorIds(item).map(id=>footprints.get(`${item.sourceId}:${id}`)).flatMap(polygon=>polygon?[approachSectorArrival(polygon,line)]:[])
        .flatMap(value=>value?[value]:[]).sort((a,b)=>b.edge+b.fraction-(a.edge+a.fraction))[0];
      if(!arrival)return item;
      const clipped=clipLineAtArrival(line,arrival.coordinate);if(!clipped.reached||clipped.coordinates.length<2)return item;
      const ranges=(Array.isArray(item.details.connectorRanges)?item.details.connectorRanges:[]).flatMap((range):[number,number][]=>
        Array.isArray(range)&&typeof range[0]==='number'&&typeof range[1]==='number'&&range[0]<clipped.lastVertex?[[range[0],Math.min(range[1],clipped.lastVertex)]]:[]);
      return ExplorerItemV1Schema.parse({...item,geometry:{type:'LineString',coordinates:clipped.coordinates},
        details:{...item.details,arrival:arrival.coordinate,distanceMetres:lineMetres(clipped.coordinates),
          ...(Array.isArray(item.details.connectorRanges)?{connectorRanges:ranges}:{})}});
    });
  }
  async imageryExtents(){
    const result=await this.pool.query<{kind:string;west:number;south:number;east:number;north:number}>(`${itemsSql}
      SELECT kind,ST_XMin(g) west,ST_YMin(g) south,ST_XMax(g) east,ST_YMax(g) north
      FROM (SELECT kind,coalesce(extent,geometry) g FROM items WHERE kind<>'PROBLEM') placed WHERE g IS NOT NULL`,[['PRIVATE','MEMBERS','PUBLIC']]);
    return result.rows.map(r=>({kind:r.kind,west:Number(r.west),south:Number(r.south),east:Number(r.east),north:Number(r.north)}));
  }
  async page(raw:unknown,visibilities:string[],context=false,forMap=false){
    const q=ExplorerQueryV1Schema.parse(raw),bounds=q.bounds?.split(',').map(Number);
    const result=await this.pool.query(`${itemsSql}, descendants AS (
      SELECT id,ARRAY[id] path FROM items WHERE id=coalesce((SELECT canonical_id FROM identity_aliases WHERE alias=$7),$7) UNION ALL
      SELECT i.id,d.path||i.id FROM items i JOIN descendants d ON i.parent_id=d.id WHERE NOT i.id=ANY(d.path) AND cardinality(d.path)<35
    ), filtered AS (SELECT * FROM items WHERE
      ($2='' OR strpos(lower(name||' '||coalesce(body->>'description','')),lower($2))>0)
      AND ($3::text IS NULL OR (body->>'source'=$3 OR $3='CLIMBING_INGEST' AND body#>'{provenance,sourceFacts}' IS NOT NULL)) AND ($4::text IS NULL OR kind=$4)
      AND ($5='FLAT' OR (parent_id IS NOT DISTINCT FROM coalesce((SELECT canonical_id FROM identity_aliases WHERE alias=$6),$6::text) AND ($6::text IS NOT NULL OR kind NOT IN('PARKING','APPROACH'))))
      AND (NOT $16::boolean OR kind<>'BOULDER' OR body->>'hasProblems'='true')
      AND ($7::text IS NULL OR id IN(SELECT id FROM descendants))
      AND ($15::text IS NULL OR parent_id=$15 OR kind IN('PARKING','APPROACH') AND EXISTS(
        SELECT 1 FROM items owner,LATERAL jsonb_array_elements_text(owner.body->'rootIds') root
        WHERE owner.id=$15 AND items.body->'rootIds' ? root))
      AND ($8::float8 IS NULL OR ST_Intersects(coalesce(extent,geometry),CASE WHEN $8<=$10 THEN ST_MakeEnvelope($8,$9,$10,$11,4326) ELSE ST_Collect(ST_MakeEnvelope($8,$9,180,$11,4326),ST_MakeEnvelope(-180,$9,$10,$11,4326)) END))
    ), picked AS (SELECT * FROM filtered ORDER BY CASE WHEN $12='UPDATED' THEN body->>'updatedAt' END DESC, CASE WHEN $12='GRADE' THEN coalesce(body#>>'{details,grade}',body#>>'{details,gradeValue}') END ASC NULLS LAST,
      lower(name) COLLATE "C",id COLLATE "C" LIMIT $13 OFFSET $14)${context?browseContextSql(true):''}
    SELECT (SELECT count(*)::int FROM filtered) total,(SELECT count(*)::int FROM filtered WHERE geometry IS NULL) unlocated,
      coalesce((SELECT jsonb_agg(${context?browseBody:forMap?mapBody:'body'} ORDER BY CASE WHEN $12='UPDATED' THEN body->>'updatedAt' END DESC, CASE WHEN $12='GRADE' THEN coalesce(body#>>'{details,grade}',body#>>'{details,gradeValue}') END ASC NULLS LAST,lower(name) COLLATE "C",id COLLATE "C") FROM picked),'[]'::jsonb) items,
      concat(coalesce((SELECT sha256 FROM catalog.rockdev_projection_head WHERE singleton),''),':',coalesce((SELECT max(sequence) FROM visible_facts),0)) revision`,
      [visibilities,q.q,q.source??null,q.kind??null,q.mode,q.parent??null,q.within??null,...(bounds??[null,null,null,null]),q.sort,q.limit,q.offset,q.related??null,q.hideEmptyBoulders]);
    const page=ExplorerPageV1Schema.parse({schemaVersion:1,contract:'rockdb.explorer-page.v1',...result.rows[0],limit:q.limit,offset:q.offset});
    return {...page,items:await this.clipApproaches(page.items)};
  }
  async detail(raw:unknown,visibilities:string[]){
    const id=ExplorerIdSchema.parse(raw),result=await this.pool.query(`${itemsSql}, picked AS (SELECT * FROM items WHERE id=coalesce((SELECT canonical_id FROM identity_aliases WHERE alias=$2),$2))${browseContextSql()} SELECT ${browseBody} body FROM picked`,[visibilities,id]);
    if(!result.rows[0])throw new ProjectionError('place_unavailable',404);
    return (await this.clipApproaches([ExplorerItemV1Schema.parse(result.rows[0].body)]))[0]!;
  }
  /** Maps each requested identity (canonical or source alias) to its visible canonical id. Absent = withdrawn or not visible. */
  async resolveVisible(ids:string[],visibilities:string[]):Promise<Map<string,string>>{
    return new Map([...(await this.resolveVisibleDetails(ids,visibilities))].map(([id,v])=>[id,v.canonical]));
  }
  /** As resolveVisible, with the displayed grade, grade system and kind of each climb. */
  async resolveVisibleDetails(ids:string[],visibilities:string[]):Promise<Map<string,{canonical:string;grade:string|null;gradeSystem:string|null;kind:string}>>{
    if(!ids.length)return new Map();
    const rows=(await this.pool.query(`${itemsSql}, wanted AS (SELECT w id,coalesce((SELECT canonical_id FROM identity_aliases WHERE alias=w),w) canonical FROM unnest($2::text[]) w)
      SELECT wanted.id,wanted.canonical,items.kind,coalesce(items.body#>>'{details,gradeValue}',CASE WHEN jsonb_typeof(items.body#>'{details,grade}')='string' THEN items.body#>>'{details,grade}' END) grade,
        items.body#>>'{details,gradeSystem}' grade_system FROM wanted JOIN items ON items.id=wanted.canonical`,[visibilities,ids])).rows;
    return new Map(rows.map(r=>[r.id as string,{canonical:r.canonical as string,grade:r.grade??null,gradeSystem:r.grade_system??null,kind:r.kind as string}]));
  }
  /** Caller owns a repeatable-read transaction. A cursor bounds each database response. */
  async *collectionItems(client:PoolClient,ids:string[],visibilities:string[]){
    await client.query(`DECLARE collection_snapshot NO SCROLL CURSOR FOR ${itemsSql}, descendants AS (
      SELECT id,ARRAY[id] visited FROM items WHERE id=ANY($2::text[])
      UNION ALL SELECT i.id,d.visited||i.id FROM items i JOIN descendants d ON i.parent_id=d.id
      WHERE NOT i.id=ANY(d.visited) AND cardinality(d.visited)<35
    ), ancestors AS (
      SELECT i.id,i.parent_id,ARRAY[i.id] visited FROM items i WHERE i.id IN(SELECT id FROM descendants)
      UNION ALL SELECT i.id,i.parent_id,a.visited||i.id FROM items i JOIN ancestors a ON i.id=a.parent_id
      WHERE NOT i.id=ANY(a.visited) AND cardinality(a.visited)<35
    ), owners AS (SELECT DISTINCT id FROM ancestors), routes AS (
      SELECT i.* FROM items i WHERE i.kind='APPROACH' AND (i.parent_id IN(SELECT id FROM owners) OR EXISTS(
        SELECT 1 FROM jsonb_array_elements_text(coalesce(i.body#>'{details,sectors}','[]'::jsonb)) sector
        WHERE ('rockdev:'||(i.body->>'sourceId')||':'||sector) IN(SELECT id FROM owners)))
    ), scoped AS (SELECT id FROM owners UNION SELECT id FROM routes UNION
      SELECT 'rockdev:'||(body->>'sourceId')||':'||(body#>>'{details,parkingId}') FROM routes UNION
      SELECT i.id FROM items i WHERE i.kind='PARKING' AND (i.parent_id IN(SELECT id FROM owners) OR EXISTS(
        SELECT 1 FROM jsonb_array_elements_text(coalesce(i.body#>'{details,places}','[]'::jsonb)) place
        WHERE ('rockdev:'||(i.body->>'sourceId')||':'||place) IN(SELECT id FROM owners))))
    SELECT body FROM items WHERE id IN(SELECT id FROM scoped) ORDER BY id COLLATE "C"`,[visibilities,ids]);
    try{while(true){const page=await client.query("FETCH FORWARD 250 FROM collection_snapshot");if(!page.rows.length)break;yield await this.clipApproaches(page.rows.map(row=>ExplorerItemV1Schema.parse(row.body)));}}
    finally{await client.query("CLOSE collection_snapshot");}
  }
  async snapshot(raw:unknown,visibilities:string[]){
    const client=await this.pool.connect();
    try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query("SET LOCAL statement_timeout='30s'");
      const service=new ExplorerService({query:client.query.bind(client)} as DatabasePool);
      const result=await service.snapshotContent(raw,visibilities);
      if(Buffer.byteLength(JSON.stringify(result))>30*1024*1024)throw new ProjectionError('Choose a smaller area for offline download',413);
      await client.query('COMMIT');return result;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }
  private async snapshotContent(raw:unknown,visibilities:string[]){
    const {limit:_limit,offset:_offset,mode:_mode,...query}=ExplorerQueryV1Schema.parse(raw);
    const page=await this.page({...query,hideEmptyBoulders:false,mode:'FLAT',limit:5000},visibilities);
    if(page.total>5000)throw new ProjectionError('Choose a smaller area for offline download',413);
    // Traverse parents and root-owned access context outside the selected bounds.
    const selected=new Map(page.items.map(i=>[i.id,i]));
    const pending=[...selected.values()];
    while(pending.length){const n=pending.pop()!;
      if(n.parentId&&!selected.has(n.parentId)){try{const parent=await this.detail(n.parentId,visibilities);selected.set(parent.id,parent);pending.push(parent);}catch(error){if(!(error instanceof ProjectionError&&error.statusCode===404))throw error;}}
    }
    const sources=[...selected.values()].filter(i=>i.source==='ROCKDEV');
    if(sources.length){const access=await this.pool.query(`${itemsSql} SELECT body FROM items WHERE kind IN('PARKING','APPROACH') AND
      EXISTS(SELECT 1 FROM jsonb_array_elements_text(body->'rootIds') root WHERE root=ANY($2::text[]))`,[visibilities,[...new Set(sources.flatMap(i=>[i.id,...i.rootIds]))]]);
      for(const n of await this.clipApproaches(access.rows.map(row=>ExplorerItemV1Schema.parse(row.body))))selected.set(n.id,n);}
    return {schemaVersion:1,contract:'rockdb.offline-manifest.v1',revision:page.revision,createdAt:new Date().toISOString(),items:[...selected.values()],coverage:query};
  }
}
