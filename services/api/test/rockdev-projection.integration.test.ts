import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import pg from 'pg';
import {afterAll,describe,expect,it} from 'vitest';
import {RockdevProjectionService,projectionDigest} from '../src/rockdev-projection-service.js';
import {ExplorerService} from '../src/explorer-service.js';
import type {ProjectionNodeV1,ProjectionNodeV2,RockdevCatalogProjectionV1,RockdevCatalogProjectionV2} from '@topomare/rockdb-contracts';
import {ApprovedFactsEnvelopeV2Schema,reviewedFactHashInput} from '@topomare/rockdb-contracts';
import {ReviewedFactLedger,factDigest} from '../src/reviewed-fact-ledger.js';
const url=process.env.ROCKDB_TEST_DATABASE_URL;
const suite=url?describe:describe.skip;
const pool=new pg.Pool({connectionString:url});
const writer=new pg.Pool({connectionString:url,options:'-c role=rockdb_api_write'});
const reader=new pg.Pool({connectionString:url,options:'-c role=rockdb_api_read'});
const receiver=new RockdevProjectionService(writer),explorer=new ExplorerService(reader);
afterAll(async()=>{await reader.end();await writer.end();await pool.end();});
// Sources delivered by other test files stay in the ledger; only this file's own tree is looked at.
const resetReceiver=async()=>{await pool.query('DELETE FROM catalog.rockdev_explorer_nodes');await pool.query('DELETE FROM catalog.rockdev_projection_head');await pool.query('DELETE FROM catalog.source_places');await pool.query('DELETE FROM catalog.source_place_tree_state');};
suite('automatic Rockdev projection and explorer',()=>{
  it('applies a complete closure atomically, deduplicates retries, preserves identity and withdraws omitted roots',async()=>{
    await resetReceiver();
    const sourceId=randomUUID(),parent=randomUUID(),root=randomUUID(),root2=randomUUID(),parking=randomUUID();
    const node=(id:string,name:string,parentId:string|null,context=false,kind:ProjectionNodeV1['kind']='BOULDER'):ProjectionNodeV1=>({id,name,parentId,kind,description:'',
      lifecycle:context?'DEVELOPMENT_STARTED':'DEVELOPMENT_ADVANCED',rootIds:context?[root,root2]:[id],context,geometry:context?null:{type:'Point',coordinates:[-8.5,40]},extent:null,revision:1,
      updatedAt:new Date().toISOString(),details:{},media:[],provenance:{source:'DIRECT',scannerDerived:false}});
    const payload:RockdevCatalogProjectionV1={schemaVersion:1,contract:'rockdev.catalog-projection.v1',sourceId,snapshotId:randomUUID(),revision:1,previousSha256:null,
      createdAt:new Date().toISOString(),nodes:[node(parent,'Shared area',null,true,'AREA'),node(root,'Same name',parent),node(root2,'Same name',parent),{...node(parking,'Parking',null,true,'PARKING'),lifecycle:null}]};
    const extent:NonNullable<ProjectionNodeV1['extent']>={type:'MultiPolygon',coordinates:[[[[-8.6,39.9],[-8.3,39.9],[-8.3,40.2],[-8.6,39.9]]]]};
    payload.nodes[0]!.extent=extent;
    const receipt=await receiver.receive(payload);expect(receipt.nodeCount).toBe(4);
    expect((await explorer.detail(`rockdev:${sourceId}:${parent}`,['PUBLIC'])).extent).toEqual(extent);expect(await receiver.receive(payload)).toEqual(receipt);
    await expect(receiver.receive({...payload,nodes:[]})).rejects.toMatchObject({code:'projection_idempotency_conflict'});
    const page=await explorer.page({q:'Same name'},['PUBLIC']);expect(page.total).toBe(2);expect(new Set(page.items.map(i=>i.id)).size).toBe(2);
    expect((await explorer.page({mode:'TREE'},['PUBLIC'])).items.map(i=>i.subjectId)).toEqual([parent]);
    const tree=await explorer.page({mode:'TREE'},['PUBLIC'],true);
    expect((await explorer.page({mode:'TREE',hideEmptyBoulders:true},['PUBLIC'],true)).items[0]!.hasChildren).toBe(false);
    expect(tree.items[0]).toMatchObject({hasChildren:true,path:[{id:`rockdev:${sourceId}:${parent}`,name:'Shared area',kind:'AREA'}]});
    const children=await explorer.page({mode:'TREE',parent:`rockdev:${sourceId}:${parent}`,limit:1},['PUBLIC'],true);
    expect(children.total).toBe(2);expect(children.items).toHaveLength(1);
    expect(children.items[0].path?.map(p=>p.id)).toEqual([`rockdev:${sourceId}:${parent}`,children.items[0].id]);
    expect(children.items[0].hasChildren).toBe(false);
    expect((await explorer.detail(children.items[0].id,['PUBLIC'])).path).toEqual(children.items[0].path);
    expect((await explorer.page({mode:'TREE',parent:`rockdev:${sourceId}:${parent}`,limit:1,offset:1,sort:'GRADE'},['PUBLIC'],true)).items[0].id).not.toBe(children.items[0].id);
    expect(page.items[0]).not.toHaveProperty('path'); // The map avoids ancestry traversal.

    expect((await explorer.page({related:`rockdev:${sourceId}:${root}`},['PUBLIC'])).items.map(i=>i.subjectId)).toEqual([parking]);
    expect((await explorer.page({related:`rockdev:${sourceId}:${parent}`},['PUBLIC'])).items.map(i=>i.subjectId).sort()).toEqual([parking,root,root2].sort());
    expect((await explorer.page({related:`rockdev:${sourceId}:${randomUUID()}`},['PUBLIC'])).total).toBe(0);
    expect((await explorer.page({bounds:'-9,39,-8,41'},['PUBLIC'])).items.map(i=>i.subjectId).sort()).toEqual([parent,root,root2].sort());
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
  it('presents approaches up to their owning sector border and follows republished borders',async()=>{
    await resetReceiver();
    const sourceId=randomUUID(),sector=randomUUID(),approach=randomUUID(),at=new Date().toISOString();
    const square=(west:number):NonNullable<ProjectionNodeV1['extent']>=>({type:'MultiPolygon',coordinates:[[[[west,38],[-8.99,38],[-8.99,38.01],[west,38.01],[west,38]]]]});
    const line:[number,number][]=[[-9.002,38.005],[-9.0005,38.005],[-8.998,38.005],[-8.995,38.006]];
    const nodes=(west:number):ProjectionNodeV1[]=>[
      {id:sector,name:'Clip sector',parentId:null,kind:'SECTOR',description:'',lifecycle:'DEVELOPMENT_ADVANCED',rootIds:[sector],context:false,
        geometry:{type:'Point',coordinates:[-8.995,38.005]},extent:square(west),revision:1,updatedAt:at,details:{},media:[],provenance:{source:'DIRECT',scannerDerived:false}},
      {id:approach,name:'Clip approach',parentId:sector,kind:'APPROACH',description:'',lifecycle:null,rootIds:[sector],context:true,
        geometry:{type:'LineString',coordinates:line},extent:null,revision:1,updatedAt:at,
        details:{sectors:[sector],distanceMetres:700,connectorRanges:[[0,1]]},media:[],provenance:{source:'DIRECT',scannerDerived:false}}];
    const first:RockdevCatalogProjectionV1={schemaVersion:1,contract:'rockdev.catalog-projection.v1',sourceId,snapshotId:randomUUID(),revision:1,
      previousSha256:null,createdAt:at,nodes:nodes(-8.999)};
    const receipt=await receiver.receive(first);
    let item=await explorer.detail(`rockdev:${sourceId}:${approach}`,['PUBLIC']);
    let coordinates=(item.geometry as {coordinates:[number,number][]}).coordinates;
    expect(coordinates.slice(0,2)).toEqual(line.slice(0,2));
    expect(coordinates.at(-1)![0]).toBeCloseTo(-8.999,9);expect(coordinates.at(-1)![1]).toBeCloseTo(38.005,9);
    expect(item.details.distanceMetres as number).toBeLessThan(300);expect(item.details.connectorRanges).toEqual([[0,1]]);
    // Only the sector is republished with a wider border; the approach now stops at the new border.
    await receiver.receive({...first,snapshotId:randomUUID(),revision:2,previousSha256:receipt.sha256,nodes:nodes(-9.001)});
    item=await explorer.detail(`rockdev:${sourceId}:${approach}`,['PUBLIC']);
    coordinates=(item.geometry as {coordinates:[number,number][]}).coordinates;
    expect(coordinates.at(-1)![0]).toBeCloseTo(-9.001,9);expect(coordinates).toHaveLength(2);
    const page=await explorer.page({bounds:'-9.01,37.99,-8.98,38.02'},['PUBLIC']);
    expect((page.items.find(i=>i.id===item.id)!.geometry as {coordinates:[number,number][]}).coordinates.at(-1)![0]).toBeCloseTo(-9.001,9);
  });
  it('fences v1 at cutover, accepts approved places at any stage over v2 and chains strictly',async()=>{
    await resetReceiver();
    const sourceId=randomUUID(),area=randomUUID(),scouted=randomUUID(),started=randomUUID(),cutoverId=randomUUID(),now=new Date().toISOString();
    const base=(id:string,lifecycle:ProjectionNodeV1['lifecycle'],parentId:string|null=null):ProjectionNodeV1=>({id,name:`Place ${lifecycle}`,parentId,kind:'BOULDER',description:'',lifecycle,
      rootIds:[id],context:false,geometry:{type:'Point',coordinates:[-8.4,40.1]},extent:null,revision:1,updatedAt:now,details:{},media:[],provenance:{source:'DIRECT',scannerDerived:false}});
    const approved=(id:string,lifecycle:ProjectionNodeV1['lifecycle']):ProjectionNodeV2=>({...base(id,lifecycle,area),publication:{approvalId:randomUUID(),approvedRevision:1,approvedAt:now,origin:'CURATOR'}});
    const v1=(revision:number,previousSha256:string|null):RockdevCatalogProjectionV1=>({schemaVersion:1,contract:'rockdev.catalog-projection.v1',sourceId,snapshotId:randomUUID(),revision,previousSha256,createdAt:now,
      nodes:[base(area,'DEVELOPMENT_ADVANCED')]});
    const cutover={schemaVersion:1,contract:'rockdb.projection-cutover.v1',sourceId,cutoverId,acceptedContract:'rockdev.catalog-projection.v2'} as const;
    const context:ProjectionNodeV2={...base(area,'DEVELOPMENT_STARTED'),kind:'AREA',context:true,rootIds:[scouted,started],publication:null};
    const v2=(revision:number,previousSha256:string|null,transition:RockdevCatalogProjectionV2['transition']):RockdevCatalogProjectionV2=>({schemaVersion:2,contract:'rockdev.catalog-projection.v2',
      sourceId,snapshotId:randomUUID(),revision,previousSha256,createdAt:now,transition,nodes:[context,approved(scouted,'SCOUTED'),approved(started,'DEVELOPMENT_STARTED')]});
    const status=()=>receiver.status({sourceId});
    expect(await status()).toEqual({schemaVersion:1,contract:'rockdb.projection-status.v1',sourceId,acceptedContract:'rockdev.catalog-projection.v1',cutover:null,head:null});
    const first=v1(1,null),r1=await receiver.receive(first);
    await expect(receiver.receiveV2(v2(2,r1.sha256,{fromContract:'rockdev.catalog-projection.v1',cutoverId,confirmedRevision:1,confirmedSha256:r1.sha256,skippedRevisions:[]})))
      .rejects.toMatchObject({code:'projection_contract_not_accepted'});
    await expect(receiver.cutover({...cutover,sourceId:randomUUID(),cutoverId:randomUUID()})).rejects.toMatchObject({code:'projection_source_mismatch'});
    const fenced=await receiver.cutover(cutover);
    expect(fenced).toMatchObject({sourceId,cutoverId,acceptedContract:'rockdev.catalog-projection.v2',head:{snapshotId:first.snapshotId,revision:1,sha256:r1.sha256,contract:'rockdev.catalog-projection.v1'}});
    expect(await receiver.cutover(cutover)).toEqual(fenced);
    await expect(receiver.cutover({...cutover,cutoverId:randomUUID()})).rejects.toMatchObject({code:'projection_cutover_conflict'});
    expect(await status()).toEqual({schemaVersion:1,contract:'rockdb.projection-status.v1',sourceId,acceptedContract:'rockdev.catalog-projection.v2',
      cutover:{cutoverId,fencedAt:fenced.fencedAt},head:fenced.head});
    // v1 is fenced, but an exact replay still returns its original receipt.
    expect(await receiver.receive(first)).toEqual(r1);
    await expect(receiver.receive(v1(2,r1.sha256))).rejects.toMatchObject({code:'projection_contract_fenced'});
    // Revisions 2 and 3 were produced as v1 but never delivered; the transition supersedes them.
    const transition={fromContract:'rockdev.catalog-projection.v1',cutoverId,confirmedRevision:1,confirmedSha256:r1.sha256,skippedRevisions:[2,3]} as const;
    await expect(receiver.receiveV2(v2(4,r1.sha256,{...transition,cutoverId:randomUUID()}))).rejects.toMatchObject({code:'projection_cutover_mismatch'});
    await expect(receiver.receiveV2(v2(5,'f'.repeat(64),{...transition,confirmedRevision:2,confirmedSha256:'f'.repeat(64),skippedRevisions:[3,4]})))
      .rejects.toMatchObject({code:'projection_predecessor_mismatch'});
    await expect(receiver.receiveV2(v2(2,r1.sha256,null))).rejects.toMatchObject({code:'projection_predecessor_mismatch'});
    const t1=v2(4,r1.sha256,transition),r4=await receiver.receiveV2(t1);
    expect(r4).toMatchObject({schemaVersion:2,contract:'rockdb.projection-receipt.v2',revision:4,skippedRevisions:2,nodeCount:3});
    expect(await receiver.receiveV2(t1)).toEqual(r4);
    await expect(receiver.receiveV2({...t1,nodes:[context,approved(scouted,'SCOUTED')].map(n=>({...n,rootIds:n.context?[scouted]:n.rootIds}))})).rejects.toMatchObject({code:'projection_idempotency_conflict'});
    expect((await pool.query('SELECT contract_version,skipped_revisions,transition_cutover_id FROM catalog.rockdev_projection_snapshots WHERE snapshot_id=$1',[t1.snapshotId])).rows[0])
      .toEqual({contract_version:2,skipped_revisions:['2','3'],transition_cutover_id:cutoverId});
    expect((await pool.query('SELECT contract_version FROM catalog.rockdev_projection_snapshots WHERE snapshot_id=$1',[first.snapshotId])).rows[0].contract_version).toBe(1);
    // Approved places are explorable at their own stage; the selected identity opens the exact item.
    const items=(await explorer.page({source:'ROCKDEV'},['PUBLIC'])).items;
    expect(items.map(i=>[i.subjectId,i.lifecycle]).sort()).toEqual([[area,'DEVELOPMENT_STARTED'],[scouted,'SCOUTED'],[started,'DEVELOPMENT_STARTED']].sort());
    expect(await explorer.detail(`rockdev:${sourceId}:${scouted}`,['PUBLIC'])).toMatchObject({subjectId:scouted,sourceId,lifecycle:'SCOUTED',context:false});
    // A second transition is refused; afterwards strict v2 chaining applies.
    await expect(receiver.receiveV2(v2(5,r4.sha256,{...transition,confirmedRevision:4,confirmedSha256:r4.sha256,skippedRevisions:[]}))).rejects.toMatchObject({code:'projection_predecessor_mismatch'});
    await expect(receiver.receiveV2(v2(6,r4.sha256,null))).rejects.toMatchObject({code:'projection_predecessor_mismatch'});
    await expect(receiver.receiveV2(v2(5,r1.sha256,null))).rejects.toMatchObject({code:'projection_predecessor_mismatch'});
    const next={...v2(5,r4.sha256,null),nodes:[{...context,rootIds:[scouted]},approved(scouted,'SCOUTED')]},r5=await receiver.receiveV2(next);
    expect(r5).toMatchObject({revision:5,skippedRevisions:0,nodeCount:2});
    await expect(explorer.detail(`rockdev:${sourceId}:${started}`,['PUBLIC'])).rejects.toMatchObject({statusCode:404});
    expect((await status()).head).toEqual({snapshotId:next.snapshotId,revision:5,sha256:r5.sha256,contract:'rockdev.catalog-projection.v2'});
    expect(await receiver.cutover(cutover)).toEqual(fenced);
    const audit=(await pool.query(`SELECT action,detail FROM audit.events WHERE actor_service='rockdev.projection' AND (target_id=$1 OR detail->>'sourceId'=$1) ORDER BY id`,[sourceId])).rows;
    expect(audit.map(a=>a.action)).toEqual(['rockdb.projection.received','rockdb.projection.cutover','rockdb.projection.received','rockdb.projection.received']);
    expect(audit[2].detail).toMatchObject({contract:'rockdev.catalog-projection.v2',cutoverId,skippedRevisions:[2,3]});
    await expect(pool.query('DELETE FROM catalog.rockdev_projection_cutovers WHERE source_id=$1',[sourceId])).rejects.toThrow('immutable');
  });
  it('fences a source without history and accepts a first v2 snapshot from an empty head',async()=>{
    await resetReceiver();
    const sourceId=randomUUID(),cutoverId=randomUUID(),root=randomUUID(),now=new Date().toISOString();
    const receipt=await receiver.cutover({schemaVersion:1,contract:'rockdb.projection-cutover.v1',sourceId,cutoverId,acceptedContract:'rockdev.catalog-projection.v2'});
    expect(receipt.head).toBeNull();
    const payload:RockdevCatalogProjectionV2={schemaVersion:2,contract:'rockdev.catalog-projection.v2',sourceId,snapshotId:randomUUID(),revision:1,previousSha256:null,createdAt:now,
      transition:{fromContract:'rockdev.catalog-projection.v1',cutoverId,confirmedRevision:0,confirmedSha256:null,skippedRevisions:[]},
      nodes:[{id:root,parentId:null,kind:'BOULDER',name:'Unvisited block',description:'',lifecycle:'DEVELOPMENT_STARTED',rootIds:[root],context:false,geometry:null,extent:null,revision:1,
        updatedAt:now,details:{},media:[],provenance:{source:'DIRECT',scannerDerived:false},publication:{approvalId:randomUUID(),approvedRevision:1,approvedAt:now,origin:'CURATOR'}}]};
    expect(await receiver.receiveV2(payload)).toMatchObject({revision:1,skippedRevisions:0,nodeCount:1});
    expect((await explorer.detail(`rockdev:${sourceId}:${root}`,['PUBLIC'])).lifecycle).toBe('DEVELOPMENT_STARTED');
  });
  it('filters Rockingest claims before search, spatial counts and offline snapshots',async()=>{
    const example=JSON.parse(readFileSync(new URL('../../../packages/contracts/schemas/spatial-facts.fixtures.v1.json',import.meta.url),'utf8')).wire.payload;
    const ledger=new ReviewedFactLedger(writer),sourceIds:string[]=[];
    for(const visibility of ['PUBLIC','MEMBERS']){
      const p=structuredClone(example);p.sourceId=randomUUID();p.idempotencyKey=randomUUID();
      const fact=p.facts[0];fact.revisionId=randomUUID();fact.visibility=visibility;
      fact.factSha256=factDigest(reviewedFactHashInput(fact));fact.approval.factSha256=fact.factSha256;
      await ledger.receive(ApprovedFactsEnvelopeV2Schema.parse(p),randomUUID());sourceIds.push(p.sourceId);
    }
    // Generated containing areas also carry the source identity. Count the
    // actual source subjects while the complete response still checks secrecy.
    const mine=<T extends {sourceId:string;subjectId:string}>(items:T[])=>items.filter(item=>sourceIds.includes(item.sourceId)&&item.subjectId===example.facts[0].sourceSubjectId);
    const page=await explorer.page({source:'CLIMBING_INGEST',limit:5000},['PUBLIC']),shown=mine(page.items);
    expect(shown).toHaveLength(1);expect(shown[0]?.sourceId).toBe(sourceIds[0]);
    const all=await explorer.page({source:'CLIMBING_INGEST',limit:5000},['PUBLIC','MEMBERS']);expect(mine(all.items)).toHaveLength(2);
    expect(new Set(mine(all.items).map(i=>i.id)).size).toBe(2);
    expect(mine((await explorer.page({source:'CLIMBING_INGEST',bounds:'-180,-85,180,85',limit:5000},['PUBLIC'])).items)).toHaveLength(1);
    const hidden=all.items.find(i=>i.sourceId===sourceIds[1])!;
    await expect(explorer.detail(hidden.id,['PUBLIC'])).rejects.toMatchObject({statusCode:404});
    expect((await explorer.snapshot({within:hidden.id},['PUBLIC'])).items).toEqual([]);
    expect(JSON.stringify(page)).not.toContain(sourceIds[1]);
  });
  it('uses exact source bindings once, preserves source facts and resolves existing source links',async()=>{
    await resetReceiver();
    const example=JSON.parse(readFileSync(new URL('../../../packages/contracts/schemas/spatial-facts.fixtures.v1.json',import.meta.url),'utf8')).wire.payload;
    const payload=structuredClone(example);payload.sourceId=randomUUID();payload.idempotencyKey=randomUUID();
    const fact=payload.facts[0];fact.revisionId=randomUUID();fact.visibility='MEMBERS';
    fact.factSha256=factDigest(reviewedFactHashInput(fact));fact.approval.factSha256=fact.factSha256;
    await new ReviewedFactLedger(writer).receive(ApprovedFactsEnvelopeV2Schema.parse(payload),randomUUID());
    const alias=`climbing_ingest:${payload.sourceId}:${fact.sourceSubjectId}`,sourceId=randomUUID(),id=randomUUID(),unrelated=randomUUID(),now=new Date().toISOString();
    expect((await explorer.detail(alias,['MEMBERS'])).source).toBe('CLIMBING_INGEST');
    const node:ProjectionNodeV1={id,parentId:null,kind:'SECTOR',name:'Exact binding fixture',description:'Locally edited',lifecycle:'DEVELOPMENT_ADVANCED',
      rootIds:[id],context:false,geometry:fact.value.normalized.geometry,extent:null,revision:1,updatedAt:now,
      details:{sourceBinding:{schemaVersion:1,sourceSystem:'CLIMBING_INGEST',sourceId:payload.sourceId,sourceSubjectId:fact.sourceSubjectId}},media:[],provenance:{source:'CATALOG',scannerDerived:false}};
    await receiver.receive({schemaVersion:1,contract:'rockdev.catalog-projection.v1',sourceId,snapshotId:randomUUID(),revision:1,previousSha256:null,createdAt:now,
      nodes:[node,{...node,id:unrelated,rootIds:[unrelated],details:{}}]});
    const page=await explorer.page({q:'Exact binding fixture'},['MEMBERS']);
    expect(page.total).toBe(2); // Same names and geometry do not merge the unrelated record.
    const resolved=await explorer.detail(alias,['MEMBERS']);expect(resolved.id).toBe(`rockdev:${sourceId}:${id}`);
    expect(resolved.description).toBe('Locally edited');expect(resolved.provenance.sourceFacts).toHaveLength(1);
    expect((await explorer.page({q:'Exact binding fixture',source:'CLIMBING_INGEST'},['MEMBERS'])).total).toBe(1);
    expect((await explorer.detail(`rockdev:${sourceId}:${id}`,['PUBLIC'])).provenance.sourceFacts).toBeUndefined();
    expect((await explorer.snapshot({within:alias},['MEMBERS'])).items.filter(item=>item.id===resolved.id)).toHaveLength(1);
  });

  it('accepts stage publication and filters empty boulders consistently without losing offline records',async()=>{
    await resetReceiver();
    const sourceId=randomUUID(),cutoverId=randomUUID(),area=randomUUID(),empty=randomUUID(),full=randomUUID(),problem=randomUUID(),now=new Date().toISOString();
    await receiver.cutover({schemaVersion:1,contract:'rockdb.projection-cutover.v1',sourceId,cutoverId,acceptedContract:'rockdev.catalog-projection.v2'});
    const make=(id:string,parentId:string|null,kind:ProjectionNodeV2['kind'],context:boolean,rootIds:string[]):ProjectionNodeV2=>({id,parentId,kind,name:'Photo stage '+id,description:'',
      lifecycle:kind==='PROBLEM'?null:'DEVELOPMENT_STARTED',context,rootIds,geometry:kind==='PROBLEM'?null:{type:'Point',coordinates:[-8.4,40.1]},extent:null,revision:1,updatedAt:now,details:{},
      media:kind==='BOULDER'?[{id:randomUUID(),kind:'PHOTO',sha256:'a'.repeat(64),byteSize:2048,mimeType:'image/jpeg',status:'READY',revisionId:null,attribution:'Fixture'}]:[],
      provenance:{source:'DIRECT',scannerDerived:false},publication:context?null:{approvalId:randomUUID(),approvedRevision:1,approvedAt:now,origin:'STAGE_AUTOMATIC'}});
    const payload:RockdevCatalogProjectionV2={schemaVersion:2,contract:'rockdev.catalog-projection.v2',sourceId,snapshotId:randomUUID(),revision:1,previousSha256:null,createdAt:now,
      transition:{fromContract:'rockdev.catalog-projection.v1',cutoverId,confirmedRevision:0,confirmedSha256:null,skippedRevisions:[]},
      nodes:[make(area,null,'AREA',true,[empty,full]),make(empty,area,'BOULDER',false,[empty]),make(full,area,'BOULDER',false,[full]),make(problem,full,'PROBLEM',true,[full])]};
    await receiver.receiveV2(payload);
    for(const extra of [{mode:'FLAT'},{mode:'TREE',parent:`rockdev:${sourceId}:${area}`},{related:`rockdev:${sourceId}:${area}`}]){
      const filtered=await explorer.page({...extra,hideEmptyBoulders:true,source:'ROCKDEV'},['PUBLIC'],true);
      expect(filtered.items.filter(i=>i.kind==='BOULDER').map(i=>i.subjectId)).toEqual([full]);
      const all=await explorer.page({...extra,hideEmptyBoulders:false,source:'ROCKDEV'},['PUBLIC'],true);
      expect(all.items.filter(i=>i.kind==='BOULDER').map(i=>i.subjectId).sort()).toEqual([empty,full].sort());
    }
    const snapshot=await explorer.snapshot({within:`rockdev:${sourceId}:${area}`,hideEmptyBoulders:true},['PUBLIC']);
    expect(snapshot.items.find(i=>i.subjectId===empty)).toMatchObject({hasProblems:false});
    expect(snapshot.items.find(i=>i.subjectId===full)).toMatchObject({hasProblems:true});
  });

});
