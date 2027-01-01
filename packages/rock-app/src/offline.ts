import {matchesProblemFilter} from '../explorer/visibility'
import {browseList,withinSaved} from './offline-browse'
import {photoTone,toneQuery} from '../explorer/photo-tone'
import {linkedSheet,photos,placeMapViews} from '../explorer/album'
import type {Item} from '../explorer/records'
import {legendPath,type Note} from '../explorer/legend'
import {deviceAccount,deviceVault,readValue,writeValue} from './device'
type SavedPack=BasePack & {place?:string;automatic?:boolean;editing?:boolean;galleryVersion?:number;withoutBasemap?:boolean}
import {closeField,devicePermit,openField,saveField} from './field'
export {fieldDrafts,syncFieldDraft,discardFieldDraft} from './field'
import {activateOffline,checkDevice,currentVault,deletePrefix,deviceNeedsPin,lockVault,record,records,saveRecord,unlockVault,vaultGet,vaultPut,type Device,type SavedPack as BasePack} from './vault'
import {queueAccount} from './queue'
import type {Access} from './contract'
import {network,send} from './transport'
import {coverage,currentFormation,savedMaps,type Maps} from './coverage'
import {digest} from './vault'

type Row={revision?:number;extent?:{coordinates:unknown};hasProblems?:boolean;id:string;name:string;kind:string;parentId?:string;description?:string;geometry?:{type:string;coordinates:number[]};path?:{id:string;name:string;kind:string}[];details?:Record<string,unknown>}
type Snapshot={items:Row[];revision:string;maps:unknown}
let local:Access|undefined
let user:Access['user']|undefined
let snapshot:(Snapshot & {byId:ReadonlyMap<string,Row>})|undefined
let permitTimer:number|undefined
// Reuse the current gallery's public descriptions when preparing an automatic
// visit. Never turn partial list rows into complete saved or editable records.
let legend: {parent:string; notes:Note[]} | undefined
export function rememberLegend(path:string, page:{items?:Row[]}) {
  const parent=new URLSearchParams(path.split('?')[1]).get('parent')
  if(!parent || path!==legendPath(parent) || !Array.isArray(page.items))return
  legend={parent,notes:page.items.flatMap(({id,name,description,parentId})=>
    parentId===parent && typeof description==='string' ? [{id,name,description}] : [])}
}
export function offlineUser(){return local}
export function hasOfflineMap(){return !!(snapshot?.maps as Maps|undefined)?.sources?.length}
export function setAccount(next?:Access['user']){
  if(next?.id!==user?.id)legend=undefined
  user=next;deviceAccount(next)
}
export function resetOffline(){window.clearTimeout(permitTimer);closeField();lockVault();local=undefined;snapshot=undefined;setAccount()}
export async function listOfflineAccounts(){
  return (await records<Device>('device:')).filter(d=>!d.revoked)
    .map(d=>({id:d.id,userId:d.userId,displayName:d.displayName,pin:deviceNeedsPin(d)}))
}
export async function openOffline(id:string,pin?:string,packId?:string):Promise<Access>{
  resetOffline()
  const device=await record<Device>('device:'+id)
  if(!device || device.revoked || device.id!==id)throw Error('Device unavailable')
  const vault=await unlockVault(device,pin)
  const packs=(await records<SavedPack>('pack:')).filter(p=>p.complete&&p.deviceId===id&&p.userId===device.userId)
  packs.sort((a,b)=>b.savedAt.localeCompare(a.savedAt))
  const rows=new Map<string,Row>()
  const include=(row:Row)=>{
    const saved=rows.get(row.id)
    rows.set(row.id,saved?currentFormation(saved,row):row)
  }
  const valid:SavedPack[]=[]
  let data:Snapshot|undefined
  for(const pack of packs){
    try{
      const bytes=await vaultGet(vault,'snapshot:'+pack.id)
      if(!bytes)continue
      const part=JSON.parse(new TextDecoder().decode(bytes)) as Snapshot
      if(!Array.isArray(part.items))continue
      valid.push(pack)
      if(!data||pack.id===packId||(!(data.maps as Maps)?.sources?.length&&(part.maps as Maps)?.sources?.length))data=part
      for(const row of part.items)include(row)
    }catch{continue}
  }
  if(currentVault()!==vault)throw Error('Unavailable')
  const selected=valid.find(p=>p.id===packId)??valid[0]
  if(selected&&navigator.serviceWorker?.controller)await activateOffline(vault,selected.id,valid.map(p=>p.id))
  setAccount({id:device.userId,displayName:device.displayName})
  const recent=await readValue<Row[]>(vault,'recent:v1')??[]
  for(const row of recent)include(row)
  if(!user||user.id!==device.userId||currentVault()!==vault)throw Error('Device locked')
  const maps=data?savedMaps(data.items,rows,data.maps as Maps):undefined
  snapshot={items:[...rows.values()],byId:rows,revision:data?.revision??'local',maps:{...maps,offlinePack:selected?.id}}
  queueAccount(user.id)
  let development=false
  // What may be done offline comes from the device's verified permit. Editing a record also needs that record
  // saved for fieldwork, so the curation permission follows the saved records.
  const permit=await devicePermit(vault)
  const contributing=(permit?.permissions??[]).filter(action=>action!=='rockdev.curate'&&action!=='rockdev.view')
  const expire=()=>{
    if(local?.user.id!==device.userId)return
    const actions=local.actions.filter(action=>action!=='rockdev.curate')
    local={...local,development:actions.length>0,actions,ingest:null}
    window.dispatchEvent(new Event('rockdb:field-expired'))
  }
  if(permit&&contributing.length){
    window.clearTimeout(permitTimer)
    permitTimer=window.setTimeout(()=>{
      if(local?.user.id!==device.userId)return
      const actions=local.actions.filter(action=>action==='rockdev.curate')
      local={...local,development:actions.length>0,actions,ingest:null}
      window.dispatchEvent(new Event('rockdb:field-expired'))
    },Math.min(permit.expiry-Date.now(),2_000_000_000))
  }
  for(const pack of valid){
    // Older packs predate the editing flag.
    if(pack.editing===false)continue
    if(await openField(vault,pack.id,expire).catch(()=>false))development=true
    if(currentVault()!==vault)throw Error('Device locked')
  }
  if(currentVault()!==vault)throw Error('Device locked')
  return local={user,development:development||contributing.length>0,actions:[...(development?['rockdev.curate']:[]),...contributing],ingest:null}
}
function checkUser(id:string){
  if(!user||user.id!==id)throw Error('Account changed')
  return user
}
export async function listPacks(userId:string){
  checkUser(userId)
  return (await records<SavedPack>('pack:')).filter(p=>p.complete&&p.userId===userId)
}
export async function removePack(userId:string,id:string){
  const pack=(await listPacks(userId)).find(p=>p.id===id)
  if(!pack||!id || !/^[a-zA-Z0-9_-]+$/.test(id))throw Error('Unknown pack')
  const prefix=pack.userId+':'+pack.deviceId+':'
  for(const key of ['asset:'+id+':','field:'+id,'snapshot:'+id,'download-plan:'+id])await deletePrefix(prefix+key)
  await deletePrefix('pack:'+id)
  window.dispatchEvent(new Event("rockdb:packs"))
  if(local){resetOffline();location.reload()}
}

export async function needsPin(userId:string){
  checkUser(userId)
  if(currentVault()?.device.userId===userId)return false
  const device=(await records<Device>('device:')).find(d=>d.userId===userId&&!d.revoked)
  return !!device&&deviceNeedsPin(device)
}

async function download(url:string,signal:AbortSignal,remaining:number,source?:string){
  const res=await send(url,{signal})
  const media=url.startsWith('/api/v1/explorer/media/')
  // Optional variants have their own digest. Never relax verification for
  // a required source, or store a second copy of an unchanged photo.
  const hash=source?res.headers.get('x-content-sha256'):url.split('/').pop()
  if(source&&(res.headers.get('x-photo-tone')!==photoTone||res.headers.get('x-source-sha256')!==source||
      !hash||hash===source||!/^[a-f0-9]{64}$/.test(hash))){
    await res.body?.cancel()
    throw Error('No photo derivative')
  }
  const type=res.headers.get('content-type')??'application/octet-stream'
  if((res.status!==200 && (media||res.status!==204))||type.includes('text/html')||
      Number(res.headers.get('content-length'))>Math.min(remaining,32*1024*1024)){
    await res.body?.cancel()
    throw Error('Cannot save asset')
  }
  const bytes=new Uint8Array(await res.arrayBuffer())
  if(bytes.length>32*1024*1024 || (media && await digest(bytes)!==hash))throw Error('Invalid asset')
  const header=new TextEncoder().encode(JSON.stringify({type,status:res.status}))
  const data=new Uint8Array(4+header.length+bytes.length)
  new DataView(data.buffer).setUint32(0,header.length)
  data.set(header,4);data.set(bytes,4+header.length)
  return data
}

export class PackTooLarge extends Error {}
export async function savePack(userId:string,selected:string,name:string,pin?:string,fieldEditing=false,visit?:Row){
  const automatic=!!visit
  return navigator.locks.request('rockdb-pack:'+userId,async()=>{
    checkUser(userId)
    if(!selected||!name.trim()||local)throw Error('Select an area')
    const previous=(await listPacks(userId)).filter(p=>p.place===selected)
    if(automatic&&previous.some(p=>!p.automatic||(p.galleryVersion===6&&Date.now()-Date.parse(p.savedAt)<86400000)))return
    const vault=await deviceVault(userId,pin)
    try{
      await buildPack(userId,selected,name,fieldEditing,visit,vault)
    }catch(error){
      if(!automatic&&((error as {status?:number})?.status===413||
          (error instanceof Error&&['Choose a smaller area','Response too large'].includes(error.message))))
        throw new PackTooLarge('Offline selection exceeds storage or transfer limits')
      throw error
    }
    for(const old of previous)if(old.automatic||!old.editing||fieldEditing)await removePack(userId,old.id)
    const recent=(await listPacks(userId)).filter(p=>p.automatic).sort((a,b)=>b.savedAt.localeCompare(a.savedAt))
    let used=0
    for(const pack of recent)if((used+=pack.bytes)>128*1024*1024)await removePack(userId,pack.id)
    window.dispatchEvent(new Event('rockdb:packs'))
  })
}

function visitPlan(row:Row,maps:Maps,recent:Row[]){
  const detail=row as unknown as Item
  const item={...detail,media:detail.media??[],details:detail.details??{}}
  const children=new Map<string,Row>()
  // Only keep the same publishable slides and order shown by Explore.
  const ordered=new Set<string>()
  const climbs=new Set<string>()
  for(const slide of photos(item)){
    if(!['PHOTO','TOPO','SOURCE_MAP','GUIDE_DRAWING'].includes(slide.kind))continue
    if(slide.layer){
      // A render digest identifies the revision, but the displayed pixels
      // come from the approved sheet and the paired marked original.
      for(const source of [slide.background,slide.originalPhoto]){
        if(source?.sha256&&ordered.size<6)ordered.add('/api/v1/explorer/media/'+source.sha256)
      }
    }
    if(ordered.size<6)ordered.add('/api/v1/explorer/media/'+slide.sha256)
    for(const route of slide.publication?.routes??[])climbs.add(route.climbId)
    // Explore can replace the original with a cleaned sheet from a climb
    // we just viewed. Retain the matching child record and its rendering.
    const link=linkedSheet(item,slide)
    const child=link&&recent.find(r=>r.id===link.id&&r.parentId===row.id)
    if(child&&link&&ordered.size<6){
      const sheet=photos(child as unknown as Item).find(m=>m.cleaned&&m.publication?.photoSha256===link.sha256)
      if(sheet){
        children.set(child.id,child)
        ordered.add('/api/v1/explorer/media/'+sheet.sha256)
      }
    }
    if(ordered.size>=6)break
  }
  // Keep the compact gallery first. Use remaining recent-visit slots for
  // the source pages that the map chooser can open behind a crop or join.
  if(ordered.size<6){
    const views=placeMapViews(item)
    // Alternate catalogue crops must never displace a signed sheet.
    for(const view of [...views,...views.map(v=>v.catalogueCrop)]){
      if(view?.sha256)ordered.add('/api/v1/explorer/media/'+view.sha256)
      if(ordered.size>=6)break
    }
  }
  const gallery=[...ordered]
  const urls=new Set<string>()
  if(gallery[0])urls.add(gallery[0])
  let localMaps:Maps={sources:[]}
  try{
    const plan=coverage([{id:row.id,...(row.geometry?{geometry:row.geometry}:{extent:item.extent??undefined})}],maps,true)
    localMaps=plan.maps
    for(const url of plan.urls)urls.add(url)
  }catch{/* An unlocated record can still have photos. */}
  for(const url of gallery)urls.add(url)
  const savedClimbNotes=legend && (legend.parent===row.id||legend.parent===row.parentId)
    ? legend.notes.filter(n=>climbs.has(n.id)&&n.id!==row.id) : []
  return {urls,maps:localMaps,children:[...children.values()],savedClimbNotes}
}

async function buildPack(userId:string,selected:string,name:string,fieldEditing:boolean,visit:Row|undefined,vault:NonNullable<ReturnType<typeof currentVault>>){
  await checkDevice(vault)
  const automatic=!!visit
  const [detail,data,maps]=await Promise.all([
    visit??network<Row>('/v1/explorer/detail?'+new URLSearchParams({id:selected})),
    visit?{items:[],revision:String(visit.revision??'local')}:
      network<Snapshot>('/v1/explorer/offline-manifest?'+new URLSearchParams({within:selected})),
    network<Maps>('/v2/explorer/maps')
  ])
  if(!Array.isArray(data.items)||detail.id!==selected)throw Error('Invalid area')
  const id=crypto.randomUUID(), savedAt=new Date().toISOString()
  // Detail and manifest are parallel reads and can straddle a correction.
  const recent=visit?await readValue<Row[]>(vault,'recent:v1')??[]:[]
  const head=currentFormation(detail,(visit?recent:data.items).find(row=>row.id===selected))
  const items=[head,...data.items.filter(row=>row.id!==selected)]
  const localPlan=visit?visitPlan(head,maps,recent):undefined
  if(localPlan){
    if(localPlan.savedClimbNotes.length)items[0]=Object.assign({},head,{savedClimbNotes:localPlan.savedClimbNotes})
    items.push(...localPlan.children)
  }
  const plan=localPlan??coverage(items,maps)
  const revision=visit?String(head.revision??'local'):data.revision
  const bytes=new TextEncoder().encode(JSON.stringify({items,revision,maps:plan.maps,savedAt}))
  const verify=()=>{
    if(currentVault()!==vault||user?.id!==userId)throw Error('Device locked')
  }
  const prefix=userId+':'+vault.device.id+':'
  const timeout=AbortSignal.timeout(300000)
  const budget=(automatic?32:256)*1024*1024
  let size=bytes.length,stored=0
  if(size>budget)throw Error('Choose a smaller area')
  try{
    if(fieldEditing)await saveField(vault,id,selected)
    const savedMedia=new Set<string>()
    for(const url of plan.urls){
      verify()
      if(automatic&&(timeout.aborted||budget-size<1024||!navigator.onLine))break
      let asset:Uint8Array
      try{
        asset=await download(url,timeout,budget-size)
        if(size+asset.length>budget)throw Error('Choose a smaller area')
      }catch(error){
        // Keep the usable parts of a recent visit. Explicit downloads
        // still guarantee all requested assets or preserve the old copy.
        if(automatic)continue
        throw error
      }
      verify()
      await vaultPut(vault,'asset:'+id+':'+url,asset)
      if(url.startsWith('/api/v1/explorer/media/'))savedMedia.add(url.split('/').pop()!)
      size+=asset.length
      stored++
    }
    if(automatic&&plan.urls.size&&!stored)throw Error('No assets available')
    // Originals and tiles have priority. A cached enhancement is optional,
    // private to this pack, and cannot displace the verified source.
    const variants=new Map<string,string>()
    for(const row of items){
      const item=row as unknown as Item
      if(!item.media?.length)continue
      for(const slide of photos({...item,details:item.details??{}})){
        // A traced panel uses the exact clean or marked source in both modes.
        if(slide.layer||!slide.sha256||!savedMedia.has(slide.sha256))continue
        const query=toneQuery(slide)
        if(query)variants.set(slide.sha256,query)
      }
    }
    for(const [hash,query] of variants){
      if(timeout.aborted||budget-size<1024||!navigator.onLine||stored>=800)break
      verify()
      const url='/api/v1/explorer/media/'+hash+query
      const asset=await download(url,timeout,budget-size,hash).catch(()=>undefined)
      if(!asset||size+asset.length>budget)continue
      verify()
      try{await vaultPut(vault,'asset:'+id+':'+url,asset)}catch{break}
      size+=asset.length
      stored++
    }
    await checkDevice(vault)
    verify()
    await vaultPut(vault,'snapshot:'+id,bytes)
    const total=items.length+stored
    const pack:SavedPack={id,name,userId,deviceId:vault.device.id,complete:true,savedAt,bytes:size,total,done:total,fingerprint:revision,place:selected,automatic,editing:fieldEditing,galleryVersion:6,withoutBasemap:!plan.maps.sources.length}
    await saveRecord('pack:'+id,pack)
  }catch(e){
    await deletePrefix(prefix+'asset:'+id+':')
    await deletePrefix(prefix+'field:'+id)
    await deletePrefix(prefix+'snapshot:'+id)
    throw e
  }
}
// One index for both navigation and availability, including other unlocked packs
// and recent details. Embedded access summaries are not standalone details.
export function hasSavedDetail(owner:string,id:string,kind:string){
  if(!local||local.user.id!==owner||currentVault()?.device.userId!==owner)return false
  const row=snapshot?.byId.get(id)
  return !!row&&row.kind===kind
}
export function offlineRead(path:string){
  if(!local||!snapshot || currentVault()?.device.userId!==local.user.id)throw Error('Unlock a saved area')
  const {pathname,searchParams:p}=new URL(path,location.origin)
  if(pathname==='/v2/explorer/maps'){
    if(!(snapshot.maps as Maps).sources)throw Error('Map not downloaded')
    return snapshot.maps
  }
  if(pathname==='/v1/explorer/detail'){
    const id=p.get('id')
    const found=id&&snapshot.byId.get(id)
    if(!found)throw Error('Outside the saved area')
    return found
  }
  if(!['/v1/explorer/items','/v1/explorer/map'].includes(pathname))throw Error('Reconnect to use this feature')
  const hideEmpty=p.get('hideEmptyBoulders')==='true'
  const included=withinSaved(snapshot.items,p.get('within'))
  const rows=snapshot.items.filter(item=>
    (!hideEmpty||matchesProblemFilter(item))&&
    (!p.get('kind')||item.kind===p.get('kind'))&&
    (p.get('outline')==='true'||!p.get('parent')||item.parentId===p.get('parent'))&&
    (!p.get('related')||item.parentId===p.get('related'))&&
    included(item))
  const offset=Number(p.get('offset'))||0,limit=Number(p.get('limit'))||100
  const {items,...counts}=browseList(rows,snapshot.items,p)
  return {contract:'rockdb.explorer-page.v1',schemaVersion:1,items:items.slice(offset,offset+limit),offset,limit,total:items.length,
    unlocated:items.filter(r=>!r.geometry&&!r.extent).length,revision:snapshot.revision,...counts}
}

export function autoEnabled(id:string){
  try{return localStorage.getItem('rockdb-auto:'+id)!=='off'}catch{return false}
}
export async function rememberPlace(owner:string,item:Row){
  if(!item.id||!item.name||local||!autoEnabled(owner)||user?.id!==owner)return
  await navigator.locks.request('rockdb-recent:'+owner,async()=>{
    const vault=await deviceVault(owner)
    const recent=await readValue<Row[]>(vault,'recent:v1')??[]
    const head=currentFormation(item,recent.find(r=>r.id===item.id))
    await writeValue(vault,'recent:v1',[head,...recent.filter(r=>r.id!==item.id)].slice(0,60))
  })
}
export async function prepareVisit(owner:string,id:string){
  if(!autoEnabled(owner)||local||user?.id!==owner||!navigator.onLine||document.hidden)return
  const net=(navigator as Navigator&{connection?:{saveData?:boolean;type?:string}}).connection
  if(net?.saveData||net?.type==='cellular')return
  const vault=await deviceVault(owner)
  const row=(await readValue<Row[]>(vault,'recent:v1'))?.find(r=>r.id===id)
  if(!row||!['BOULDER','CLIFF','SECTOR','ROUTE','PROBLEM'].includes(row.kind))return
  await savePack(owner,id,row.name,undefined,false,row)
}
