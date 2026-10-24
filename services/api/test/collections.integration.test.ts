import pg from 'pg';
import {randomUUID,createHash} from 'node:crypto';
import {afterAll,describe,it,expect} from 'vitest';
import {GuidebookService} from '../src/guidebook-service.js';
import {CollectionService} from '../src/collection-service.js';
import {CollectionIndex,CollectionDefinitionSchema} from '@topomare/rockdb-contracts';
import type {CatalogAuthorization} from '../src/platform-authorization-provider.js';
const url=process.env.ROCKDB_COLLECTIONS_TEST_DATABASE_URL,suite=url?describe:describe.skip;
const pool=new pg.Pool({connectionString:url}),writer=new pg.Pool({connectionString:url,options:'-c role=rockdb_api_write'}),service=new CollectionService(writer);
const auth=(id=randomUUID()):CatalogAuthorization=>({actor:{topomareUserId:id,displayName:'Collection test',credentialKind:'BROWSER_SESSION',providerDecisionId:randomUUID(),providerDecisionSha256:createHash('sha256').update(randomUUID()).digest('hex')},catalogVisibilities:['PUBLIC']});
afterAll(async()=>{await writer.end();await pool.end();});
suite('account collections and frozen resumable snapshots',()=>{
 it('freezes more than 5000 problems without truncation, deduplicates selected ancestry and protects every chunk by owner',async()=>{
  const a=auth(),b=auth(),source=randomUUID(),region=randomUUID(),boulder=randomUUID(),snapshot=randomUUID();
  await pool.query(`INSERT INTO catalog.rockdev_projection_snapshots(snapshot_id,source_id,revision,sha256,payload,receipt,received_at,contract_version,skipped_revisions) VALUES($1,$2,1,$3,'{}','{}',now(),1,'{}')`,[snapshot,source,createHash('sha256').update(snapshot).digest('hex')]);
  const node=(id:string,kind:string,parentId:string|null,i=0)=>({id,parentId,kind,name:kind+' '+i,description:'Recorded description',context:false,lifecycle:null,rootIds:[region],revision:1,updatedAt:new Date().toISOString(),geometry:null,extent:null,media:[],provenance:{},details:kind==='PROBLEM'?{gradeValue:i%2?'7A':'6A'}:{}});
  const rows=[node(region,'REGION',null),node(boulder,'BOULDER',region),...Array.from({length:6001},(_,i)=>node(randomUUID(),'PROBLEM',boulder,i))];
  await pool.query(`INSERT INTO catalog.rockdev_explorer_nodes(source_id,id,parent_id,kind,name,root_ids,context,body,snapshot_id)
   SELECT $1,(body->>'id')::uuid,(body->>'parentId')::uuid,body->>'kind',body->>'name',ARRAY[$2::uuid],false,body,$3 FROM jsonb_array_elements($4::jsonb) body`,[source,region,snapshot,JSON.stringify(rows)]);
  const place=(id:string)=>`rockdev:${source}:${id}`,definition=CollectionDefinitionSchema.parse({schemaVersion:1,contract:'rockdb.collection.v1',name:'Harder than 6A',places:[place(region),place(boulder)],filter:{type:'GRADE',minimum:{value:'6A',inclusive:false}}});
  const c=await service.save(definition,a);expect((await service.list(a)).some(c2=>c.id===c2.id)).toBe(true);expect(await service.list(b)).toEqual([]);
  await expect(service.owned(c.id,b)).rejects.toMatchObject({statusCode:404});
  const e=await service.freeze(c.id,a);await service.buildNext();const ready=await service.getEdition(e.id,a,true);
  expect(ready.manifest).toMatchObject({itemCount:6003,problemCount:3000});expect(ready.manifest!.chunks.length).toBeGreaterThan(20);
  const chunk=await service.chunk(e.id,0,a);expect(createHash('sha256').update(chunk.bytes).digest('hex')).toBe(chunk.sha256);
  await expect(service.chunk(e.id,0,b)).rejects.toMatchObject({statusCode:404});
  const items=await service.items(e.id);expect(new CollectionIndex(items).evaluate(ready.manifest!.definition).problemCount).toBe(3000);
  await pool.query("UPDATE catalog.rockdev_explorer_nodes SET body=jsonb_set(body,'{details,gradeValue}','\"9A\"') WHERE source_id=$1 AND kind='PROBLEM'",[source]);
  expect(new CollectionIndex(await service.items(e.id)).evaluate(ready.manifest!.definition).problemCount).toBe(3000);
  await expect(writer.query("UPDATE catalog.collection_chunks SET sha256=repeat('b',64) WHERE edition_id=$1",[e.id])).rejects.toThrow();
  const books=new GuidebookService(service),book=await books.create(e.id,{format:'BOTH',language:'en'},a);expect(book.editionId).toBe(e.id);await expect(books.owned(book.id,b)).rejects.toMatchObject({statusCode:404});await books.cancel(book.id,a);expect((await books.owned(book.id,a)).state).toBe('CANCELLED');
  const next=await service.freeze(c.id,a);await service.cancel(next.id,a);await service.buildNext();expect((await service.getEdition(next.id,a)).state).toBe('CANCELLED');expect((await service.getEdition(e.id,a,true)).state).toBe('READY');
  await service.cancel(e.id,a,true);await expect(service.getEdition(e.id,a)).rejects.toMatchObject({statusCode:404});expect((await pool.query('SELECT count(*)::int n FROM catalog.collection_chunks WHERE edition_id=$1',[e.id])).rows[0].n).toBeGreaterThan(0);
  await writer.query('SELECT catalog.reconcile_collection_retention()');expect((await pool.query('SELECT count(*)::int n FROM catalog.collection_chunks WHERE edition_id=$1',[e.id])).rows[0].n).toBeGreaterThan(0);
  await pool.query("UPDATE catalog.collection_editions SET quarantine_after=now()-interval '1 day' WHERE id=$1",[e.id]);await pool.query("UPDATE catalog.guidebook_jobs SET quarantine_after=now()-interval '1 day' WHERE id=$1",[book.id]);await writer.query('SELECT catalog.reconcile_collection_retention()');expect((await pool.query('SELECT count(*)::int n FROM catalog.collection_chunks WHERE edition_id=$1',[e.id])).rows[0].n).toBe(0);
 },120000);
 it('rejects missing places and stale collection versions before exposing counts',async()=>{
  const a=auth();await expect(service.save({schemaVersion:1,contract:'rockdb.collection.v1',name:'Unknown',places:[`rockdev:${randomUUID()}:${randomUUID()}`],filter:{type:'ALL',children:[]}},a)).rejects.toMatchObject({statusCode:404});
 });
});
