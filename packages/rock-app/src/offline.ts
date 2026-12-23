import {closeField,openField,saveField} from './field'
export {fieldDrafts,syncFieldDraft,discardFieldDraft} from './field'
import {activateOffline,checkDevice,createVault,currentVault,deletePrefix,deviceNeedsPin,lockVault,record,records,saveRecord,unlockVault,vaultGet,vaultPut,type Device,type SavedPack} from './vault'
import {queueAccount} from './queue'
import type {Access} from './contract'
import {network,send} from './transport'
import {coverage,type Maps} from './coverage'
import {digest} from './vault'

type Row={id:string;name:string;kind:string;parentId?:string;description?:string;geometry?:{type:string;coordinates:number[]};path?:{id:string}[]}
type Snapshot={items:Row[];revision:string;maps:unknown}
let local:Access|undefined
let user:Access['user']|undefined
let snapshot:Snapshot|undefined
export function offlineUser(){return local}
export function setAccount(next?:Access['user']){user=next}
export function resetOffline(){closeField();lockVault();local=undefined;snapshot=undefined;user=undefined}
export async function listOfflineAccounts(){
  const packs=await records<SavedPack>('pack:')
  return (await records<Device>('device:')).filter(d=>!d.revoked && packs.some(p=>p.deviceId===d.id&&p.userId===d.userId&&p.complete))
    .map(d=>({id:d.id,userId:d.userId,displayName:d.displayName,pin:deviceNeedsPin(d)}))
}
export async function openOffline(id:string,pin?:string,packId?:string):Promise<Access>{
  resetOffline()
  const device=await record<Device>('device:'+id)
  if(!device || device.revoked || device.id!==id)throw Error('Device unavailable')
  const vault=await unlockVault(device,pin)
  const packs=(await records<SavedPack>('pack:')).filter(p=>p.complete&&p.deviceId===id&&p.userId===device.userId)
  const selected=packId?packs.find(p=>p.id===packId):packs.sort((a,b)=>b.savedAt.localeCompare(a.savedAt))[0]
  if(!selected)throw Error('Saved area unavailable')
  const bytes=await vaultGet(vault,'snapshot:'+selected.id)
  if(!bytes)throw Error('Incomplete saved area')
  const data=JSON.parse(new TextDecoder().decode(bytes)) as Snapshot
  if(!Array.isArray(data.items)||currentVault()!==vault)throw Error('Unavailable')
  if(navigator.serviceWorker?.controller)await activateOffline(vault,selected.id)
  user={id:device.userId,displayName:device.displayName}
  snapshot={...data,maps:{...(data.maps as Maps),offlinePack:selected.id}}
  queueAccount(user.id)
  const development=await openField(vault,selected.id,()=>{
    if(local?.user.id!==device.userId)return
    local={...local,development:false,actions:[],ingest:null}
    window.dispatchEvent(new Event('rockdb:field-expired'))
  }).catch(()=>false)
  if(currentVault()!==vault)throw Error('Device locked')
  return local={user,development,actions:development?['rockdev.curate']:[],ingest:null}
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
  if(local){resetOffline();location.reload()}
}

export async function needsPin(userId:string){
  checkUser(userId)
  if(currentVault()?.device.userId===userId)return false
  const device=(await records<Device>('device:')).find(d=>d.userId===userId&&!d.revoked)
  return !!device&&deviceNeedsPin(device)
}

async function download(url:string,signal:AbortSignal){
  const res=await send(url,{signal})
  const media=url.startsWith('/api/v1/explorer/media/')
  const type=res.headers.get('content-type')??'application/octet-stream'
  if((res.status!==200 && (media||res.status!==204))||type.includes('text/html')||
      Number(res.headers.get('content-length'))>32*1024*1024)throw Error('Cannot save asset')
  const bytes=new Uint8Array(await res.arrayBuffer())
  if(bytes.length>32*1024*1024 || (media && await digest(bytes)!==url.split('/').pop()))throw Error('Invalid asset')
  const header=new TextEncoder().encode(JSON.stringify({type,status:res.status}))
  const data=new Uint8Array(4+header.length+bytes.length)
  new DataView(data.buffer).setUint32(0,header.length)
  data.set(header,4);data.set(bytes,4+header.length)
  return data
}

export async function savePack(userId:string,selected:string,name:string,pin?:string,fieldEditing=false){
  const account=checkUser(userId)
  if(!selected || !name.trim())throw Error('Select an area')
  const device=(await records<Device>('device:')).find(d=>d.userId===userId&&!d.revoked)
  const existing=currentVault()
  const vault=existing?.device.userId===userId?existing:device?await unlockVault(device,pin):await createVault({authenticated:true,user:account},pin)
  await checkDevice(vault)
  const [detail,data,maps]=await Promise.all([
    network<Row>('/v1/explorer/detail?'+new URLSearchParams({id:selected})),
    network<Snapshot>('/v1/explorer/offline-manifest?'+new URLSearchParams({within:selected})),
    network<Maps>('/v2/explorer/maps')
  ])
  if(!Array.isArray(data.items)||detail.id!==selected)throw Error('Invalid area')
  const id=crypto.randomUUID(), savedAt=new Date().toISOString()
  const items=[detail,...data.items.filter(row=>row.id!==selected)]
  const plan=coverage(items,maps)
  const bytes=new TextEncoder().encode(JSON.stringify({items,revision:data.revision,maps:plan.maps,savedAt}))
  const verify=()=>{
    if(currentVault()!==vault||user?.id!==userId)throw Error('Device locked')
  }
  const prefix=userId+':'+vault.device.id+':'
  const timeout=AbortSignal.timeout(300000)
  let size=bytes.length
  try{
    if(fieldEditing)await saveField(vault,id,selected)
    for(const url of plan.urls){
      verify()
      const data=await download(url,timeout)
      if((size+=data.length)>256*1024*1024)throw Error('Choose a smaller area')
      verify()
      await vaultPut(vault,'asset:'+id+':'+url,data)
    }
    await checkDevice(vault)
    verify()
    await vaultPut(vault,'snapshot:'+id,bytes)
    const total=items.length+plan.urls.size
    const pack:SavedPack={id,name,userId,deviceId:vault.device.id,complete:true,savedAt,bytes:size,total,done:total,fingerprint:data.revision}
    await saveRecord('pack:'+id,pack)
  }catch(e){
    await deletePrefix(prefix+'asset:'+id+':')
    await deletePrefix(prefix+'field:'+id)
    await deletePrefix(prefix+'snapshot:'+id)
    throw e
  }
}
export function offlineRead(path:string){
  if(!local||!snapshot || currentVault()?.device.userId!==local.user.id)throw Error('Unlock a saved area')
  const {pathname,searchParams:p}=new URL(path,location.origin)
  if(pathname==='/v2/explorer/maps')return snapshot.maps
  if(pathname==='/v1/explorer/detail'){
    const found=snapshot.items.find(item=>item.id===p.get('id'))
    if(!found)throw Error('Outside the saved area')
    return found
  }
  if(!['/v1/explorer/items','/v1/explorer/map'].includes(pathname))throw Error('Reconnect to use this feature')
  const q=(p.get('q')??'').toLocaleLowerCase()
  const rows=snapshot.items.filter(item=>
    (!q||[item.name,item.description].join(' ').toLocaleLowerCase().includes(q))&&
    (!p.get('kind')||item.kind===p.get('kind'))&&
    (!p.get('parent')||item.parentId===p.get('parent'))&&
    (!p.get('within')||item.path?.some(n=>n.id===p.get('within'))))
  const offset=Number(p.get('offset'))||0,limit=Number(p.get('limit'))||100
  return {contract:'rockdb.explorer-page.v1',schemaVersion:1,items:rows.slice(offset,offset+limit),offset,limit,total:rows.length,
    unlocated:rows.filter(r=>!r.geometry).length,revision:snapshot.revision}
}
