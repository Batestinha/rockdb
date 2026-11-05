import {sourceSubjectPlace,sourceSubjectSql} from '@topomare/rockexplorer/source-subject';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {afterAll,beforeAll,describe,it,expect,vi} from 'vitest';
import {ApprovedFactsEnvelopeV2Schema,reviewedFactHashInput,type ApprovedFactsEnvelopeV2,type ReviewedFactRevisionV1} from '@topomare/rockdb-contracts';
import {createDatabasePool,type DatabasePool} from '../src/database.js';
import {ExplorerService} from '../src/explorer-service.js';
import {ReviewedFactLedger,factDigest} from '../src/reviewed-fact-ledger.js';
import {nameCreatedPlaces,rebuildSourcePlaceTree} from '../src/source-place-tree.js';
import {ApprovedFactDeliveryV2Service,HttpApprovedSourceV2Verifier} from '../src/approved-fact-delivery-v2.js';
import {createHash} from 'node:crypto';
const example=JSON.parse(readFileSync(new URL('../../../packages/contracts/schemas/spatial-facts.fixtures.v1.json',import.meta.url),'utf8')).wire.payload;
const url=process.env.ROCKDB_TEST_DATABASE_URL;
function seal(fact:ReviewedFactRevisionV1){fact.factSha256=factDigest(reviewedFactHashInput(fact));fact.approval.factSha256=fact.factSha256;return fact;}
function fixture(){const p=structuredClone(example);p.sourceId=randomUUID();p.idempotencyKey=randomUUID();p.facts[0].revisionId=randomUUID();
  p.facts[0].visibility='PUBLIC';seal(p.facts[0]);return ApprovedFactsEnvelopeV2Schema.parse(p);}
function next(payload:ApprovedFactsEnvelopeV2,update:(fact:ReviewedFactRevisionV1)=>void){const p=structuredClone(payload);p.idempotencyKey=randomUUID();
  for(const fact of p.facts){fact.previousRevisionId=fact.revisionId;fact.revisionId=randomUUID();fact.revision++;update(fact);seal(fact);}return p;}
describe.skipIf(!url)('reviewed source fact ledger on PostgreSQL',()=>{
  let pool:DatabasePool,ledger:ReviewedFactLedger;
  beforeAll(()=>{if(!/unattended|rockdb_test/.test(new URL(url!).pathname))throw new Error('Use an isolated unattended test database');pool=createDatabasePool(url!);ledger=new ReviewedFactLedger(pool);});
  afterAll(async()=>{if(pool)await pool.end();});
  it('reaches the same name, position and parent as the rule Rockdev follows',async()=>{
    const at=(x:number,metres:number|null,sequence:number,extra:Record<string,unknown>={},subjectKind='boulder')=>({sequence,subjectKind,field:'spatial_observation',
      value:{role:'subject_position',normalized:{geometry:{type:'Point',coordinates:[x,38]}},positionalUncertainty:metres===null?null:{horizontalMetres:metres},raw:{basis:'source_geometry'},extent:null,...extra}});
    const plain=(field:string,value:unknown,sequence:number,subjectKind='boulder')=>({sequence,subjectKind,field,value});
    const polygon={type:'Polygon',coordinates:[[[0,0],[1,0],[1,1],[0,0]]]};
    const cases=[[at(1,10,1),at(2,73.5,2),at(3,3000,3)],[at(1,10,1),at(2,10,2)],[at(1,null,1,{raw:{basis:'printed_coordinates'}}),at(2,10,2)],[at(1,null,1),at(2,3000,2)],
      [at(9,1,5,{role:'area_reference'})],[at(9,1,5,{role:'area_reference'},'sector')],[at(9,1,5,{role:'area_reference'},'sector'),at(1,3000,1,{},'sector')],
      [plain('name','Bikini',2),plain('source_label','J',1)],[plain('source_name','Printed',1)],[plain('source_label','A',1)],[plain('map_position',{},1)],
      [plain('name',{type:'source_alternatives',value:null},1)],[plain('source_label','N',1,'sector')],
      [plain('grade','7a+',2),plain('grade','6b+',4),plain('grade',{type:'source_alternatives',values:['6c','7a']},5)],
      [plain('description',{type:'not_available'},6),plain('description',' Stand start ',3),plain('notes','Fallback',7)],
      [plain('description',{type:'not_available'},6),plain('notes',' Note ',7)],
      [plain('subject_relation',{relation:'parent',targetSourceSubjectId:'a'},2),plain('subject_relation',{relation:'parent',targetSourceSubjectId:'z'},1)],
      [at(1,1,1,{subject:{parentSourceSubjectId:'s'}})],[at(1,1,1,{extent:polygon})],[at(1,1,1,{extent:polygon}),plain('spatial_observation',{role:'boundary',normalized:{geometry:polygon}},2)]];
    for(const facts of cases){
      const rows=facts.map(item=>({subject_kind:item.subjectKind,field:item.field,sequence:item.sequence,fact:{value:item.value}}));
      const sql=(await pool.query(`SELECT ${sourceSubjectSql.name} name,${sourceSubjectSql.parentId} parent,${sourceSubjectSql.position} position,${sourceSubjectSql.footprint} footprint,
        ${sourceSubjectSql.grade} grade,${sourceSubjectSql.description} description
        FROM jsonb_to_recordset($1::jsonb) AS t(subject_kind text,field text,sequence bigint,fact jsonb)`,[JSON.stringify(rows)])).rows[0];
      const rule=sourceSubjectPlace(facts);
      expect({name:sql.name,parent:sql.parent,position:sql.position,footprint:sql.footprint}).toEqual({name:rule.name,parent:rule.parentId,position:rule.position,footprint:rule.footprint});
      expect({grade:sql.grade,description:sql.description}).toEqual({grade:rule.grade,description:rule.description});
    }
  });
  it('accepts the actual synthetic Rockingest approval output and keeps sector evidence for members',async()=>{
    const producer=JSON.parse(readFileSync(new URL('./fixtures/rockingest-reviewed-sector.json',import.meta.url),'utf8'));
    // Rockingest delivers to members now that private facts are gone; the fixture predates that.
    for(const fact of producer.payload.facts){fact.visibility='MEMBERS';seal(fact);}
    const payload=ApprovedFactsEnvelopeV2Schema.parse(producer.payload);
    producer.authorization.payloadSha256=factDigest(payload);
    expect(factDigest(payload)).toBe(producer.authorization.payloadSha256);
    expect(createHash('sha256').update(producer.sourceText).digest('hex')).toBe(payload.sourceSha256);
    const {evidenceSha256,...original}=producer.seal;
    expect(factDigest(original)).toBe(evidenceSha256);
    const now=Date.now(),fresh={...original,payloadSha256:factDigest(payload),generatedAt:new Date(now).toISOString(),expiresAt:new Date(now+120000).toISOString()};
    const fetcher=vi.fn(async()=>new Response(JSON.stringify({...fresh,evidenceSha256:factDigest(fresh)})));
    vi.stubGlobal('fetch',fetcher);
    try{
      const service=new ApprovedFactDeliveryV2Service(pool,{verify:async(id,p,hash)=>{
        expect(id).toBe(producer.authorization.id);expect(hash).toBe(producer.authorization.payloadSha256);
        expect(p.submittedByUserId).toBe(producer.authorization.approvingUserId);
      }},new HttpApprovedSourceV2Verifier('https://synthetic-rockingest.test','synthetic-proof',1000),{
        verify:async refs=>{expect(refs).toEqual([{kind:'SOURCE_DOCUMENT',reference:`sha256:${payload.sourceSha256}`,
          citation:JSON.stringify({sourceDocumentId:payload.sourceDocumentId})}]);},
      });
      const receipt=await service.receive({schemaVersion:2,contract:'catalog.approved-delivery.v2',authorizationId:producer.authorization.id,payload});
      expect(receipt.revisionIds).toEqual(payload.facts.map(f=>f.revisionId));expect(fetcher).toHaveBeenCalledTimes(2);
      const memberFeed=await ledger.feed({bbox:'-9.2,38.4,-9,38.5'},['PUBLIC','MEMBERS']);
      const fact=memberFeed.items.find(i=>i.sourceId===payload.sourceId)?.fact;
      expect(fact?.value).toMatchObject({subject:{kind:'sector'},role:'area_reference',extent:null,positionalUncertainty:null});
      expect((await ledger.feed({},['PUBLIC'])).items.some(i=>i.sourceId===payload.sourceId)).toBe(false);
    }finally{vi.unstubAllGlobals();}
  });
  it('shows the same latest scalar text as the editor while retaining competing approved claims',async()=>{
    const p=fixture(),base=p.facts[0]!,subject='conflicting-climb';
    const claim=(field:string,value:unknown,suffix:string)=>{
      const f=structuredClone(base);Object.assign(f,{subjectKind:'problem',sourceSubjectId:subject,field,value,
        observationId:subject+':'+suffix,revisionId:randomUUID()});return seal(f);
    };
    p.facts.push(claim('name','Conflicting climb','name'),
      claim('subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:base.sourceSubjectId},'parent'),
      claim('grade','7a+','grade-01'),claim('grade','6b+','grade-02'),
      claim('grade',{type:'source_alternatives',values:['6c','7a']},'grade-03'),
      claim('description','Readable source description','description-01'),
      claim('description',{type:'not_available'},'description-02'));
    await ledger.receive(p,randomUUID());
    const shown=await new ExplorerService(pool).detail(`climbing_ingest:${p.sourceId}:${subject}`,['PUBLIC']);
    expect(shown.description).toBe('Readable source description');expect(shown.details.grade).toBe('6b+');
    const evidence=shown.provenance.facts as Array<{field:string;value:unknown}>;
    expect(evidence.filter(f=>f.field==='grade').map(f=>f.value)).toEqual(expect.arrayContaining(['7a+','6b+',{type:'source_alternatives',values:['6c','7a']}]));
  });
  it('accepts sector-only geography and exposes it immediately without source curation',async()=>{
    const p=fixture(),authorization=randomUUID(),receipt=await ledger.receive(p,authorization);
    expect(await ledger.receive(p,authorization)).toEqual(receipt);
    const page=await ledger.feed({bbox:'-10,38,-9,39'},['PUBLIC']);
    expect(page.items.find(i=>i.sourceId===p.sourceId)?.fact?.subjectKind).toBe('sector');
    expect((await pool.query('SELECT count(*)::int AS n FROM catalog.reviewed_fact_revisions WHERE source_id=$1',[p.sourceId])).rows[0].n).toBe(1);
    await expect(pool.query('UPDATE catalog.reviewed_fact_revisions SET field=$1 WHERE source_id=$2',['grade',p.sourceId])).rejects.toThrow('immutable');
    await expect(pool.query('DELETE FROM catalog.reviewed_fact_deliveries WHERE id=$1',[receipt.id])).rejects.toThrow('immutable');
  });
  it('rejects missing predecessors and divergent revisions, then accepts ordered correction and retraction',async()=>{
    const p=fixture(),corrected=next(p,f=>{(f.value as any).normalized.geometry.coordinates=[-8,40];});
    await expect(ledger.receive(corrected,randomUUID())).rejects.toMatchObject({code:'fact_predecessor_missing'});
    const first=await ledger.receive(p,randomUUID());await ledger.receive(corrected,randomUUID());
    const moved=await ledger.feed({after:first.through,bbox:'-10,38,-9,39'},['PUBLIC']);
    expect(moved.items.some(i=>i.sourceId===p.sourceId&&i.fact?.revision===2)).toBe(true);
    const withdrawal=next(corrected,f=>{f.operation='retract';f.value=null;f.retractionReason='Corrected source withdrew the claim';});
    await ledger.receive(withdrawal,randomUUID());
    const replay={...p,idempotencyKey:randomUUID()};await ledger.receive(replay,randomUUID());
    expect((await pool.query('SELECT operation,revision FROM catalog.current_reviewed_facts WHERE source_id=$1',[p.sourceId])).rows[0]).toMatchObject({operation:'retract',revision:3});
    const conflict=structuredClone(p);conflict.idempotencyKey=randomUUID();conflict.facts[0]!.verificationNote='Changed under same revision';seal(conflict.facts[0]!);
    await expect(ledger.receive(conflict,randomUUID())).rejects.toMatchObject({code:'fact_revision_conflict'});
  });
  it('withdraws public cache entries when visibility becomes members only without leaking new values',async()=>{
    const p=fixture(),first=await ledger.receive(p,randomUUID());
    const hidden=next(p,f=>{f.visibility='MEMBERS';f.verificationNote='Members corrected observation';});
    await ledger.receive(hidden,randomUUID());
    const publicPage=await ledger.feed({after:first.through},['PUBLIC']);
    expect(publicPage.items.find(i=>i.sourceId===p.sourceId)).toMatchObject({unavailable:true,fact:null});
    expect(JSON.stringify(publicPage)).not.toContain('Members corrected observation');
    const memberPage=await ledger.feed({after:first.through},['PUBLIC','MEMBERS']);
    expect(memberPage.items.find(i=>i.sourceId===p.sourceId)?.fact?.verificationNote).toBe('Members corrected observation');
    const all=await ledger.feed({},['PUBLIC']);expect(all.items.filter(i=>i.sourceId===p.sourceId).every(i=>i.fact===null)).toBe(true);
  });
  it('retains conflicting claims from different sources and never launders scanner ancestry',async()=>{
    const p=fixture(),other=fixture();(other.facts[0]!.value as any).normalized.geometry.coordinates=[-9.5,38.5];seal(other.facts[0]!);
    p.facts[0]!.derivation={origin:'SCANNER',recipe:'test',inputs:[],scannerDerived:true};seal(p.facts[0]!);
    await ledger.receive(p,randomUUID());await ledger.receive(other,randomUUID());
    const changed=next(p,f=>{f.derivation={origin:'FIELD',recipe:'test',inputs:[],scannerDerived:false};});
    await expect(ledger.receive(changed,randomUUID())).rejects.toMatchObject({code:'fact_lineage_conflict'});
    const derived=fixture();derived.facts[0]!.derivation.inputs=[{sourceSystem:p.sourceSystem,sourceId:p.sourceId,observationId:p.facts[0]!.observationId,revisionId:p.facts[0]!.revisionId}];seal(derived.facts[0]!);
    await expect(ledger.receive(derived,randomUUID())).rejects.toMatchObject({code:'fact_lineage_conflict'});
    expect((await pool.query('SELECT count(*)::int AS n FROM catalog.current_reviewed_facts WHERE source_id=ANY($1::uuid[])',[[p.sourceId,other.sourceId]])).rows[0].n).toBe(2);
  });
  it('paginates a fixed snapshot and includes an unlocated child linked to a located sector',async()=>{
    const p=fixture(),base=p.facts[0]!,relation=structuredClone(base);
    Object.assign(relation,{sourceSubjectId:'boulder:no-gps',subjectKind:'boulder',observationId:'boulder:no-gps:parent',revisionId:randomUUID(),field:'subject_relation',
      value:{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:base.sourceSubjectId}});
    seal(relation);p.facts.push(relation);await ledger.receive(p,randomUUID());
    const one=await ledger.feed({limit:1,bbox:'-10,38,-9,39'},['PUBLIC']);const seen=[...one.items];let page=one;
    const later=fixture();await ledger.receive(later,randomUUID());
    for(let attempts=0;page.hasMore&&attempts<100;attempts++){page=await ledger.feed({after:page.nextAfter,through:one.through,limit:1,bbox:'-10,38,-9,39'},['PUBLIC']);seen.push(...page.items);}
    expect(page.hasMore).toBe(false);expect(new Set(seen.map(i=>i.sequence)).size).toBe(seen.length);
    expect(seen.some(i=>i.sourceId===later.sourceId)).toBe(false);
    expect(seen.find(i=>i.sourceId===p.sourceId&&i.fact?.subjectKind==='boulder')?.fact?.value).toMatchObject({relation:'parent'});
  });
  it('leaves fact-by-fact evidence out of the map, keeping it for details and offline',async()=>{
    const p=fixture();await ledger.receive(p,randomUUID());
    const explorer=new ExplorerService(pool),found=(page:{items:Array<{sourceId:string;provenance:Record<string,unknown>;geometry:unknown;name:string}>})=>page.items.find(i=>i.sourceId===p.sourceId)!;
    const query={mode:'FLAT',limit:5000};
    const full=found(await explorer.page(query,['PUBLIC'])),map=found(await explorer.page(query,['PUBLIC'],false,true));
    expect(full.provenance.facts).toBeDefined();
    expect(map.provenance.facts).toBeUndefined();expect(map.provenance.sourceFacts).toBeUndefined();
    expect(map.provenance.documents).toBeDefined();
    expect(map.geometry).toEqual(full.geometry);expect(map.name).toBe(full.name);
  });
  it('names a place by what is printed and never by its identifier',async()=>{
    const p=fixture(),position=p.facts[0]!;
    const fact=(subject:string,field:string,value:string)=>{const f=structuredClone(position);Object.assign(f,{field,value,sourceSubjectId:subject,subjectKind:'boulder',observationId:subject+'-'+field,revisionId:randomUUID()});seal(f);return f;};
    const kind=(subject:string)=>{const f=structuredClone(position);Object.assign(f,{field:'subject_relation',value:{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:position.sourceSubjectId},sourceSubjectId:subject,subjectKind:'boulder',observationId:subject+'-parent',revisionId:randomUUID()});seal(f);return f;};
    p.facts.push(fact('named','name','Printed Name'),fact('source-named','source_name','Source Name'),fact('labelled','source_label','C'),kind('bare'));
    await ledger.receive(p,randomUUID());
    const page=await new ExplorerService(pool).page({mode:'FLAT',limit:5000},['PUBLIC']);
    const name=(subject:string)=>page.items.find(i=>i.sourceId===p.sourceId&&i.subjectId===subject)?.name;
    expect(name('named')).toBe('Printed Name');expect(name('source-named')).toBe('Source Name');
    expect(name('labelled')).toBe('Boulder C');expect(name('bare')).toBe('Unnamed boulder');
  });
  it('puts a place from a source at the centre of its boulders, not where a source point says',async()=>{
    const p=fixture(),base=p.facts[0]!;
    const make=(subject:string,kind:string,field:string,value:unknown)=>{const f=structuredClone(base);Object.assign(f,{field,value,sourceSubjectId:subject,subjectKind:kind,observationId:subject+'-'+field,revisionId:randomUUID()});seal(f);return f;};
    const at=(subject:string,kind:string,x:number)=>{const value=structuredClone(base.value) as any;value.role='subject_position';value.subject={...value.subject,sourceSubjectId:subject,kind};value.normalized.geometry={type:'Point',coordinates:[x,38.5]};return make(subject,kind,'spatial_observation',value);};
    const within=(subject:string,kind:string,parent:string)=>make(subject,kind,'subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:parent});
    p.facts=[make('middle-area','area','name','Middle Area'),at('middle-area','area',-9.9),make('middle-sector','sector','name','Middle Sector'),at('middle-sector','sector',-9.8),within('middle-sector','sector','middle-area'),
      make('middle-a','boulder','name','Middle A'),at('middle-a','boulder',-9.0),within('middle-a','boulder','middle-sector'),make('middle-b','boulder','name','Middle B'),at('middle-b','boulder',-9.2),within('middle-b','boulder','middle-sector')];
    await ledger.receive(p,randomUUID());
    const items=(await new ExplorerService(pool).page({mode:'FLAT',limit:5000},['PUBLIC'])).items,x=(name:string)=>(items.find(item=>item.name===name)!.geometry as {coordinates:number[]}).coordinates[0]!;
    const west=(name:string)=>Math.min(...(items.find(item=>item.name===name)!.extent as {coordinates:number[][][]}).coordinates[0]!.map(point=>point[0]!));
    for(const name of ['Middle Sector','Middle Area','Middle A'])expect(items.find(item=>item.name===name)!.lifecycle).toBe('DEVELOPMENT_ADVANCED');
    expect(west('Middle Sector')).toBeLessThan(-9.2);expect(west('Middle Sector')).toBeGreaterThan(-9.2001);
    expect(x('Middle Sector')).toBeCloseTo(-9.1,6);expect(x('Middle Area')).toBeCloseTo(-9.1,6);expect(x('Middle A')).toBeCloseTo(-9.0,6);
  });
  it('takes a correction of what a subject is, and shows it as corrected',async()=>{
    const p=fixture(),base=p.facts[0]!;
    const make=(subject:string,kind:string,field:string,value:unknown)=>{const f=structuredClone(base);Object.assign(f,{field,value,sourceSubjectId:subject,subjectKind:kind,observationId:subject+'-'+field,revisionId:randomUUID()});seal(f);return f;};
    p.facts=[make('lettered-rock','sector','name','Lettered Rock')];
    await ledger.receive(p,randomUUID());
    await ledger.receive(next(p,fact=>{fact.subjectKind='boulder';}),randomUUID());
    const found=(await new ExplorerService(pool).page({mode:'FLAT',limit:5000},['PUBLIC'])).items.find(item=>item.name==='Lettered Rock')!;
    expect(found.kind).toBe('BOULDER');
  });
  it('shows one region when several sources name it, with every area under it',async()=>{
    const book=(region:string,regionName:string,area:string)=>{const p=fixture(),base=p.facts[0]!;
      const make=(subject:string,kind:string,field:string,value:unknown)=>{const f=structuredClone(base);Object.assign(f,{field,value,sourceSubjectId:subject,subjectKind:kind,observationId:subject+'-'+field,revisionId:randomUUID()});seal(f);return f;};
      p.facts=[make(region,'region','name',regionName),make(area,'area','name',area),make(area,'area','subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:region})];return p;};
    const first=book('range-a','Serra Partilhada','Area One'),second=book('range-b','serra partilhada','Area Two'),other=book('range-c','Outra Costa','Area Three');
    for(const p of [first,second,other])await ledger.receive(p,randomUUID());
    const items=(await new ExplorerService(pool).page({mode:'FLAT',limit:5000},['PUBLIC'])).items,find=(name:string)=>items.filter(item=>item.name.toLowerCase()===name);
    expect(find('serra partilhada')).toHaveLength(1);
    const region=find('serra partilhada')[0]!;
    expect(find('area one')[0]!.parentId).toBe(region.id);expect(find('area two')[0]!.parentId).toBe(region.id);
    expect(find('area three')[0]!.parentId).toBe(find('outra costa')[0]!.id);
  });
  it('gives a stray boulder a created sector, area and region on the map, with a name from the map once known',async()=>{
    const p=fixture(),base=p.facts[0]!;
    const make=(subject:string,kind:string,field:string,value:unknown)=>{const f=structuredClone(base);Object.assign(f,{field,value,sourceSubjectId:subject,subjectKind:kind,observationId:subject+'-'+field,revisionId:randomUUID()});seal(f);return f;};
    const at=structuredClone(base.value) as any;at.role='subject_position';at.subject={...at.subject,sourceSubjectId:'stray-boulder',kind:'boulder'};at.normalized.geometry={type:'Point',coordinates:[-6.5,41.5]};
    p.facts=[make('stray-boulder','boulder','name','Stray Rock'),make('stray-boulder','boulder','spatial_observation',at)];
    await ledger.receive(p,randomUUID());
    const service=new ExplorerService(pool),chain=async()=>{const items=(await service.page({mode:'FLAT',limit:5000},['PUBLIC'])).items,up=(item:typeof items[number])=>items.find(other=>other.id===item.parentId)!;
      const boulder=items.find(item=>item.name==='Stray Rock')!,sector=up(boulder),area=up(sector),region=up(area);return {boulder,sector,area,region};};
    const first=await chain();
    expect([first.sector.kind,first.area.kind,first.region.kind]).toEqual(['SECTOR','AREA','REGION']);
    expect(first.sector.lifecycle).toBe('DEVELOPMENT_ADVANCED');
    const asked:unknown[][]=[];
    expect(await nameCreatedPlaces(pool,{rpc:async(_operation:string,args:unknown[]=[])=>{asked.push(args);return {name:args[3]===30000?'Cidade':'Aldeia'} as any;}} as any)).toBe(true);
    await rebuildSourcePlaceTree(pool);
    const named=await chain();
    expect(named.area.name).toBe('Aldeia');expect(named.region.name).toBe('Cidade');expect(named.area.id).toBe(first.area.id);
    expect(asked.length).toBeGreaterThan(1);
  });
  it('keeps one region once Rockdev publishes it for only one of the sources naming it',async()=>{
    const make=(p:ApprovedFactsEnvelopeV2,subject:string,kind:string,field:string,value:unknown)=>{const f=structuredClone(p.facts[0]!);Object.assign(f,{field,value,sourceSubjectId:subject,subjectKind:kind,observationId:subject+'-'+field,revisionId:randomUUID()});seal(f);return f;};
    const parent=(target:string)=>({schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:target});
    const first=fixture(),second=fixture(),[low,high]=[first,second].sort((a,b)=>a.sourceId.localeCompare(b.sourceId)) as [typeof first,typeof first];
    low.facts=[make(low,'shared-low','region','name','Serra Publicada'),make(low,'area-low','area','name','Area Low'),make(low,'area-low','area','subject_relation',parent('shared-low'))];
    high.facts=[make(high,'shared-high','region','name','Serra Publicada'),make(high,'area-high','area','name','Area High'),make(high,'area-high','area','subject_relation',parent('shared-high'))];
    await ledger.receive(low,randomUUID());await ledger.receive(high,randomUUID());
    const service=new ExplorerService(pool),regions=async()=>(await service.page({mode:'FLAT',limit:5000},['PUBLIC'])).items;
    expect((await regions()).filter(item=>item.name==='Serra Publicada')).toHaveLength(1);
    // A photo in the later source publishes its region: it must take over, not become a second one.
    const snapshot=randomUUID(),rockdev=randomUUID(),node=randomUUID();
    await pool.query(`INSERT INTO catalog.rockdev_projection_snapshots(snapshot_id,source_id,revision,sha256,payload,receipt,received_at,contract_version,skipped_revisions) VALUES($1,$2,1,$3,'{}','{}',now(),1,'{}')`,[snapshot,rockdev,createHash('sha256').update(snapshot).digest('hex')]);
    await pool.query(`INSERT INTO catalog.rockdev_explorer_nodes(source_id,id,parent_id,kind,name,root_ids,context,body,snapshot_id)
      VALUES($1,$2,NULL,'REGION','Serra Publicada',ARRAY[$2::uuid],true,$3::jsonb,$4)`,[rockdev,node,JSON.stringify({id:node,parentId:null,kind:'REGION',name:'Serra Publicada',description:'',context:true,lifecycle:null,rootIds:[],revision:1,updatedAt:new Date().toISOString(),geometry:null,extent:null,media:[],provenance:{},details:{sourceBinding:{schemaVersion:'1',sourceSystem:'CLIMBING_INGEST',sourceId:high.sourceId,sourceSubjectId:'shared-high'}}}),snapshot]);
    try{
      const items=await regions(),shown=items.filter(item=>item.name==='Serra Publicada');
      expect(shown.map(item=>item.id)).toEqual(['rockdev:'+rockdev+':'+node]);
      for(const name of ['Area Low','Area High'])expect(items.find(item=>item.name===name)!.parentId).toBe(shown[0]!.id);
    }finally{await pool.query('DELETE FROM catalog.rockdev_explorer_nodes WHERE source_id=$1',[rockdev]);}
  });
  it('keeps a sector inside a sector at the area above it',async()=>{
    const p=fixture(),base=p.facts[0]!;
    const make=(subject:string,kind:string,field:string,value:unknown)=>{const f=structuredClone(base);Object.assign(f,{field,value,sourceSubjectId:subject,subjectKind:kind,observationId:subject+'-'+field,revisionId:randomUUID()});seal(f);return f;};
    const parent=(target:string)=>({schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:target});
    p.facts=[make('nest-area','area','name','Nest Area'),make('nest-top','sector','name','Nest Top'),make('nest-top','sector','subject_relation',parent('nest-area')),
      make('nest-inner','sector','name','Nest Inner'),make('nest-inner','sector','subject_relation',parent('nest-top')),
      make('nest-deep','sector','name','Nest Deep'),make('nest-deep','sector','subject_relation',parent('nest-inner')),
      make('nest-boulder','boulder','name','Nest Boulder'),make('nest-boulder','boulder','subject_relation',parent('nest-inner'))];
    await ledger.receive(p,randomUUID());
    const items=(await new ExplorerService(pool).page({mode:'FLAT',limit:5000},['PUBLIC'])).items,find=(name:string)=>items.find(item=>item.name===name)!;
    for(const name of ['Nest Top','Nest Inner','Nest Deep'])expect(find(name).parentId).toBe(find('Nest Area').id);
    expect(find('Nest Boulder').parentId).toBe(find('Nest Inner').id);
  });
  it('brings a newly located place the children that appear at it, and stops at children with their own position',async()=>{
    const scope={type:'MultiPolygon' as const,coordinates:[[[[-10,38],[-9,38],[-9,39],[-10,39],[-10,38]]]]},scopeRevision=createHash('sha256').update(JSON.stringify(scope)).digest('hex');
    const p=fixture(),position=p.facts[0]!;
    (position.value as any).normalized.geometry.coordinates=[139.7,35.7];seal(position);
    const child=(subject:string,kind:string,parent:string)=>{
      const name=structuredClone(position);Object.assign(name,{field:'name',value:subject+' name',sourceSubjectId:subject,subjectKind:kind,observationId:subject+'-name',revisionId:randomUUID()});seal(name);
      const relation=structuredClone(position);Object.assign(relation,{field:'subject_relation',value:{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:parent},sourceSubjectId:subject,subjectKind:kind,observationId:subject+'-parent',revisionId:randomUUID()});seal(relation);
      return [name,relation];};
    const placed=structuredClone(position);Object.assign(placed,{sourceSubjectId:'placed-child',subjectKind:'boulder',observationId:'placed-position',revisionId:randomUUID()});
    (placed.value as any).subject={...(placed.value as any).subject,sourceSubjectId:'placed-child',kind:'boulder'};(placed.value as any).normalized.geometry.coordinates=[139.8,35.8];seal(placed);
    p.facts.push(...child('climb-a','problem',position.sourceSubjectId),...child('climb-b','problem','climb-a'),...child('placed-child','boulder',position.sourceSubjectId),...child('placed-climb','problem','placed-child'),placed);
    const first=await ledger.receive(p,randomUUID());
    const moved=next({...p,facts:[position]},f=>{(f.value as any).normalized.geometry.coordinates=[-9.5,38.5];});await ledger.receive(moved,randomUUID());
    const feed=await ledger.scopedFeed({after:first.through,scope,scopeRevision});
    const names=feed.hydration.map(i=>i.fact?.value);
    expect(names).toContain('climb-a name');expect(names).toContain('climb-b name');
    expect(names).not.toContain('placed-climb name');
    // Only the sources on this page are read.
    const other=fixture();other.facts[0]!.sourceSubjectId='other-source-subject';(other.facts[0]!.value as any).subject.sourceSubjectId='other-source-subject';(other.facts[0]!.value as any).normalized.geometry.coordinates=[139.7,35.7];seal(other.facts[0]!);
    await ledger.receive(other,randomUUID());
    expect(feed.hydration.some(i=>i.sourceId===other.sourceId)).toBe(false);
  });
  it('hydrates earlier names and unlocated parents when a subject enters a configured workspace',async()=>{
    const scope={type:'MultiPolygon' as const,coordinates:[[[[-10,38],[-9,38],[-9,39],[-10,39],[-10,38]]]]},scopeRevision=createHash('sha256').update(JSON.stringify(scope)).digest('hex');
    const p=fixture(),position=p.facts[0]!;
    (position.value as any).normalized.geometry.coordinates=[139.7,35.7];seal(position);
    const name=structuredClone(position);Object.assign(name,{field:'name',value:'A known place',observationId:'name',revisionId:randomUUID()});seal(name);
    const parent=structuredClone(position);Object.assign(parent,{field:'name',value:'Parent context',sourceSubjectId:'parent-area',subjectKind:'area',observationId:'parent-name',revisionId:randomUUID()});seal(parent);
    const relation=structuredClone(position);Object.assign(relation,{field:'subject_relation',value:{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:'parent-area'},observationId:'parent',revisionId:randomUUID()});seal(relation);
    p.facts.push(name,parent,relation);const first=await ledger.receive(p,randomUUID());
    const moved=next({...p,facts:[position]},f=>{(f.value as any).normalized.geometry.coordinates=[-9.5,38.5];});await ledger.receive(moved,randomUUID());
    const feed=await ledger.scopedFeed({after:first.through,scope,scopeRevision});
    expect(feed.items.filter(i=>i.sourceId===p.sourceId)).toHaveLength(1);
    expect(feed.hydration.some(i=>i.fact?.value==='A known place')).toBe(true);
    expect(feed.hydration.some(i=>i.fact?.value==='Parent context')).toBe(true);
    const outside=next(moved,f=>{(f.value as any).normalized.geometry.coordinates=[139.7,35.7];});await ledger.receive(outside,randomUUID());
    const exits=await ledger.scopedFeed({after:feed.nextAfter,scope,scopeRevision});expect(exits.items.some(i=>i.sourceId===p.sourceId)).toBe(true);
    const withdrawn=next(outside,f=>{f.operation='retract';f.value=null;f.retractionReason='Withdrawn';});await ledger.receive(withdrawn,randomUUID());
    expect((await ledger.scopedFeed({after:exits.nextAfter,scope,scopeRevision})).items.some(i=>i.fact?.operation==='retract')).toBe(true);
    await expect(ledger.scopedFeed({after:0,scope,scopeRevision:'0'.repeat(64)})).rejects.toMatchObject({code:'invalid_scope_revision'});
  });

});
