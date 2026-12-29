/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import {createHash,randomUUID} from 'node:crypto';
import type {Browser} from 'playwright-core';
import {openGuidebookBrowser} from './guidebook-browser.js';
import {photoPipeline} from './photo-tone.js';
import {guidebookImage,withViewerSafeJpegColor} from './guidebook-images.js';
import {z} from 'zod';
import {CollectionIndex,type GuidebookJob,type CollectionEditionManifest} from '@topomare/rockdb-contracts';
import {CollectionService} from './collection-service.js';
import type {ExplorerProvider} from './explorer-provider.js';
import type {CatalogAuthorization} from './platform-authorization-provider.js';
import {ProjectionError} from './rockdev-projection-service.js';
import {GUIDEBOOK_MEDIA_ORIGIN,guideMapMediaKey,guideMapPlans,guidebookHtml,guideLabel} from './guidebook-template.js';
import {renderGuidebookMaps,type GuideMapPorts} from './guidebook-maps.js';
const requestSchema=z.object({format:z.enum(['A4','A5','BOTH']),mapStyle:z.enum(['VECTOR','IMAGERY']).default('VECTOR'),language:z.enum(['en','pt'])}).strict();
const job=(row:Record<string,any>):GuidebookJob=>({id:row.id,editionId:row.edition_id,format:row.format,mapStyle:row.map_style,language:row.language,state:row.state,progress:row.progress,error:row.error,createdAt:new Date(row.created_at).toISOString()});
/** "<collection> · A5 · 2026-11-01.pdf": characters that are unsafe in file names are dropped. */
export function guidebookFilename(name:unknown,format:string,createdAt:unknown){
 const title=String(name??'').normalize('NFC').replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/gu,' ').replace(/\s+/gu,' ').trim().slice(0,120)||'RockDB guidebook';
 const date=typeof createdAt==='string'&&/^\d{4}-\d{2}-\d{2}/u.test(createdAt)?createdAt.slice(0,10):undefined;
 return `${title} · ${format}${date?' · '+date:''}.pdf`;
}
/** RFC 6266 header: an ASCII fallback plus the exact UTF-8 name. */
export function guidebookDisposition(filename:string){
 const ascii=filename.normalize('NFD').replace(/[\u0300-\u036f]/gu,'').replace(/·/gu,'-').replace(/[^\x20-\x7e]/gu,'_').replace(/["\\]/gu,'_');
 return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/gu,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase())}`;
}
export async function renderGuidebook(browser:Browser,html:string,format:'A4'|'A5',title:string,continued:string,media:ReadonlyMap<string,{bytes:Buffer;type:string}>=new Map()){
 const context=await browser.newContext({javaScriptEnabled:false,serviceWorkers:'block'});
 // Every request is answered locally: guidebook photos from memory, anything else aborted.
 try{await context.route('**/*',r=>{const url=r.request().url(),m=url.startsWith(GUIDEBOOK_MEDIA_ORIGIN)?media.get(url.slice(GUIDEBOOK_MEDIA_ORIGIN.length)):undefined;return m?r.fulfill({status:200,contentType:m.type,body:m.bytes}):r.abort();});const page=await context.newPage();page.setDefaultTimeout(120000);await page.setContent(html,{waitUntil:'load'});await page.evaluate(()=>document.fonts.ready);
  const pages=await page.evaluate(({title,continued})=>{
   const source=document.querySelector('.source-blocks')!,nodes=Array.from(source.children) as HTMLElement[];let section='',count=0,body:HTMLElement;
   const newPage=(carry=true)=>{const page=document.createElement('section');page.className='page';page.dataset.number=String(++count);if(count>2000)throw Error('Guidebook exceeds 2000 pages');
    const running=document.createElement('div');running.className='running';const titleText=document.createElement('span');titleText.textContent=title;const sectionText=document.createElement('span');sectionText.textContent=carry?section:'';running.append(titleText,sectionText);page.append(running);
    body=document.createElement('div');body.className='page-body';page.append(body);
    if(carry&&section){const heading=document.createElement('div');heading.className='continued';heading.textContent=section+' · '+continued;body.append(heading);}
    const footer=document.createElement('div');footer.className='footer';const brand=document.createElement('span');brand.textContent='RockDB · Topo & Maré';const number=document.createElement('span');number.textContent=String(count);footer.append(brand,number);page.append(footer);document.body.append(page);};
   newPage(false);const overflow=()=>body.scrollHeight>body.clientHeight+1;
   for(const node of nodes){if(node.dataset.pageStart==='true'&&body!.children.length)newPage(false);
    if(node.classList.contains('heading')&&body!.children.length&&body!.clientHeight-(body!.lastElementChild!.getBoundingClientRect().bottom-body!.getBoundingClientRect().top)<70)newPage(false);
    body!.append(node);
    if(overflow()){
     const lead:HTMLElement[]=[];let previous=node.previousElementSibling as HTMLElement|null;
     if(node.classList.contains('topo'))while(previous&&lead.length<5){if(previous.classList.contains('topo')||previous.classList.contains('map'))break;lead.unshift(previous);if(previous.classList.contains('heading'))break;previous=previous.previousElementSibling as HTMLElement|null;}
     const moveLead=lead[0]?.classList.contains('heading')&&lead.reduce((h,n)=>h+n.getBoundingClientRect().height+8,0)+node.getBoundingClientRect().height<body!.clientHeight-10;
     node.remove();if(moveLead)for(const n of lead)n.remove();if(body!.children.length)newPage(moveLead?false:!node.classList.contains('heading'));if(moveLead)for(const n of lead)body!.append(n);body!.append(node);
    }
    if(overflow()){
     if(!node.classList.contains('prose'))throw Error('A guidebook figure exceeds one page');
     const words=(node.textContent??'').split(/\s+/u);node.remove();let offset=0;
     while(offset<words.length){const fragment=document.createElement('div');fragment.className='block prose';const p=document.createElement('p');fragment.append(p);body!.append(fragment);let low=1,high=words.length-offset,fit=0;
      while(low<=high){const n=Math.floor((low+high)/2);p.textContent=words.slice(offset,offset+n).join(' ');if(overflow())high=n-1;else {fit=n;low=n+1;}}
      if(!fit){fragment.remove();newPage();continue;}p.textContent=words.slice(offset,offset+fit).join(' ');offset+=fit;if(offset<words.length)newPage();
     }
    }
    if(node.dataset.section)section=node.dataset.section;
   }
   source.remove();for(const ref of document.querySelectorAll<HTMLElement>('.page-ref')){const target=document.getElementById(ref.dataset.target??'');ref.dataset.page=target?.closest<HTMLElement>('.page')?.dataset.number??'—';}
   return count;
  },{title,continued});
  const bytes=withViewerSafeJpegColor(await page.pdf({format,preferCSSPageSize:true,printBackground:true,tagged:true,outline:true}));return {bytes,pages};
 }finally{await context.close().catch(()=>{});}
}
export class GuidebookService{
 constructor(private readonly collections:CollectionService,private readonly provider?:ExplorerProvider){}
 private get pool(){return this.collections.pool;}
 async list(editionId:string,auth:CatalogAuthorization){await this.collections.getEdition(editionId,auth,true);return (await this.pool.query('SELECT * FROM catalog.guidebook_jobs WHERE edition_id=$1 AND owner_id=$2 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 100',[editionId,auth.actor.topomareUserId])).rows.map(job);}
 async create(editionId:string,raw:unknown,auth:CatalogAuthorization){const body=requestSchema.parse(raw);const e=await this.collections.getEdition(editionId,auth,true);if(e.manifest!.problemCount>5000)throw new ProjectionError('A guidebook can contain up to 5,000 selected problems; narrow its filters',413);
  const client=await this.pool.connect();try{await client.query('BEGIN');await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,1))',[auth.actor.topomareUserId]);
   if((await client.query("SELECT count(*)::int n FROM catalog.guidebook_jobs WHERE owner_id=$1 AND state IN('QUEUED','BUILDING') AND deleted_at IS NULL",[auth.actor.topomareUserId])).rows[0].n>=3)throw new ProjectionError('Wait for the current guidebook jobs',429);
   const id=randomUUID(),row=(await client.query("INSERT INTO catalog.guidebook_jobs(id,edition_id,owner_id,format,map_style,language,state) VALUES($1,$2,$3,$4,$5,$6,'QUEUED') RETURNING *",[id,editionId,auth.actor.topomareUserId,body.format,body.mapStyle,body.language])).rows[0];
   await this.collections.audit(client,auth.actor,'guidebook_requested',editionId,{jobId:id,...body});await client.query('COMMIT');return job(row);
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
 }
 async owned(id:string,auth:CatalogAuthorization){const row=(await this.pool.query('SELECT * FROM catalog.guidebook_jobs WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL',[z.string().uuid().parse(id),auth.actor.topomareUserId])).rows[0];if(!row)throw new ProjectionError('guidebook_unavailable',404);await this.collections.getEdition(row.edition_id,auth,true);return job(row);}
 async cancel(id:string,auth:CatalogAuthorization,remove=false){await this.owned(id,auth);const client=await this.pool.connect();try{await client.query('BEGIN');await client.query(`UPDATE catalog.guidebook_jobs SET state=CASE WHEN state IN('QUEUED','BUILDING') THEN 'CANCELLED' ELSE state END,deleted_at=CASE WHEN $2 THEN clock_timestamp() ELSE deleted_at END,quarantine_after=CASE WHEN $2 THEN clock_timestamp()+interval '30 days' ELSE quarantine_after END WHERE id=$1`,[id,remove]);await this.collections.audit(client,auth.actor,remove?'guidebook_deleted':'guidebook_cancelled',id,{retentionDays:remove?30:null});await client.query('COMMIT');return {ok:true};}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}
 async file(id:string,format:string,auth:CatalogAuthorization){const j=await this.owned(id,auth);if(j.state!=='READY')throw new ProjectionError('guidebook_not_ready',409);const row=(await this.pool.query(`SELECT f.bytes,f.sha256,e.manifest->'definition'->>'name' AS name,e.manifest->>'createdAt' AS created_at
   FROM catalog.guidebook_files f JOIN catalog.guidebook_jobs j ON j.id=f.job_id JOIN catalog.collection_editions e ON e.id=j.edition_id WHERE f.job_id=$1 AND f.format=$2`,[id,z.enum(['A4','A5']).parse(format)])).rows[0];if(!row)throw new ProjectionError('guidebook_unavailable',404);if(createHash('sha256').update(row.bytes).digest('hex')!==row.sha256)throw new ProjectionError('guidebook_integrity',503);
  return {bytes:row.bytes as Buffer,sha256:row.sha256 as string,filename:guidebookFilename(row.name,format,row.created_at)};}
 async buildNext(){const lock=await this.pool.connect();try{if(!(await lock.query('SELECT pg_try_advisory_lock(73324,1) locked')).rows[0].locked)return;
  const row=(await this.pool.query(`SELECT j.*,e.manifest FROM catalog.guidebook_jobs j JOIN catalog.collection_editions e ON e.id=j.edition_id JOIN catalog.collections c ON c.id=e.collection_id WHERE j.state IN('QUEUED','BUILDING') AND j.deleted_at IS NULL AND e.state='READY' AND e.deleted_at IS NULL AND c.deleted_at IS NULL ORDER BY j.created_at LIMIT 1`)).rows[0];if(!row)return;
  await this.pool.query("UPDATE catalog.guidebook_jobs SET state='BUILDING',progress=1,error=NULL WHERE id=$1 AND state IN('QUEUED','BUILDING')",[row.id]);
  try{await this.build(job(row),row.manifest);}catch(e){await this.pool.query("UPDATE catalog.guidebook_jobs SET state='FAILED',error=$2 WHERE id=$1 AND state='BUILDING'",[row.id,e instanceof Error?e.message.slice(0,300):'guidebook_failed']);}
 }finally{await lock.query('SELECT pg_advisory_unlock(73324,1)');lock.release();}}
 /** Without a map provider the template still prints its coordinate maps. */
 private async mapPorts():Promise<(GuideMapPorts&{attribution:string})|undefined>{const provider=this.provider;if(!provider)return;
  try{const manifest=await provider.manifestV2() as {sources?:{attribution?:string;role?:string}[]},appearance=await provider.mapAppearance().catch(()=>undefined);
   const attribution=[...new Set((manifest.sources??[]).filter(s=>['VECTOR_BASEMAP','IMAGERY_BASEMAP','TRAIL_OVERLAY'].includes(s.role??'')).map(s=>s.attribution).filter((a):a is string=>Boolean(a)))].join(' · ');
   return {manifest,attribution,...(appearance?{colors:appearance.containerColors}:{}),tile:async(path,signal)=>{const tile=await provider.tile(path,signal);return tile?{bytes:tile.bytes,type:tile.type}:null;}};
  }catch{return;}
 }
 private async build(j:GuidebookJob,manifest:CollectionEditionManifest){let browser:Browser|undefined,closeBrowser:(()=>Promise<void>)|undefined,stopped=false;const expires=Date.now()+15*60000;
  const check=async()=>{const state=(await this.pool.query('SELECT state FROM catalog.guidebook_jobs WHERE id=$1',[j.id])).rows[0]?.state;if(stopped||state!=='BUILDING'||Date.now()>expires){stopped=true;await browser?.close();throw Error(Date.now()>expires?'Guidebook exceeded 15 minutes':'Guidebook cancelled');}};
  const poll=setInterval(()=>void check().catch(()=>undefined),2000);poll.unref();
  try{await check();const items=await this.collections.items(j.editionId),index=new CollectionIndex(items),matches=index.evaluate(manifest.definition),selected=new Set(matches.matches.flatMap(m=>{const p=index.items.get(m.problemId)!;return [p.id,...index.ancestors(p).map(a=>a.id)];}));
   if(matches.problemCount!==manifest.problemCount)throw Error('Frozen selection count differs');
   const assets=items.filter(i=>selected.has(i.id)).flatMap<import('@topomare/rockdb-contracts').ExplorerItemV1['media'][number]>(i=>i.media).filter(m=>m.status==='READY'&&m.sha256&&m.byteSize);
   const wanted=[...new Map(assets.map(m=>[m.sha256!,m])).values()];
   // An identical image reused as a map or illustration stays unadjusted.
   const excluded=new Set(assets.filter(m=>m.kind!=='PHOTO'&&m.kind!=='TOPO').map(m=>m.sha256));
   const photos=new Set(assets.filter(m=>m.kind==='PHOTO'&&!excluded.has(m.sha256)).map(m=>m.sha256));
   const media=new Map<string,{bytes:Buffer;type:string}>();
   for(const [i,m] of wanted.entries()){await check();if(!this.provider)throw Error('Media service unavailable');
    const original=await this.collections.frozenAsset(j.editionId,m.sha256!);
    const publication='publication' in m?m.publication:undefined;
    const base=publication?.imageSha256===m.sha256?publication?.photoSha256:undefined;
    const background=base&&photos.has(base)?await this.collections.frozenAsset(j.editionId,base):undefined;
    const adjusted=!excluded.has(m.sha256)&&((m.kind==='PHOTO'&&!publication)||background)
      ?await photoPipeline.prepare(original,background):undefined;
    const print=await guidebookImage((adjusted??original).bytes,j.format==='A5'?1800:2400);
    media.set(m.sha256!,print);
    await this.pool.query("UPDATE catalog.guidebook_jobs SET progress=$2 WHERE id=$1 AND state='BUILDING'",[j.id,5+Math.round(35*(i+1)/Math.max(1,wanted.length))]);}
   const renderer=await openGuidebookBrowser();browser=renderer.browser;closeBrowser=renderer.close;
   const plans=guideMapPlans(manifest,items),ports=await this.mapPorts();
   const files=[];for(const [i,format] of (j.format==='BOTH'?['A5','A4'] as const:[j.format]).entries()){await check();
    const drawn=ports?await renderGuidebookMaps(browser,plans,format,j.mapStyle,ports,check):new Map();
    for(const [key,map] of drawn)media.set(guideMapMediaKey(key),map);
    const html=await guidebookHtml(manifest,items,media,format,j.language,{plans,notes:drawn,...(ports?.attribution?{attribution:ports.attribution}:{})}),file=await renderGuidebook(browser,html,format,manifest.definition.name,guideLabel(j.language,'Continued'),media);files.push({format,...file});await this.pool.query("UPDATE catalog.guidebook_jobs SET progress=$2 WHERE id=$1 AND state='BUILDING'",[j.id,60+i*30]);}
   await check();const client=await this.pool.connect();try{await client.query('BEGIN');const state=(await client.query('SELECT state FROM catalog.guidebook_jobs WHERE id=$1 FOR UPDATE',[j.id])).rows[0]?.state;if(state!=='BUILDING')throw Error('Guidebook cancelled');for(const f of files)await client.query('INSERT INTO catalog.guidebook_files(job_id,format,sha256,bytes) VALUES($1,$2,$3,$4)',[j.id,f.format,createHash('sha256').update(f.bytes).digest('hex'),f.bytes]);await client.query("UPDATE catalog.guidebook_jobs SET state='READY',progress=100,completed_at=clock_timestamp() WHERE id=$1",[j.id]);await client.query('COMMIT');}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  }finally{clearInterval(poll);await closeBrowser?.();}
 }
}
export function startGuidebooks(service:GuidebookService,onError:(e:unknown)=>void){let pending:Promise<void>|undefined;const timer=setInterval(()=>{if(!pending)pending=service.buildNext().catch(onError).finally(()=>{pending=undefined;});},4000);timer.unref();return async()=>{clearInterval(timer);await pending;};}
