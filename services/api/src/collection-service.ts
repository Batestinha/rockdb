import {recordActorSnapshot} from './actor-snapshot.js';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {CollectionDefinitionSchema,CollectionIndex,collectionCoverage,canonicalJson,ExplorerItemV1Schema,type CollectionDefinition,type CollectionEditionManifest,type ExplorerItemV1,type CollectionRecord,type CollectionEdition} from '@topomare/rockdb-contracts';
import type {PoolClient} from 'pg';
import type {DatabasePool} from './database.js';
import type {CatalogAuthorization,CatalogActor} from './platform-authorization-provider.js';
import {ExplorerService} from './explorer-service.js';
import {ProjectionError} from './rockdev-projection-service.js';
import type {ExplorerProvider} from './explorer-provider.js';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingMediaDownloadSchema,type ClimbingMediaDownload} from '@topomare/rockexplorer/climbing/media';
import {ClimbingExplorer} from './climbing-explorer.js';
const uuid=z.string().uuid(),sha=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
const collection=(row:Record<string,any>):CollectionRecord=>({id:row.id,definition:CollectionDefinitionSchema.parse(row.definition),version:row.version,createdAt:new Date(row.created_at).toISOString(),updatedAt:new Date(row.updated_at).toISOString()});
const edition=(row:Record<string,any>):CollectionEdition=>({id:row.id,collectionId:row.collection_id,state:row.state,progress:row.progress,error:row.error,createdAt:new Date(row.created_at).toISOString(),manifest:row.manifest});
export class CollectionService{
 constructor(readonly pool:DatabasePool,private readonly provider?:ExplorerProvider,private readonly climbing?:ClimbingClient){}
 async audit(client:Pick<PoolClient,'query'>,actor:CatalogActor,action:string,id:string,detail:unknown={}){
  await recordActorSnapshot(client as DatabasePool,actor);
  await client.query(`INSERT INTO audit.events(actor_user_id,authorization_decision_id,action,target_type,target_id,detail) VALUES($1,$2,$3,'catalog.collection',$4,$5::jsonb)`,[actor.topomareUserId,actor.providerDecisionId,'catalog.collection.'+action,id,JSON.stringify(detail)]);
 }
 async list(auth:CatalogAuthorization){return (await this.pool.query('SELECT * FROM catalog.collections WHERE owner_id=$1 AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1000',[auth.actor.topomareUserId])).rows.map(collection);}
 async owned(id:string,auth:CatalogAuthorization,client:Pick<PoolClient,'query'>=this.pool){
  const row=(await client.query('SELECT * FROM catalog.collections WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL',[uuid.parse(id),auth.actor.topomareUserId])).rows[0];if(!row)throw new ProjectionError('collection_unavailable',404);return collection(row);
 }
 async save(raw:unknown,auth:CatalogAuthorization,id?:string,version?:number){
  const definition=CollectionDefinitionSchema.parse(raw),client=await this.pool.connect();
  try{await client.query('BEGIN');
   const explorer=this.climbing?new ClimbingExplorer(this.climbing,auth.climbingCredential,client):new ExplorerService(client as unknown as DatabasePool);
   for(const place of definition.places){const item=await explorer.detail(place,auth.catalogVisibilities);if(!['REGION','AREA','SECTOR','BOULDER','CLIFF','ROUTE'].includes(item.kind))throw new ProjectionError('Choose regions, areas, sectors or boulders',400);}
   let row;if(id){uuid.parse(id);const result=await client.query(`UPDATE catalog.collections SET definition=$3,version=version+1,updated_at=clock_timestamp() WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL AND version=$4 RETURNING *`,[id,auth.actor.topomareUserId,JSON.stringify(definition),z.number().int().positive().parse(version)]);row=result.rows[0];if(!row)throw new ProjectionError('collection_changed_or_unavailable',409);}
   else{id=randomUUID();row=(await client.query('INSERT INTO catalog.collections(id,owner_id,definition) VALUES($1,$2,$3) RETURNING *',[id,auth.actor.topomareUserId,JSON.stringify(definition)])).rows[0];}
   await this.audit(client,auth.actor,'saved',id,{version:row.version});await client.query('COMMIT');return collection(row);
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
 }
 async remove(id:string,auth:CatalogAuthorization){const client=await this.pool.connect();try{await client.query('BEGIN');await this.owned(id,auth,client);
  await client.query('UPDATE catalog.collections SET deleted_at=clock_timestamp() WHERE id=$1',[id]);
  await client.query(`UPDATE catalog.collection_editions SET deleted_at=clock_timestamp(),quarantine_after=clock_timestamp()+interval '30 days',state=CASE WHEN state IN('QUEUED','BUILDING') THEN 'CANCELLED' ELSE state END WHERE collection_id=$1 AND deleted_at IS NULL`,[id]);
  await client.query(`UPDATE catalog.guidebook_jobs SET deleted_at=clock_timestamp(),quarantine_after=clock_timestamp()+interval '30 days',state=CASE WHEN state IN('QUEUED','BUILDING') THEN 'CANCELLED' ELSE state END WHERE edition_id IN(SELECT id FROM catalog.collection_editions WHERE collection_id=$1) AND deleted_at IS NULL`,[id]);
  await this.audit(client,auth.actor,'deleted',id,{retentionDays:30});await client.query('COMMIT');return {deleted:true};
 }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}
 async editions(id:string,auth:CatalogAuthorization){await this.owned(id,auth);return (await this.pool.query('SELECT * FROM catalog.collection_editions WHERE collection_id=$1 AND owner_id=$2 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1000',[id,auth.actor.topomareUserId])).rows.filter(row=>row.visibilities.every((v:string)=>auth.catalogVisibilities.includes(v as any))).map(edition);}
 async freeze(id:string,auth:CatalogAuthorization){const client=await this.pool.connect();try{await client.query('BEGIN');
  // Serializes account enqueue admission across instances.
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[auth.actor.topomareUserId]);
  const c=await this.owned(id,auth,client),pending=(await client.query(`SELECT count(*)::int n FROM catalog.collection_editions WHERE owner_id=$1 AND state IN('QUEUED','BUILDING') AND deleted_at IS NULL`,[auth.actor.topomareUserId])).rows[0].n;
  if(pending>=3)throw new ProjectionError('Wait for the current collection snapshot',429);
  const eid=randomUUID(),row=(await client.query(`INSERT INTO catalog.collection_editions(id,collection_id,owner_id,definition,visibilities,state,climbing_snapshot) VALUES($1,$2,$3,$4,$5,'QUEUED',$6) RETURNING *`,[eid,id,auth.actor.topomareUserId,JSON.stringify(c.definition),auth.catalogVisibilities,Boolean(this.climbing)])).rows[0];
  if(this.climbing){
   const explorer=new ClimbingExplorer(this.climbing,auth.climbingCredential,client),items=new Map<string,ExplorerItemV1>();
   let revision:string|undefined;
   for(const place of c.definition.places){
    let offset:number|null=0;
    while(offset!==null){
     const snapshot=await explorer.exportPage({within:place,offset,limit:1000});
     if(!snapshot.total)throw new ProjectionError('selected_place_unavailable',404);
     if(revision!==undefined&&revision!==snapshot.revision)throw new ProjectionError('climbing_changed_during_snapshot',409);
     revision=snapshot.revision;for(const item of snapshot.items)items.set(item.id,item);
     if(snapshot.next!==null&&snapshot.next<=offset)throw new ProjectionError('climbing_export_invalid',503);
     offset=snapshot.next;
    }
   }
   let ordinal=0,byteSize=0;
   const append=async(values:ExplorerItemV1[])=>{if(!values.length)return;const bytes=Buffer.from(JSON.stringify(values));
    if(bytes.length>4*1024**2){if(values.length===1)throw new ProjectionError('collection_item_too_large',413);
     const half=Math.floor(values.length/2);await append(values.slice(0,half));await append(values.slice(half));return;}
    byteSize+=bytes.length;if(byteSize>256*1024**2||items.size>100000)throw new ProjectionError('collection_too_large',413);
    await client.query('INSERT INTO catalog.collection_chunks(edition_id,ordinal,sha256,bytes,item_count) VALUES($1,$2,$3,$4,$5)',[eid,ordinal++,sha(bytes),bytes,values.length]);};
   await append([...items.values()]);
  }
  await this.audit(client,auth.actor,'edition_requested',id,{editionId:eid,collectionVersion:c.version});await client.query('COMMIT');return edition(row);
 }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}
 async getEdition(id:string,auth:CatalogAuthorization,ready=false){const row=(await this.pool.query(`SELECT e.* FROM catalog.collection_editions e JOIN catalog.collections c ON c.id=e.collection_id WHERE e.id=$1 AND e.owner_id=$2 AND e.deleted_at IS NULL AND c.deleted_at IS NULL`,[uuid.parse(id),auth.actor.topomareUserId])).rows[0];
  if(!row||!row.visibilities.every((v:string)=>auth.catalogVisibilities.includes(v as any)))throw new ProjectionError('edition_unavailable',404);
  if(ready&&row.state!=='READY')throw new ProjectionError('edition_not_ready',409);return edition(row);
 }
 async cancel(id:string,auth:CatalogAuthorization,remove=false){await this.getEdition(id,auth);const client=await this.pool.connect();try{await client.query('BEGIN');
  await client.query(`UPDATE catalog.collection_editions SET state=CASE WHEN state IN('QUEUED','BUILDING') THEN 'CANCELLED' ELSE state END,deleted_at=CASE WHEN $2 THEN clock_timestamp() ELSE deleted_at END,quarantine_after=CASE WHEN $2 THEN clock_timestamp()+interval '30 days' ELSE quarantine_after END WHERE id=$1`,[id,remove]);
  await client.query(`UPDATE catalog.guidebook_jobs SET state=CASE WHEN state IN('QUEUED','BUILDING') THEN 'CANCELLED' ELSE state END,deleted_at=CASE WHEN $2 THEN clock_timestamp() ELSE deleted_at END,quarantine_after=CASE WHEN $2 THEN clock_timestamp()+interval '30 days' ELSE quarantine_after END WHERE edition_id=$1 AND deleted_at IS NULL`,[id,remove]);
  await this.audit(client,auth.actor,remove?'edition_deleted':'edition_cancelled',id,{retentionDays:remove?30:null});await client.query('COMMIT');return {ok:true};
 }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}
 async chunk(id:string,ordinal:number,auth:CatalogAuthorization){const e=await this.getEdition(id,auth,true),expected=e.manifest?.chunks.find(c=>c.ordinal===ordinal);if(!expected)throw new ProjectionError('chunk_unavailable',404);
  const bytes=(await this.pool.query('SELECT bytes FROM catalog.collection_chunks WHERE edition_id=$1 AND ordinal=$2',[id,ordinal])).rows[0]?.bytes as Buffer;
  if(!bytes||sha(bytes)!==expected.sha256)throw new ProjectionError('snapshot_integrity',503);return {bytes,sha256:expected.sha256};
 }
 async items(id:string){const items:ExplorerItemV1[]=[];const client=await this.pool.connect();try{await client.query('BEGIN READ ONLY');await client.query('DECLARE edition_chunks NO SCROLL CURSOR FOR SELECT bytes,sha256 FROM catalog.collection_chunks WHERE edition_id=$1 ORDER BY ordinal',[id]);
  while(true){const result=await client.query('FETCH FORWARD 1 FROM edition_chunks');if(!result.rows.length)break;const r=result.rows[0];if(sha(r.bytes)!==r.sha256)throw Error('snapshot_integrity');items.push(...ExplorerItemV1Schema.array().parse(JSON.parse(r.bytes.toString('utf8'))));}
  await client.query('COMMIT');return items;
 }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}
 async asset(id:string,hash:string,auth:CatalogAuthorization){await this.getEdition(id,auth,true);return this.frozenAsset(id,hash);}
 /** Internal worker read after the owning edition/job has been checked. */
 async frozenAsset(id:string,hash:string){const asset=(await this.pool.query('SELECT byte_size,mime_type,provider_reference FROM catalog.collection_assets WHERE edition_id=$1 AND sha256=$2',[id,z.string().regex(/^[a-f0-9]{64}$/u).parse(hash)])).rows[0];
  if(!asset||!this.provider)throw new ProjectionError('edition_asset_unavailable',404);return this.provider.frozenMediaBytes(hash,{byteSize:Number(asset.byte_size),mimeType:asset.mime_type,
   ...(asset.provider_reference?{reference:ClimbingMediaDownloadSchema.parse(asset.provider_reference)}:{})});
 }
 private lastRetention=0;
 async buildNext(){const lock=await this.pool.connect();try{if(!(await lock.query("SELECT pg_try_advisory_lock(73324,1) locked")).rows[0].locked)return;
  if(Date.now()-this.lastRetention>12*60*60*1000){await this.pool.query('SELECT catalog.reconcile_collection_retention()');this.lastRetention=Date.now();}
  const row=(await this.pool.query(`SELECT * FROM catalog.collection_editions WHERE state IN('QUEUED','BUILDING') AND deleted_at IS NULL ORDER BY created_at LIMIT 1`)).rows[0];if(!row)return;
  await this.pool.query("UPDATE catalog.collection_editions SET state='BUILDING',progress=1,error=NULL WHERE id=$1 AND state IN('QUEUED','BUILDING')",[row.id]);
  try{await this.build(row);}catch(e){await this.pool.query("UPDATE catalog.collection_editions SET state='FAILED',error=$2 WHERE id=$1 AND state='BUILDING'",[row.id,e instanceof Error?e.message.slice(0,300):'snapshot_failed']);}
 }finally{await lock.query('SELECT pg_advisory_unlock(73324,1)');lock.release();}}
 private async check(id:string){if((await this.pool.query('SELECT state FROM catalog.collection_editions WHERE id=$1',[id])).rows[0]?.state!=='BUILDING')throw Error('Snapshot cancelled');}
 private async build(row:Record<string,any>){const client=await this.pool.connect(),items:ExplorerItemV1[]=[],definition=CollectionDefinitionSchema.parse(row.definition);let byteSize=0;const expires=Date.now()+30*60000;
  try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');await client.query("SET LOCAL statement_timeout='120s'; SET LOCAL idle_in_transaction_session_timeout='180s'");
   const explorer=new ExplorerService(client as unknown as DatabasePool),places=[] as string[];
   if(!row.climbing_snapshot){
    if(this.climbing)throw Error('Request a fresh collection snapshot after the climbing owner cutover');
    for(const id of definition.places){const item=await explorer.detail(id,row.visibilities);if(!['REGION','AREA','SECTOR','BOULDER','CLIFF','ROUTE'].includes(item.kind))throw Error('Selected place is unavailable');places.push(item.id);}
    definition.places=[...new Set(places)];
   }
   const chunks:CollectionEditionManifest['chunks']=[];
   const append=async(values:ExplorerItemV1[])=>{if(!values.length)return;const bytes=Buffer.from(JSON.stringify(values));if(bytes.length>4*1024**2){if(values.length===1)throw Error('A place exceeds the snapshot item bound');const half=Math.floor(values.length/2);await append(values.slice(0,half));await append(values.slice(half));return;}
    byteSize+=bytes.length;items.push(...values);if(byteSize>256*1024**2||items.length>100000)throw Error('Collection exceeds 100,000 places or 256 MB; split it into named collections');
    const ordinal=chunks.length,hash=sha(bytes);await client.query('INSERT INTO catalog.collection_chunks(edition_id,ordinal,sha256,bytes,item_count) VALUES($1,$2,$3,$4,$5)',[row.id,ordinal,hash,bytes,values.length]);chunks.push({ordinal,sha256:hash,byteSize:bytes.length,itemCount:values.length});};
   if(row.climbing_snapshot){
    const rows=(await client.query('SELECT ordinal,sha256,bytes,item_count FROM catalog.collection_chunks WHERE edition_id=$1 ORDER BY ordinal',[row.id])).rows;
    for(const r of rows){if(sha(r.bytes)!==r.sha256)throw Error('snapshot_integrity');
     const values=ExplorerItemV1Schema.array().parse(JSON.parse(r.bytes.toString('utf8')));items.push(...values);byteSize+=r.bytes.length;
     if(byteSize>256*1024**2||items.length>100000)throw Error('Collection exceeds its bound');
     chunks.push({ordinal:r.ordinal,sha256:r.sha256,byteSize:r.bytes.length,itemCount:values.length});}
    const aliases=new Map(items.flatMap(item=>[item.id,...(Array.isArray(item.provenance?.aliases)?item.provenance.aliases:[])].filter((id):id is string=>typeof id==='string').map(id=>[id,item.id] as const)));
    definition.places=[...new Set(definition.places.map(id=>aliases.get(id)??id))];
   }else for await(const values of explorer.collectionItems(client,definition.places,row.visibilities)){if(Date.now()>expires)throw Error('Snapshot exceeded 30 minutes');await this.check(row.id);await append(values);}
   const index=new CollectionIndex(items),result=index.evaluate(definition),media=[...new Map(items.flatMap<ExplorerItemV1['media'][number]>(i=>i.media).filter(m=>m.status==='READY'&&m.sha256&&m.byteSize&&m.mimeType).map(m=>[m.sha256!,{sha256:m.sha256!,byteSize:m.byteSize!,mimeType:m.mimeType!}])).values()];
   const references=new Map<string,ClimbingMediaDownload>();
   if(row.climbing_snapshot)for(const item of items)for(const m of item.media)if(m.status==='READY'){
    const reference=ClimbingMediaDownloadSchema.parse({provider:'provider' in m?m.provider:undefined,assetId:'assetId' in m?m.assetId:undefined,
     versionId:m.revisionId,sha256:m.sha256,byteSize:m.byteSize,mimeType:m.mimeType});
    references.set(reference.sha256,reference);
   }
   if(media.reduce((sum,m)=>sum+m.byteSize,0)>4*1024**3)throw Error('Collection photos exceed 4 GB; split the collection');
   for(const m of media){if(Date.now()>expires)throw Error('Snapshot exceeded 30 minutes');await this.check(row.id);if(!this.provider)throw Error('Media service unavailable');
    const reference=references.get(m.sha256);await this.provider.frozenMediaBytes(m.sha256,{...m,...(reference?{reference}:{})});
    await client.query('INSERT INTO catalog.collection_assets(edition_id,sha256,byte_size,mime_type,provider_reference) VALUES($1,$2,$3,$4,$5)',[row.id,m.sha256,m.byteSize,m.mimeType,reference?JSON.stringify(reference):null]);
}
   const manifest:CollectionEditionManifest={schemaVersion:1,contract:'rockdb.collection-edition.v1',id:row.id,definition,createdAt:new Date(row.created_at).toISOString(),revision:sha(canonicalJson(chunks)),chunks,itemCount:items.length,problemCount:result.problemCount,matches:result.matches,coverageParts:collectionCoverage(index,definition.places),media,byteSize};
   if(Date.now()>expires)throw Error('Snapshot exceeded 30 minutes');await this.check(row.id);const ready=await client.query("UPDATE catalog.collection_editions SET state='READY',progress=100,manifest=$2,completed_at=clock_timestamp() WHERE id=$1 AND state='BUILDING' AND deleted_at IS NULL",[row.id,JSON.stringify(manifest)]);if(!ready.rowCount)throw Error('Snapshot cancelled');await client.query('COMMIT');
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
 }
}
export function startCollectionSnapshots(service:CollectionService,onError:(e:unknown)=>void){let pending:Promise<void>|undefined;const timer=setInterval(()=>{if(!pending)pending=service.buildNext().catch(onError).finally(()=>{pending=undefined;});},3000);timer.unref();return async()=>{clearInterval(timer);await pending;};}
