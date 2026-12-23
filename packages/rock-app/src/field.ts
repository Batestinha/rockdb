import {z} from 'zod'
import {checkRockdevOfflineDevice,enrollRockdevOfflineDevice,readVerifiedRockdevOfflinePermit} from './offline-permit'
import {checkDevice,currentVault,record,records,saveRecord,unlockVault,vaultGet,vaultPut,type Device,type Vault} from './vault'
import {network} from './transport'
import type {Access} from './contract'
import {CatalogRequestError} from './catalog-request'

const root='/development/v1/rockdev/climbing/records/'
const permission='rockdev.curate'
const key='field-drafts:v1'
const bytes=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value))
const data=(value:Uint8Array)=>JSON.parse(new TextDecoder().decode(value))
const change=z.object({expectedRevision:z.number().int().positive(),mutationId:z.string().uuid(),reset:z.array(z.never()).max(0),
  patch:z.object({name:z.string().max(240).optional(),description:z.string().max(100000).optional(),
    grade:z.object({system:z.string(),value:z.string()}).strict().nullable().optional()}).strict()}).strict()
type Entry={id:string;name:string;revision:number;[key:string]:unknown}
type Draft={original:Entry;update:z.infer<typeof change>}
type Field={record:Entry;permit:Awaited<ReturnType<typeof enrollRockdevOfflineDevice>>}
let live:Access|undefined
const opened=new Map<string,{record:Entry;expiry:number}>()
let expires=0
let expiryTimer:number|undefined
const address=(id:string)=>root+encodeURIComponent(id)
const fence=(userId:string)=>'field-revoked:'+userId
const permitted=(access:Access|undefined)=>access?.development&&access.actions.includes(permission)
export function closeField(){
  window.clearTimeout(expiryTimer)
  opened.clear();live=undefined;expires=0
}
export async function liveField(access?:Access){
  live=access
  if(access&&!permitted(access)){
    const last=await record<number>('field-enrolled:'+access.user.id)
    if(last && last>(await record<number>(fence(access.user.id))??0))await saveRecord(fence(access.user.id),Date.now())
  }
}
function verify(v:Vault){
  if(v!==currentVault()||!(opened.size>0&&Date.now()<expires||permitted(live)&&live?.user.id===v.device.userId))
    throw Error('Development access required')
}
async function readDrafts(v:Vault):Promise<Draft[]> {
  verify(v)
  const list=await vaultGet(v,key)
  verify(v)
  return list?data(list):[]
}
async function device(userId:string,pin?:string) {
  if(!((live?.user.id===userId&&permitted(live))||(opened.size>0&&Date.now()<expires&&currentVault()?.device.userId===userId)))
    throw Error('Access denied')
  let v=currentVault()
  if(!v||v.device.userId!==userId){
    const device=(await records<Device>('device:')).find(d=>!d.revoked&&d.userId===userId)
    if(!device)return
    v=await unlockVault(device,pin)
  }
  verify(v)
  return v
}
async function exclusive<T>(v:Vault,fn:(drafts:Draft[])=>Promise<T>){
  return navigator.locks.request('rockdb-field:'+v.device.id,async()=>{
    const drafts=await readDrafts(v)
    const result=await fn(drafts)
    verify(v)
    await vaultPut(v,key,bytes(drafts))
    return result
  })
}
export async function saveField(v:Vault,pack:string,id:string){
  verify(v)
  const permit=await enrollRockdevOfflineDevice(v.device.id)
  await readVerifiedRockdevOfflinePermit(permit,v.device.userId,v.device.id,permission)
  const entry=await network<Entry>(address(id))
  if(entry.id!==id||!Number.isInteger(entry.revision)||!entry.name)throw Error('Invalid field record')
  verify(v)
  await saveRecord('field-enrolled:'+v.device.userId,Date.now())
  await vaultPut(v,'field:'+pack,bytes({record:entry,permit}))
}
export async function openField(v:Vault,pack:string,onExpire:()=>void){
  const value=await vaultGet(v,'field:'+pack)
  if(!value)return false
  const field:Field=data(value)
  const claims=await readVerifiedRockdevOfflinePermit(field.permit,v.device.userId,v.device.id,permission)
  const blocked=await record<number>(fence(v.device.userId))
  if(!claims.permissions.includes('rockdev.view')||blocked&&claims.iat*1000<=blocked||currentVault()!==v)return false
  const expiry=Math.min(claims.exp*1000,v.expiry)
  const path=address(field.record.id)
  // The newest snapshot of each place wins. Each record keeps its own permit.
  if(expiry<=Date.now())return false
  if(!opened.has(path))opened.set(path,{record:field.record,expiry})
  window.clearTimeout(expiryTimer)
  function checkExpiry(){
    if(currentVault()!==v){closeField();onExpire();return}
    const now=Date.now()
    expires=0
    for(const [key,item] of opened){
      if(now>=item.expiry)opened.delete(key)
      else expires=Math.max(expires,item.expiry)
    }
    if(!opened.size){closeField();onExpire();return}
    expiryTimer=window.setTimeout(checkExpiry,Math.min(60000,...[...opened.values()].map(item=>item.expiry-now)))
  }
  checkExpiry()
  return opened.size>0
}
export function fieldPlaces(){
  return [...opened.values()].filter(row=>row.expiry>Date.now()).map(({record})=>({id:record.id,name:record.name}))
}
export async function fieldRequest(path:string,init:RequestInit){
  const v=currentVault(),row=opened.get(path)
  if(!v||!row||row.expiry<=Date.now())throw Error('Save this place for fieldwork first')
  const item=row.record
  if(!init.method||init.method==='GET'){
    const draft=(await readDrafts(v)).find(d=>d.original.id===item.id)
    return draft?{...draft.original,...draft.update.patch}:item
  }
  if(init.method!=='PATCH'||typeof init.body!=='string')throw Error('Reconnect to make this change')
  const update=change.parse(JSON.parse(init.body))
  return exclusive(v,async drafts=>{
    const draft=drafts.find(d=>d.original.id===item.id)
    const original=draft?.original??item
    if(update.expectedRevision!==original.revision)throw new CatalogRequestError('Conflict',409)
    update.patch={...draft?.update.patch,...update.patch}
    if(draft)draft.update=update
    else drafts.push({original,update})
    return {record:{...original,...update.patch},queued:true}
  })
}
export async function fieldDrafts(userId:string,pin?:string){
  const v=await device(userId,pin)
  if(!v)return []
  return (await readDrafts(v)).map(({original,update})=>({id:original.id,name:update.patch.name??original.name,revision:original.revision}))
}
async function finish(userId:string,id:string,sync:boolean,pin?:string){
  const v=await device(userId,pin)
  if(!v)throw Error('Device unavailable')
  return exclusive(v,async drafts=>{
    const index=drafts.findIndex(d=>d.original.id===id)
    if(index<0)throw Error('Draft unavailable')
    if(sync){
      if(!navigator.onLine||!permitted(live)||live?.user.id!==userId)throw Error('Reconnect first')
      await checkDevice(v)
      if(!await checkRockdevOfflineDevice(v.device.id)){
        await saveRecord(fence(userId),Date.now())
        throw Error('Device revoked')
      }
      verify(v)
      const result=await network<{record:Entry}>(address(id),{method:'PATCH',body:JSON.stringify(drafts[index].update)})
      if(result.record?.id!==id||result.record.revision<=drafts[index].original.revision)throw Error('Unconfirmed edit')
      window.dispatchEvent(new Event('rockdb:records-changed'))
    }
    drafts.splice(index,1)
  })
}
export const discardFieldDraft=(userId:string,id:string,pin?:string)=>finish(userId,id,false,pin)
export const syncFieldDraft=(userId:string,id:string,pin?:string)=>finish(userId,id,true,pin)
