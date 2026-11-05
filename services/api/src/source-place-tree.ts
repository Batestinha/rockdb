import {createHash} from 'node:crypto';
import {sourcePlaceTree,type SourceSubjectFacts} from '@topomare/rockexplorer/source-place-tree';
import type {DatabasePool} from './database.js';

const AUDIENCES=[['PUBLIC',['PUBLIC']],['MEMBERS',['PUBLIC','MEMBERS']]] as const;
const REBUILD_CHECK_MS=60_000;

/** Builds the one tree of places from sources and stores it when it changed. Safe to call at any time. */
export async function rebuildSourcePlaceTree(database:DatabasePool):Promise<boolean>{
  const client=await database.connect();
  try{
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('catalog:source-place-tree',0))");
    const trees=[] as {audience:string;tree:ReturnType<typeof sourcePlaceTree>}[];
    for(const [audience,visibilities] of AUDIENCES){
      // Each audience gets a tree of only what it may read, so a name or position never crosses over.
      const rows=(await client.query<{source_id:string;source_subject_id:string;subject_kind:string;field:string;sequence:string;value:unknown}>(
        `SELECT source_id,source_subject_id,subject_kind,field,sequence,fact->'value' AS value FROM catalog.current_reviewed_facts
         WHERE source_system='CLIMBING_INGEST' AND operation='upsert' AND visibility=ANY($1::catalog.visibility[])
           AND field IN('name','source_name','source_label','subject_relation','spatial_observation')`,[[...visibilities]])).rows;
      const subjects=new Map<string,SourceSubjectFacts & {facts:SourceSubjectFacts['facts'][number][]}>();
      for(const row of rows){
        const key=row.source_id+'|'+row.source_subject_id;
        if(!subjects.has(key))subjects.set(key,{sourceId:row.source_id,subjectId:row.source_subject_id,facts:[]});
        subjects.get(key)!.facts.push({sequence:Number(row.sequence),subjectKind:row.subject_kind,field:row.field,value:row.value});
      }
      trees.push({audience,tree:sourcePlaceTree([...subjects.values()])});
    }
    const digest=createHash('sha256').update(JSON.stringify(trees)).digest('hex');
    const current=(await client.query<{digest:string}>('SELECT digest FROM catalog.source_place_tree_state WHERE singleton')).rows[0];
    if(current?.digest===digest){await client.query('COMMIT');return false;}
    await client.query('DELETE FROM catalog.source_places');
    for(const {audience,tree} of trees)await client.query(`INSERT INTO catalog.source_places(audience,id,source_id,subject_id,kind,name,parent_id,position,footprint,boulder_count,subjects)
      SELECT $1,item.id,item."sourceId",item."subjectId",item.kind,item.name,item."parentId",item.position,item.footprint,item."boulderCount",item.subjects
      FROM jsonb_to_recordset($2::jsonb) AS item(id text,"sourceId" uuid,"subjectId" text,kind text,name text,"parentId" text,position jsonb,footprint jsonb,"boulderCount" integer,subjects jsonb)`,
      [audience,JSON.stringify(tree)]);
    await client.query(`INSERT INTO catalog.source_place_tree_state(singleton,digest,built_at) VALUES(true,$1,clock_timestamp())
      ON CONFLICT(singleton) DO UPDATE SET digest=excluded.digest,built_at=excluded.built_at`,[digest]);
    await client.query('COMMIT');
    return true;
  }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}
  finally{client.release();}
}

/** Builds now and keeps checking, so a delivery whose own rebuild failed still reaches the tree. */
export function startSourcePlaceTree(database:DatabasePool,onError:(error:unknown)=>void){
  let pending:Promise<unknown>|undefined;
  const run=()=>{if(!pending)pending=rebuildSourcePlaceTree(database).catch(onError).finally(()=>{pending=undefined;});return pending;};
  const timer=setInterval(run,REBUILD_CHECK_MS);timer.unref();
  return {ready:run(),stop:async()=>{clearInterval(timer);await pending;}};
}

/** What an application reads. Places other than the ones that hold boulders stay with their facts. */
export async function readSourcePlaces(database:DatabasePool){
  const state=(await database.query<{digest:string}>('SELECT digest FROM catalog.source_place_tree_state WHERE singleton')).rows[0];
  const places=(await database.query(`SELECT id,source_id "sourceId",subject_id "subjectId",kind,name,parent_id "parentId",position,footprint,boulder_count "boulderCount",subjects
    FROM catalog.source_places WHERE audience='MEMBERS' AND kind IN('region','area','sector','boulder') ORDER BY id`)).rows;
  return {schemaVersion:1,contract:'catalog.source-places.v1',digest:state?.digest??'',places};
}
