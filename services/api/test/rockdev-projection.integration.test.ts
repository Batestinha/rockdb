import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import pg from 'pg';
import {afterAll,describe,expect,it} from 'vitest';
import {RockdevProjectionService,projectionDigest} from '../src/rockdev-projection-service.js';
import {ExplorerService} from '../src/explorer-service.js';
import type {ProjectionNodeV1,RockdevCatalogProjectionV1} from '@topomare/rockdb-contracts';
import {ApprovedFactsEnvelopeV2Schema,reviewedFactHashInput} from '@topomare/rockdb-contracts';
import {ReviewedFactLedger,factDigest} from '../src/reviewed-fact-ledger.js';
const url=process.env.ROCKDB_TEST_DATABASE_URL;
const suite=url?describe:describe.skip;
const pool=new pg.Pool({connectionString:url});
const writer=new pg.Pool({connectionString:url,options:'-c role=rockdb_api_write'});
const reader=new pg.Pool({connectionString:url,options:'-c role=rockdb_api_read'});
const receiver=new RockdevProjectionService(writer),explorer=new ExplorerService(reader);
afterAll(async()=>{await reader.end();await writer.end();await pool.end();});
suite('automatic Rockdev projection and explorer',()=>{
  it('applies a complete closure atomically, deduplicates retries, preserves identity and withdraws omitted roots',async()=>{
    const sourceId=randomUUID(),parent=randomUUID(),root=randomUUID(),root2=randomUUID(),parking=randomUUID();
    const node=(id:string,name:string,parentId:string|null,context=false,kind:ProjectionNodeV1['kind']='BOULDER'):ProjectionNodeV1=>({id,name,parentId,kind,description:'',
      lifecycle:context?'DEVELOPMENT_STARTED':'DEVELOPMENT_ADVANCED',rootIds:context?[root,root2]:[id],context,geometry:context?null:{type:'Point',coordinates:[-8.5,40]},extent:null,revision:1,
      updatedAt:new Date().toISOString(),details:{},media:[],provenance:{source:'DIRECT',scannerDerived:false}});
    const payload:RockdevCatalogProjectionV1={schemaVersion:1,contract:'rockdev.catalog-projection.v1',sourceId,snapshotId:randomUUID(),revision:1,previousSha256:null,
      createdAt:new Date().toISOString(),nodes:[node(parent,'Shared area',null,true,'AREA'),node(root,'Same name',parent),node(root2,'Same name',parent),{...node(parking,'Parking',null,true,'PARKING'),lifecycle:null}]};
    const receipt=await receiver.receive(payload);expect(receipt.nodeCount).toBe(4);expect(await receiver.receive(payload)).toEqual(receipt);
    await expect(receiver.receive({...payload,nodes:[]})).rejects.toMatchObject({code:'projection_idempotency_conflict'});
    const page=await explorer.page({q:'Same name'},['PUBLIC']);expect(page.total).toBe(2);expect(new Set(page.items.map(i=>i.id)).size).toBe(2);
    expect((await explorer.page({mode:'TREE'},['PUBLIC'])).items.map(i=>i.subjectId)).toEqual([parent]);
    expect((await explorer.page({bounds:'-9,39,-8,41'},['PUBLIC'])).total).toBe(2);
    const manifest=await explorer.snapshot({within:`rockdev:${sourceId}:${root}`},['PUBLIC']);expect(manifest.items.map(i=>i.subjectId).sort()).toEqual([root,parent,parking].sort());
    await expect(receiver.receive({...payload,snapshotId:randomUUID(),revision:3,previousSha256:receipt.sha256})).rejects.toMatchObject({code:'projection_predecessor_mismatch'});
    const second={...payload,snapshotId:randomUUID(),revision:2,previousSha256:receipt.sha256,nodes:payload.nodes.filter(n=>n.id!==root).map(n=>({...n,rootIds:[root2]}))};
    await receiver.receive(second);expect((await explorer.page({q:'Same name'},['PUBLIC'])).total).toBe(1);
    await expect(explorer.detail(`rockdev:${sourceId}:${root}`,['PUBLIC'])).rejects.toMatchObject({statusCode:404});
    const empty={...second,snapshotId:randomUUID(),revision:3,previousSha256:projectionDigest(second),nodes:[]};await receiver.receive(empty);
    expect((await explorer.page({},['PUBLIC'])).items).toEqual([]);
    expect(Number((await pool.query('SELECT count(*) count FROM catalog.rockdev_projection_snapshots WHERE source_id=$1',[sourceId])).rows[0].count)).toBe(3);
    await expect(pool.query('DELETE FROM catalog.rockdev_projection_snapshots WHERE source_id=$1',[sourceId])).rejects.toThrow('immutable');
  });
  it('filters Rockingest claims before search, spatial counts and offline snapshots',async()=>{
    const example=JSON.parse(readFileSync(new URL('../../../packages/contracts/schemas/spatial-facts.fixtures.v1.json',import.meta.url),'utf8')).wire.payload;
    const ledger=new ReviewedFactLedger(writer),sourceIds:string[]=[];
    for(const visibility of ['PUBLIC','PRIVATE']){
      const p=structuredClone(example);p.sourceId=randomUUID();p.idempotencyKey=randomUUID();
      const fact=p.facts[0];fact.revisionId=randomUUID();fact.visibility=visibility;
      fact.factSha256=factDigest(reviewedFactHashInput(fact));fact.approval.factSha256=fact.factSha256;
      await ledger.receive(ApprovedFactsEnvelopeV2Schema.parse(p),randomUUID());sourceIds.push(p.sourceId);
    }
    const page=await explorer.page({source:'CLIMBING_INGEST'},['PUBLIC']);
    expect(page.total).toBe(1);expect(page.items[0]?.sourceId).toBe(sourceIds[0]);
    const all=await explorer.page({source:'CLIMBING_INGEST'},['PUBLIC','PRIVATE']);expect(all.total).toBe(2);
    expect(new Set(all.items.map(i=>i.id)).size).toBe(2);
    expect((await explorer.page({source:'CLIMBING_INGEST',bounds:'-180,-85,180,85'},['PUBLIC'])).total).toBe(1);
    const hidden=all.items.find(i=>i.sourceId===sourceIds[1])!;
    await expect(explorer.detail(hidden.id,['PUBLIC'])).rejects.toMatchObject({statusCode:404});
    expect((await explorer.snapshot({within:hidden.id},['PUBLIC'])).items).toEqual([]);
    expect(JSON.stringify(page)).not.toContain(sourceIds[1]);
  });
});
