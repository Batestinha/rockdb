import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg,{type PoolClient} from 'pg';
import {describe,expect,it} from 'vitest';
import {CatalogProposalEnvelopeV5Schema,CatalogProposalEnvelopeV6Schema,CatalogCapabilitiesV5Schema,CatalogSectorAccessV4Schema,CatalogSectorAccessV5Schema,CatalogPublicationReceiptV1Schema,canonicalJson,CHARACTERISTIC_REGISTRY_CONTRACT,
  CHARACTERISTIC_REGISTRY_VERSION,CHARACTERISTIC_REGISTRY_SHA256,approachLength,type CatalogProposalEnvelopeV5} from '@topomare/rockdb-contracts';
import {createServer} from '../src/server.js';
import type {DatabasePool} from '../src/database.js';
const file=process.env.ROCKDB_SHARED_TEST_DATABASE_FILE;
const directUrl=process.env.ROCKDB_TEST_DATABASE_URL;
describe.skipIf(!file&&!directUrl)('Catalog v5 shared approach publication against isolated PostGIS',()=>{
  it('requires human review and preserves one approach, shared branches, component history and independent ranks',async()=>{
    const url=new URL(file?(await readFile(file,'utf8')).trim():directUrl!);
    const dedicatedLocal=url.hostname==='127.0.0.1'&&!!process.env.ROCKDB_TEST_COMPOSE_PROJECT?.startsWith('rockdb-');
    const dedicatedContainer=process.env.ROCKDB_SHARED_TEST_CONTAINER==='1'&&url.hostname==='database-test'&&url.port==='5432';
    if((!dedicatedLocal&&!dedicatedContainer)||url.pathname!=='/rockdb_test')throw Error('Dedicated disposable RockDB database required');
    const raw=new pg.Pool({connectionString:url.toString(),max:1}),client=await raw.connect();let serial=0;
    const savepoints:string[]=[];
    const query=async(sql:string,values?:unknown[])=>{
      if(/^BEGIN(?:\s|$)/u.test(sql)){const name=`shared_test_${++serial}`;savepoints.push(name);return client.query(`SAVEPOINT ${name}`);}
      if(sql==='COMMIT'){
        await client.query('SET CONSTRAINTS ALL IMMEDIATE');
        await client.query('SET CONSTRAINTS ALL DEFERRED');
        return client.query(`RELEASE SAVEPOINT ${savepoints.pop()!}`);
      }
      if(sql==='ROLLBACK')return client.query(`ROLLBACK TO SAVEPOINT ${savepoints.pop()!}`);
      return client.query(sql,values);
    };
    const scoped={query,release:()=>undefined} as unknown as PoolClient;
    const pool={query:client.query.bind(client),connect:async()=>scoped} as unknown as DatabasePool;
    const actor=randomUUID();let credentialActor=actor;
    const headers={cookie:'topomare-session=synthetic-shared-test',host:'catalog.example.invalid',origin:'https://catalog.example.invalid','x-topomare-csrf':'synthetic-csrf'};
    const server=createServer({readPool:pool,writePool:pool,platformAuthorization:{authorize:async()=>({actor:{topomareUserId:credentialActor,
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
          paths:[{pathId:pathA,entryPoint:ref('entry-a'),segmentIds:[trunk,branchA],geometryRevision:1,notesRevision:1,characteristicsRevision:1,coordinates:[start,fork,a],distanceMetres:approachLength([start,fork,a]),notes:'First branch',characteristics:[{key:'APPROACH_SAFETY',valueSchemaVersion:1,value:{stars:2},geometryRevision:1,status:'ACTIVE',observedAt:'2026-09-30T00:00:00Z',actorUserId:actor},{key:'APPROACH_STEEPNESS',valueSchemaVersion:1,value:{stars:1},geometryRevision:1,status:'ACTIVE',observedAt:'2026-09-30T00:00:00Z',actorUserId:actor}]},
            {pathId:pathB,entryPoint:ref('entry-b'),segmentIds:[trunk,branchB],geometryRevision:1,notesRevision:1,characteristicsRevision:1,coordinates:[start,fork,b],distanceMetres:approachLength([start,fork,b]),notes:'Second branch',characteristics:[{key:'APPROACH_STEEPNESS',valueSchemaVersion:1,value:{stars:3},geometryRevision:1,status:'ACTIVE',observedAt:'2026-09-30T00:00:00Z',actorUserId:actor}]}],
          owners:[{sector:ref('sector-a'),pathId:pathA,membershipRevision:1,preferenceTier:2,preferenceRevision:3},
            {sector:ref('sector-b'),pathId:pathB,membershipRevision:1,preferenceTier:null,preferenceRevision:1}],provenance:{source:'MANUAL'}}],
      provenance:[{kind:'FIELD_OBSERVATION',reference:'synthetic-walking-path'}]});
    try{
      await client.query('BEGIN');await client.query('SET LOCAL ROLE rockdb_api_write');await server.ready();
      const caps=await server.inject({method:'GET',url:'/v5/catalog/capabilities',headers});expect(caps.statusCode).toBe(200);CatalogCapabilitiesV5Schema.parse(caps.json());
      const input=envelope(),proposal=await post('/v5/catalog/proposals',input,201);
      expect((await client.query('SELECT count(*)::int n FROM catalog.shared_approaches')).rows[0]!.n).toBe(0);
      expect((await post('/v5/catalog/proposals',input,200)).id).toBe(proposal.id);
      const pending=await server.inject({method:'GET',url:`/v5/catalog/proposals/${proposal.id}/publication`,headers});
      expect(pending.statusCode,pending.body).toBe(409);expect(pending.json().error).toBe('publication_pending');
      const decisions=input.changes.map(c=>({localRef:c.localRef,action:'CREATE'}));
      const result=await post(`/v2/catalog/proposals/${proposal.id}/publish`,{reason:'Synthetic human review of all owners',decisions},201);
      const receiptRead=await server.inject({method:'GET',url:`/v5/catalog/proposals/${proposal.id}/publication`,headers});
      expect(receiptRead.statusCode,receiptRead.body).toBe(200);expect(receiptRead.headers['cache-control']).toBe('no-store');
      const receipt=CatalogPublicationReceiptV1Schema.parse(receiptRead.json());
      expect(receipt.payloadSha256).toBe(createHash('sha256').update(canonicalJson(input)).digest('hex'));
      expect(receipt.result).toEqual({proposalId:proposal.id,entities:result.entities});
      expect(receipt.resultSha256).toBe(createHash('sha256').update(canonicalJson(receipt.result)).digest('hex'));
      credentialActor=randomUUID();
      expect((await server.inject({method:'GET',url:`/v5/catalog/proposals/${proposal.id}/publication`,headers})).statusCode).toBe(404);
      credentialActor=actor;
      const ids=new Map<string,string>(result.entities.map((e:{localRef:string;entityId:string})=>[e.localRef,e.entityId]));
      expect((await post(`/v2/catalog/proposals/${proposal.id}/publish`,{reason:'Synthetic human review of all owners',decisions},200)).entities).toEqual(result.entities);
      expect((await client.query('SELECT count(*)::int n FROM catalog.shared_approaches')).rows[0]!.n).toBe(1);
      const owners=(await client.query<{sector_entity_id:string;path_id:string;preference_tier:string|null}>(
        `SELECT sector_entity_id,path_id,preference_tier::text FROM catalog.sector_shared_approaches WHERE approach_entity_id=$1 ORDER BY path_id`,[ids.get('approach')])).rows;
      expect(owners).toHaveLength(2);expect(owners.find(o=>o.sector_entity_id===ids.get('sector-a'))!.preference_tier).toBe('2');
      expect(owners.find(o=>o.sector_entity_id===ids.get('sector-b'))!.preference_tier).toBeNull();
      const accepted=(await client.query<{published_change:unknown}>(`SELECT published_change FROM catalog.shared_approaches WHERE entity_id=$1`,[ids.get('approach')])).rows[0]!;
      expect(accepted.published_change).toEqual(input.changes.find(c=>'paths' in c));
      const read=await server.inject({method:'GET',url:`/v6/catalog/sectors/${ids.get('sector-a')}/access`,headers});
      expect(read.statusCode,read.body).toBe(200);const access=CatalogSectorAccessV5Schema.parse(read.json());
      expect(access.approaches).toHaveLength(1);const roundTrip=access.approaches[0]!;
      expect(roundTrip.approach.approachId).toBe(approachId);expect(roundTrip.parking.geometry.coordinates).toEqual(start);
      expect(roundTrip.approach.paths.map(p=>p.segmentIds[0])).toEqual([trunk,trunk]);
      expect(roundTrip.preferredPaths).toEqual([{approachId,sectorId:ids.get('sector-a'),pathId:pathA}]);
      expect(roundTrip.approach.owners.find(o=>o.pathId===pathB)!.preferenceTier).toBeNull();
      const legacyRead=await server.inject({method:'GET',url:`/v5/catalog/sectors/${ids.get('sector-a')}/access`,headers});
      expect(CatalogSectorAccessV4Schema.parse(legacyRead.json()).approaches[0]!.entries).toHaveLength(2);
      const search=async(filters:unknown)=>{const response=await server.inject({method:'GET',headers,
        url:`/v3/catalog/search?characteristics=${encodeURIComponent(JSON.stringify(filters))}`});
        expect(response.statusCode,response.body).toBe(200);return response.json().results as Array<{id:string}>;};
      expect(await search([{key:'APPROACH_SAFETY',acceptedStars:[2]},{key:'APPROACH_STEEPNESS',acceptedStars:[3]}])).toEqual([]);
      expect((await search([{key:'APPROACH_SAFETY',acceptedStars:[2]},{key:'APPROACH_STEEPNESS',acceptedStars:[1]}])).map(p=>p.id)).toEqual([ids.get('sector-a')]);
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
      const entryFree=structuredClone(update) as Omit<typeof update,'paths'>&{paths:Array<Omit<typeof update.paths[number],'entryPoint'>>};
      entryFree.baseCatalogVersion=2;entryFree.membershipRevision=2;
      entryFree.paths=update.paths.map(({entryPoint:_,...path})=>path);
      entryFree.owners=update.owners.map(owner=>({...owner,membershipRevision:2}));
      entryFree.owners.push({...entryFree.owners.find(owner=>owner.pathId===pathB)!,sector:canonical(ids.get('sector-a')!),
        membershipRevision:2,preferenceTier:1,preferenceRevision:2});
      entryFree.owners.push({...entryFree.owners.find(owner=>owner.pathId===pathA)!,sector:canonical(ids.get('sector-b')!),
        membershipRevision:2,preferenceTier:1,preferenceRevision:2});
      const v6Input=CatalogProposalEnvelopeV6Schema.parse({...input,schemaVersion:6,contract:'topomare.rockdb.catalog-proposal.v6',
        idempotencyKey:randomUUID(),sourceVersion:'many-to-many',changes:[entryFree]});
      const v6Proposal=await post('/v6/catalog/proposals',v6Input,201);
      await post(`/v2/catalog/proposals/${v6Proposal.id}/publish`,{reason:'Review entry-free alternatives for both Sectors',
        decisions:[{localRef:'approach',action:'UPDATE',targetEntityId:ids.get('approach'),expectedVersion:2}]},201);
      const manyOwners=(await client.query<{sector_entity_id:string;path_id:string;preference_tier:string|null}>(
        `SELECT sector_entity_id,path_id,preference_tier::text FROM catalog.sector_shared_approaches
          WHERE approach_entity_id=$1 AND retired_at IS NULL ORDER BY sector_entity_id,path_id`,[ids.get('approach')])).rows;
      expect(manyOwners).toHaveLength(4);
      expect((await client.query(`SELECT count(*)::int n FROM catalog.shared_approach_paths
        WHERE approach_entity_id=$1 AND entry_entity_id IS NULL AND retired_at IS NULL`,[ids.get('approach')])).rows[0]!.n).toBe(2);
      const alternatives=CatalogSectorAccessV5Schema.parse((await server.inject({method:'GET',
        url:`/v6/catalog/sectors/${ids.get('sector-a')}/access`,headers})).json()).approaches[0]!;
      expect(alternatives.approach.owners.filter(owner=>owner.sector.kind==='CATALOG'&&owner.sector.catalogEntityId===ids.get('sector-a'))).toHaveLength(2);
      expect(alternatives.preferredPaths).toContainEqual({approachId,sectorId:ids.get('sector-a'),pathId:pathB});
      const legacy={entityKind:'ACCESS_FEATURE',featureKind:'APPROACH',localRef:'approach',name:'Legacy replacement',visibility:'MEMBERS',
        targetCatalogEntityId:ids.get('approach'),baseCatalogVersion:3,parking:canonical(ids.get('parking')!),
        destination:{kind:'SECTOR_ACCESS_POINT',accessPoint:canonical(ids.get('entry-a')!)},geometry:{type:'LineString',coordinates:[start,fork,a]},
        direction:'BOTH',distanceMetres:approachLength([start,fork,a]),provenance:{source:'MANUAL'},
        characteristics:[{key:'APPROACH_DISTANCE',valueSchemaVersion:1,resolution:'DERIVED',value:{stars:3,distanceMetres:approachLength([start,fork,a])}}]};
      const old=await post('/v4/catalog/proposals',{...input,schemaVersion:4,contract:'topomare.rockdb.catalog-proposal.v4',
        idempotencyKey:randomUUID(),sourceVersion:'legacy-fenced',changes:[legacy]},201);
      expect((await post(`/v2/catalog/proposals/${old.id}/publish`,{reason:'Synthetic legacy replacement rejection',
        decisions:[{localRef:'approach',action:'UPDATE',targetEntityId:ids.get('approach'),expectedVersion:3}]},409)).error).toBe('shared_approach_contract_required');

      const parkingChange=structuredClone(input.changes.find(c=>'featureKind' in c&&c.featureKind==='PARKING')!);
      if(!('featureKind' in parkingChange)||parkingChange.featureKind!=='PARKING')throw Error('Parking fixture missing');
      parkingChange.targetCatalogEntityId=ids.get('parking')!;parkingChange.baseCatalogVersion=1;
      parkingChange.servedPlaces=[canonical(ids.get('sector-a')!),canonical(ids.get('sector-b')!)];
      parkingChange.geometry.coordinates=[-9.001,38];
      const movedParking=await post('/v5/catalog/proposals',{...input,idempotencyKey:randomUUID(),sourceVersion:'partial-parking',changes:[parkingChange]},201);
      expect((await post(`/v2/catalog/proposals/${movedParking.id}/publish`,{reason:'Reject a partial endpoint move',
        decisions:[{localRef:'parking',action:'UPDATE',targetEntityId:ids.get('parking'),expectedVersion:1}]},409)).error).toBe('invalid_endpoint');
      expect((await client.query('SELECT current_version FROM catalog.entities WHERE id=$1',[ids.get('parking')])).rows[0]!.current_version).toBe(1);

      const retiring=structuredClone(entryFree);retiring.baseCatalogVersion=3;
      retiring.retirement={retiredAt:'2026-10-01T00:00:00Z',reason:'Walking access has closed'};
      const retirementInput=CatalogProposalEnvelopeV6Schema.parse({...input,schemaVersion:6,contract:'topomare.rockdb.catalog-proposal.v6',
        idempotencyKey:randomUUID(),sourceVersion:'retirement',changes:[retiring]});
      const retirement=await post('/v6/catalog/proposals',retirementInput,201);
      const retireDecision={reason:'Curator confirms retirement for every owner',decisions:[{localRef:'approach',action:'UPDATE',targetEntityId:ids.get('approach'),expectedVersion:3}]};
      await post(`/v2/catalog/proposals/${retirement.id}/publish`,retireDecision,201);
      await post(`/v2/catalog/proposals/${retirement.id}/publish`,retireDecision,200);
      expect((await client.query('SELECT state,current_version FROM catalog.entities WHERE id=$1',[ids.get('approach')])).rows[0])
        .toMatchObject({state:'RETIRED',current_version:4});
      expect((await client.query('SELECT count(*)::int n FROM catalog.shared_approach_retirements WHERE approach_entity_id=$1',[ids.get('approach')])).rows[0]!.n).toBe(1);
      expect((await client.query(`SELECT count(*)::int n FROM catalog.shared_approach_component_versions
        WHERE approach_entity_id=$1 AND component_kind='GEOMETRY'`,[ids.get('approach')])).rows[0]!.n).toBe(count+2);
      const afterRetirement=await server.inject({method:'GET',url:`/v6/catalog/sectors/${ids.get('sector-a')}/access`,headers});
      expect(afterRetirement.statusCode,afterRetirement.body).toBe(200);expect(afterRetirement.json().approaches).toEqual([]);

      const legacyNative=randomUUID(),legacyRef=`access:approach:${legacyNative}`;
      const historical={...legacy,localRef:legacyRef,targetCatalogEntityId:undefined,baseCatalogVersion:undefined,
        characteristics:[...legacy.characteristics,{key:'APPROACH_SAFETY',valueSchemaVersion:1,resolution:'DIRECT',value:{stars:2}}]};
      const historicalInput={...input,schemaVersion:4,contract:'topomare.rockdb.catalog-proposal.v4',
        idempotencyKey:randomUUID(),sourceRecordId:`fixture:${legacyNative}`,sourceVersion:'legacy-original',changes:[historical]};
      const historicalProposal=await post('/v4/catalog/proposals',historicalInput,201);
      const historicalResult=await post(`/v2/catalog/proposals/${historicalProposal.id}/publish`,
        {reason:'Accepted historical single-Sector route',decisions:[{localRef:legacyRef,action:'CREATE'}]},201);
      const historicalId=historicalResult.entities[0].entityId;
      const retainedVersions=(await client.query('SELECT snapshot,snapshot_sha256 FROM catalog.entity_versions WHERE entity_id=$1',[historicalId])).rows;
      const retainedReceipt=(await client.query('SELECT result,result_sha256 FROM catalog.publication_receipts WHERE proposal_id=$1',[historicalProposal.id])).rows;
      await client.query('RESET ROLE');
      expect((await client.query('SELECT catalog.convert_historical_sector_approaches() result')).rows[0]!.result).toEqual({converted:1,historical:0});
      expect((await client.query('SELECT catalog.convert_historical_sector_approaches() result')).rows[0]!.result).toEqual({converted:0,historical:0});
      await client.query('SET LOCAL ROLE rockdb_api_write');
      expect((await client.query('SELECT snapshot,snapshot_sha256 FROM catalog.entity_versions WHERE entity_id=$1',[historicalId])).rows).toEqual(retainedVersions);
      expect((await client.query('SELECT result,result_sha256 FROM catalog.publication_receipts WHERE proposal_id=$1',[historicalProposal.id])).rows).toEqual(retainedReceipt);
      const convertedRead=await server.inject({method:'GET',url:`/v6/catalog/sectors/${ids.get('sector-a')}/access`,headers});
      expect(convertedRead.statusCode,convertedRead.body).toBe(200);
      const converted=CatalogSectorAccessV5Schema.parse(convertedRead.json()).approaches.find(a=>a.entityId===historicalId)!;
      expect(converted.approach.approachId).toBe(legacyNative);expect(converted.approach.owners).toHaveLength(1);
      expect(converted.approach.owners[0]!.preferenceTier).toBeNull();expect(converted.preferredPaths).toEqual([]);
      expect(converted.approach.paths[0]!.coordinates).toEqual([start,fork,a]);
      expect(converted.approach.paths[0]!.characteristics[0]).toMatchObject({value:{stars:2},observedAt:null,actorUserId:null,
        legacyPublication:{proposalId:historicalProposal.id}});
      expect(CatalogProposalEnvelopeV5Schema.safeParse({...input,changes:[converted.approach]}).success).toBe(false);
      const convertedUpdate=structuredClone(converted.approach);convertedUpdate.paths[0]!.notes='New independent note';convertedUpdate.paths[0]!.notesRevision=2;
      convertedUpdate.paths[0]!.characteristics=convertedUpdate.paths[0]!.characteristics.map(c=>({key:c.key,valueSchemaVersion:c.valueSchemaVersion,
        value:c.value,geometryRevision:c.geometryRevision,status:c.status,observedAt:'2026-10-01T00:00:00Z',actorUserId:actor}));
      const convertedEnvelope=CatalogProposalEnvelopeV6Schema.parse({...input,schemaVersion:6,contract:'topomare.rockdb.catalog-proposal.v6',
        idempotencyKey:randomUUID(),sourceRecordId:historicalInput.sourceRecordId,sourceVersion:'upgraded-shared',changes:[convertedUpdate]});
      const convertedProposal=await post('/v6/catalog/proposals',convertedEnvelope,201);
      await post(`/v2/catalog/proposals/${convertedProposal.id}/publish`,{reason:'Review converted Sector approach',
        decisions:[{localRef:legacyRef,action:'UPDATE',targetEntityId:historicalId,expectedVersion:1}]},201);
      expect((await client.query('SELECT current_version FROM catalog.entities WHERE id=$1',[historicalId])).rows[0]!.current_version).toBe(2);

    }finally{await server.close();await client.query('ROLLBACK');client.release();await raw.end();}
  },30_000);
});
