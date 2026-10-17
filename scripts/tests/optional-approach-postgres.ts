import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import pg from 'pg';
import {readMigrationFiles} from '../migration-files.js';
import {sqlForRunnerTransaction} from '../migration-transaction.js';
import {createServer} from '../../services/api/src/server.js';
import * as C from '@topomare/rockdb-contracts';
const url=process.env.ROCKDB_PATH_FIXTURE_DATABASE_URL;
assert.equal(url,'postgresql://path_fixture:path-fixture-only@127.0.0.1:55493/rockdb_path_fixture');
const pool=new pg.Pool({connectionString:url,max:4});
let server:ReturnType<typeof createServer>|undefined;
try{
 assert.equal((await pool.query('SELECT current_user')).rows[0].current_user,'path_fixture');
 const exists=(await pool.query("SELECT to_regclass('rockdb.schema_migrations') AS value")).rows[0].value;let count=0;
 for(const migration of await readMigrationFiles()){
  if(exists&&(await pool.query('SELECT 1 FROM rockdb.schema_migrations WHERE version=$1',[migration.version])).rowCount){count++;continue;}
  await pool.query('BEGIN');try{await pool.query(sqlForRunnerTransaction(migration.version,migration.sql));await pool.query('INSERT INTO rockdb.schema_migrations(version,sha256) VALUES($1,$2)',[migration.version,migration.sha256]);await pool.query('COMMIT');count++;}catch(e){await pool.query('ROLLBACK');throw Error(migration.version,{cause:e});}
 }
 const actor=randomUUID(),headers={cookie:'topomare-session=synthetic-path-fixture',host:'catalog.example.invalid',origin:'https://catalog.example.invalid','x-topomare-csrf':'synthetic-csrf'};
 server=createServer({readPool:pool,writePool:pool,rockdevEvidence:{load:async()=>{throw Error('Fixture has no media');}},catalogMediaObjectImporter:{copy:async()=>{throw Error('Fixture has no media');}},platformAuthorization:{authorize:async()=>({actor:{topomareUserId:actor,displayName:'Synthetic path curator',credentialKind:'BROWSER_SESSION',providerDecisionId:randomUUID(),providerDecisionSha256:createHash('sha256').update(randomUUID()).digest('hex')},catalogVisibilities:['MEMBERS','PUBLIC'],scope:{resourceType:'catalog.proposal',allowAll:true,allowedResourceIds:[],deniedResourceIds:[]}})}});
 const post=async(path:string,payload:unknown,code:number)=>{const r=await server!.inject({method:'POST',url:path,headers,payload:payload as Record<string,unknown>});assert.equal(r.statusCode,code,r.body);return r.json();};
 const segmentId=randomUUID(),pathId=randomUUID(),approachId=randomUUID(),at=new Date().toISOString(),coordinates:[number,number][]=[[-9,38],[-8.999,38]],ref=(localRef:string)=>({kind:'SOURCE',localRef});
 const metadata={schemaVersion:1,segmentId,revision:1,classification:'UNVERIFIED',sources:[{sourceId:'legacy-drawing',edition:'unknown',kind:'UNKNOWN',permission:'UNKNOWN',recordedAt:at}],evidence:{method:'UNKNOWN',notes:'',photoIds:[]},attributes:{},derivedFrom:[]};
 const input=C.CatalogProposalEnvelopeV6Schema.parse({schemaVersion:6,contract:'topomare.rockdb.catalog-proposal.v6',characteristicRegistry:{contract:C.CHARACTERISTIC_REGISTRY_CONTRACT,version:C.CHARACTERISTIC_REGISTRY_VERSION,sha256:C.CHARACTERISTIC_REGISTRY_SHA256},sourceSystem:'ROCKDEV',sourceRecordId:'fixture:'+approachId,sourceVersion:'1',idempotencyKey:randomUUID(),submittedByUserId:actor,
  changes:[{entityKind:'PLACE',placeKind:'SECTOR',localRef:'sector',visibility:'MEMBERS',name:'Synthetic sector',aliases:[],characteristics:[]},
   {entityKind:'ACCESS_FEATURE',featureKind:'PARKING',localRef:'parking',name:'Parking',visibility:'MEMBERS',geometry:{type:'Point',coordinates:coordinates[0]},servedPlaces:[ref('sector')],provenance:{source:'MANUAL'},characteristics:[]},
   {entityKind:'ACCESS_FEATURE',featureKind:'APPROACH',localRef:'approach',visibility:'MEMBERS',approachId,parking:ref('parking'),identityRevision:1,membershipRevision:1,
    segments:[{segmentId,revision:1,sections:[{mode:'FREE',coordinates,path:metadata}]}],paths:[{pathId,segmentIds:[segmentId],geometryRevision:1,notesRevision:1,characteristicsRevision:1,coordinates,distanceMetres:C.approachLength(coordinates),notes:'',characteristics:[]}],owners:[{sector:ref('sector'),pathId,membershipRevision:1,preferenceTier:null,preferenceRevision:1}],provenance:{source:'MANUAL'}}],provenance:[{kind:'FIELD_OBSERVATION',reference:'synthetic-path-fixture'}]});
 const proposal=await post('/v6/catalog/proposals',input,201),result=await post(`/v2/catalog/proposals/${proposal.id}/publish`,{reason:'Synthetic review of an unnamed approach',decisions:input.changes.map(c=>({localRef:c.localRef,action:'CREATE'}))},201);
 const ids=new Map<string,string>(result.entities.map((e:{localRef:string;entityId:string})=>[e.localRef,e.entityId]));
 const row=(await pool.query('SELECT canonical_name,published_change FROM catalog.rockdev_access_features WHERE entity_id=$1',[ids.get('approach')])).rows[0];assert.equal(row.canonical_name,null);assert.equal(row.published_change.name,null);assert.deepEqual(row.published_change.segments[0].sections[0].path,metadata);
 const read=await server.inject({method:'GET',url:`/v6/catalog/sectors/${ids.get('sector')}/access`,headers});assert.equal(read.statusCode,200,read.body);assert.equal(C.CatalogSectorAccessV5Schema.parse(read.json()).approaches[0]!.approach.name,null);
 await assert.rejects(pool.query('UPDATE catalog.rockdev_access_features SET canonical_name=NULL WHERE entity_id=$1',[ids.get('parking')]));
 const search=await server.inject({method:'GET',url:'/v3/catalog/search',headers});assert.equal(search.statusCode,200,search.body);
 console.log(JSON.stringify({passed:true,migrations:count,checks:['empty Catalog migration chain','unnamed approach accepted and published','canonical NULL remains NULL','section provenance survives publication and read','parking names remain required','search remains valid']}));
}finally{await server?.close();await pool.end();}
