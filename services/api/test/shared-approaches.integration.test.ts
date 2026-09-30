import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg,{type PoolClient} from 'pg';
import {describe,expect,it} from 'vitest';
import {CatalogProposalEnvelopeV5Schema,CatalogCapabilitiesV5Schema,CHARACTERISTIC_REGISTRY_CONTRACT,
  CHARACTERISTIC_REGISTRY_VERSION,CHARACTERISTIC_REGISTRY_SHA256,approachLength,type CatalogProposalEnvelopeV5} from '@topomare/rockdb-contracts';
import {createServer} from '../src/server.js';
import type {DatabasePool} from '../src/database.js';
const file=process.env.ROCKDB_SHARED_TEST_DATABASE_FILE;
describe.skipIf(!file)('Catalog v5 shared approach publication against isolated PostGIS',()=>{
  it('requires human review and preserves one approach, shared branches, component history and independent ranks',async()=>{
    const url=new URL((await readFile(file!,'utf8')).trim());
    if(url.hostname!=='127.0.0.1'||url.port!=='55507'||url.pathname!=='/rockdb_test')throw Error('Dedicated disposable RockDB database required');
    const raw=new pg.Pool({connectionString:url.toString(),max:1}),client=await raw.connect();let serial=0;
    const savepoints:string[]=[];
    const query=async(sql:string,values?:unknown[])=>{
      if(/^BEGIN(?:\s|$)/u.test(sql)){const name=`shared_test_${++serial}`;savepoints.push(name);return client.query(`SAVEPOINT ${name}`);}
      if(sql==='COMMIT')return client.query(`RELEASE SAVEPOINT ${savepoints.pop()!}`);
      if(sql==='ROLLBACK')return client.query(`ROLLBACK TO SAVEPOINT ${savepoints.pop()!}`);
      return client.query(sql,values);
    };
    const scoped={query,release:()=>undefined} as unknown as PoolClient;
    const pool={query:client.query.bind(client),connect:async()=>scoped} as unknown as DatabasePool;
    const actor=randomUUID(),headers={cookie:'topomare-session=synthetic-shared-test',host:'catalog.example.invalid',origin:'https://catalog.example.invalid','x-topomare-csrf':'synthetic-csrf'};
    const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:async()=>({actor:{topomareUserId:actor,
      displayName:'Synthetic curator',credentialKind:'BROWSER_SESSION',providerDecisionId:randomUUID(),providerDecisionSha256:createHash('sha256').update(randomUUID()).digest('hex')},catalogVisibilities:['MEMBERS','PUBLIC'],
      scope:{resourceType:'catalog.proposal',allowAll:true,allowedResourceIds:[],deniedResourceIds:[]}})},
      rockdevEvidence:{load:async()=>{throw Error('Approach-only proposals need no unrelated topo draft');}},
      catalogMediaObjectImporter:{copy:async()=>{throw Error('Approach-only proposals copy no drawing media');}}});
    const post=async(path:string,payload:unknown,status:number)=>{const response=await server.inject({method:'POST',url:path,headers,payload:payload as Record<string,unknown>});
      expect(response.statusCode,response.body).toBe(status);return response.json();};
    const ref=(localRef:string)=>({kind:'SOURCE' as const,localRef}),canonical=(catalogEntityId:string)=>({kind:'CATALOG' as const,catalogEntityId,catalogVersion:1});
    const start:[number,number]=[-9,38],fork:[number,number]=[-8.999,38],a:[number,number]=[-8.998,38.001],b:[number,number]=[-8.998,37.999];
    const approachId=randomUUID(),trunk=randomUUID(),branchA=randomUUID(),branchB=randomUUID(),pathA=randomUUID(),pathB=randomUUID();
    const envelope=():CatalogProposalEnvelopeV5=>CatalogProposalEnvelopeV5Schema.parse({schemaVersion:5,contract:'topomare.rockdb.catalog-proposal.v5',
      characteristicRegistry:{contract:CHARACTERISTIC_REGISTRY_CONTRACT,version:CHARACTERISTIC_REGISTRY_VERSION,sha256:CHARACTERISTIC_REGISTRY_SHA256},
      sourceSystem:'ROCKDEV',sourceRecordId:`fixture:${approachId}`,sourceVersion:'1',idempotencyKey:randomUUID(),submittedByUserId:actor,
      changes:[...['sector-a','sector-b'].map(localRef=>({entityKind:'PLACE',placeKind:'SECTOR',localRef,visibility:'MEMBERS',name:localRef,aliases:[],characteristics:[]})),
        {entityKind:'ACCESS_FEATURE',featureKind:'PARKING',localRef:'parking',name:'Parking',visibility:'MEMBERS',geometry:{type:'Point',coordinates:start},servedPlaces:[ref('sector-a'),ref('sector-b')],provenance:{source:'MANUAL'},characteristics:[]},
        ...[['entry-a','sector-a',a],['entry-b','sector-b',b]].map(([localRef,sector,coordinates])=>({entityKind:'ACCESS_FEATURE',featureKind:'SECTOR_MARKER',localRef,name:localRef,visibility:'MEMBERS',
          geometry:{type:'Point',coordinates},place:ref(sector as string),provenance:{source:'MANUAL'},characteristics:[]})),
        {entityKind:'ACCESS_FEATURE',featureKind:'APPROACH',localRef:'approach',name:'Shared approach',visibility:'MEMBERS',approachId,parking:ref('parking'),identityRevision:1,membershipRevision:1,
          segments:[{segmentId:trunk,revision:1,sections:[{mode:'FREE',coordinates:[start,fork]}]},
            {segmentId:branchA,revision:1,sections:[{mode:'FREE',coordinates:[fork,a]}]},{segmentId:branchB,revision:1,sections:[{mode:'FREE',coordinates:[fork,b]}]}],
          paths:[{pathId:pathA,entryPoint:ref('entry-a'),segmentIds:[trunk,branchA],geometryRevision:1,notesRevision:1,characteristicsRevision:1,coordinates:[start,fork,a],distanceMetres:approachLength([start,fork,a]),notes:'First branch',characteristics:[]},
            {pathId:pathB,entryPoint:ref('entry-b'),segmentIds:[trunk,branchB],geometryRevision:1,notesRevision:1,characteristicsRevision:1,coordinates:[start,fork,b],distanceMetres:approachLength([start,fork,b]),notes:'Second branch',characteristics:[]}],
          owners:[{sector:ref('sector-a'),pathId:pathA,membershipRevision:1,preferenceTier:2,preferenceRevision:3},
            {sector:ref('sector-b'),pathId:pathB,membershipRevision:1,preferenceTier:null,preferenceRevision:1}],provenance:{source:'MANUAL'}}],
      provenance:[{kind:'FIELD_OBSERVATION',reference:'synthetic-walking-path'}]});
    try{
      await client.query('BEGIN');await client.query('SET LOCAL ROLE rockdb_api_write');await server.ready();
      const caps=await server.inject({method:'GET',url:'/v5/catalog/capabilities',headers});expect(caps.statusCode).toBe(200);CatalogCapabilitiesV5Schema.parse(caps.json());
      const input=envelope(),proposal=await post('/v5/catalog/proposals',input,201);
      expect((await client.query('SELECT count(*)::int n FROM catalog.shared_approaches')).rows[0]!.n).toBe(0);
      expect((await post('/v5/catalog/proposals',input,200)).id).toBe(proposal.id);
      const decisions=input.changes.map(c=>({localRef:c.localRef,action:'CREATE'}));
      const result=await post(`/v2/catalog/proposals/${proposal.id}/publish`,{reason:'Synthetic human review of all owners',decisions},201);
      const ids=new Map<string,string>(result.entities.map((e:{localRef:string;entityId:string})=>[e.localRef,e.entityId]));
      expect((await post(`/v2/catalog/proposals/${proposal.id}/publish`,{reason:'Synthetic human review of all owners',decisions},200)).entities).toEqual(result.entities);
      expect((await client.query('SELECT count(*)::int n FROM catalog.shared_approaches')).rows[0]!.n).toBe(1);
      const owners=(await client.query<{sector_entity_id:string;path_id:string;preference_tier:string|null}>(
        `SELECT sector_entity_id,path_id,preference_tier::text FROM catalog.sector_shared_approaches WHERE approach_entity_id=$1 ORDER BY path_id`,[ids.get('approach')])).rows;
      expect(owners).toHaveLength(2);expect(owners.find(o=>o.sector_entity_id===ids.get('sector-a'))!.preference_tier).toBe('2');
      expect(owners.find(o=>o.sector_entity_id===ids.get('sector-b'))!.preference_tier).toBeNull();
      const accepted=(await client.query<{published_change:unknown}>(`SELECT published_change FROM catalog.shared_approaches WHERE entity_id=$1`,[ids.get('approach')])).rows[0]!;
      expect(accepted.published_change).toEqual(input.changes.find(c=>'paths' in c));
      const original=input.changes.find(c=>'paths' in c)!;if(!('paths' in original))throw Error('Shared fixture missing');
      const update=structuredClone(original);update.targetCatalogEntityId=ids.get('approach')!;update.baseCatalogVersion=1;update.parking=canonical(ids.get('parking')!);
      update.paths.forEach(p=>{p.entryPoint=canonical(ids.get(p.pathId===pathA?'entry-a':'entry-b')!);});
      update.owners.forEach(o=>{o.sector=canonical(ids.get(o.pathId===pathA?'sector-a':'sector-b')!);});
      update.paths[0]!.notes='Independent note';update.paths[0]!.notesRevision=2;
      const next={...input,sourceVersion:'2',idempotencyKey:randomUUID(),changes:[update]};
      const updated=await post('/v5/catalog/proposals',next,201);
      await post(`/v2/catalog/proposals/${updated.id}/publish`,{reason:'Synthetic note review',decisions:[{localRef:'approach',action:'UPDATE',targetEntityId:ids.get('approach'),expectedVersion:1}]},201);
      const count=(await client.query<{n:number}>(`SELECT count(*)::int n FROM catalog.shared_approach_component_versions WHERE approach_entity_id=$1 AND component_kind='GEOMETRY'`,[ids.get('approach')])).rows[0]!.n;
      expect(count).toBe(2);
      const bad=structuredClone(update);bad.baseCatalogVersion=2;bad.paths[0]!.notes='Reused revision';
      const conflicting=await post('/v5/catalog/proposals',{...input,sourceVersion:'3',idempotencyKey:randomUUID(),changes:[bad]},201);
      const denied=await post(`/v2/catalog/proposals/${conflicting.id}/publish`,{reason:'Synthetic conflicting note',decisions:[{localRef:'approach',action:'UPDATE',targetEntityId:ids.get('approach'),expectedVersion:2}]},409);
      expect(denied.error).toBe('component_revision_conflict');
      expect((await client.query('SELECT current_version FROM catalog.entities WHERE id=$1',[ids.get('approach')])).rows[0]!.current_version).toBe(2);
    }finally{await server.close();await client.query('ROLLBACK');client.release();await raw.end();}
  },30_000);
});
