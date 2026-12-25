import {deviceVault,readValue,writeValue} from './device'
import {currentVault} from './vault'
import {autoEnabled,listOfflineAccounts,openOffline,rememberLegend,rememberPlace} from './offline'
import {liveField,fieldRequest} from './field'
import {unsentPatch} from './contributions'
import {z} from 'zod'
import type {Access} from './contract'
import {platformRequest,network,decode} from './transport'
import {getQueue,queueAccount} from './queue'
import {keepsReads,keptRead} from './library'
import {offlineRead,offlineUser,resetOffline,setAccount} from './offline'

const projection=z.object({
  user:z.object({id:z.string().uuid(),displayName:z.string()}),
  development:z.boolean(),actions:z.array(z.string()),
  ingest:z.object({view:z.literal(true),review:z.boolean(),operate:z.boolean(),configure:z.boolean()}).nullable()
}).strict().refine(c=>c.development||!c.ingest)
let generation=0
let account:string|undefined
const remembered='rockdb-last-account'
function rememberAccount(id?:string){
  try{if(id)localStorage.setItem(remembered,id);else localStorage.removeItem(remembered)}catch{/* No automatic resume */}
}

export async function resumeOffline(owner=account){
  if(offlineUser())return offlineUser()!
  const ticket=++generation
  const last=localStorage.getItem(remembered)
  if(!last||owner&&last!==owner)return null
  const device=(await listOfflineAccounts()).find(d=>d.userId===last&&!d.pin)
  if(!device||ticket!==generation)return null
  const session=await openOffline(device.id)
  if(ticket!==generation||session.user.id!==last){resetOffline();return null}
  return session
}
type JournalPage={entries:unknown[];nextCursor?:string}
type Journal={path:string;data:JournalPage}[]
async function journal(owner:string,path:string){
  const vault=await deviceVault(owner)
  const pages=await readValue<Journal>(vault,'journal:v1')
  return pages?.find(page=>page.path===path)?.data
}
async function cacheJournal(owner:string,path:string,data:JournalPage){
  if(!autoEnabled(owner)||path.includes('climbId=')||!Array.isArray(data.entries))return
  await navigator.locks.request('rockdb-journal:'+owner,async()=>{
    const vault=await deviceVault(owner)
    const pages=await readValue<Journal>(vault,'journal:v1')??[]
    await writeValue(vault,'journal:v1',[{path,data},...pages.filter(p=>p.path!==path)].slice(0,30))
  })
}
function queued<T>(owner:string,id:string,payload:string){
  const {entry,version}=JSON.parse(payload)
  const queue=getQueue(owner)
  let name=entry.climbId
  try{name=(offlineRead('/v1/explorer/detail?id='+encodeURIComponent(name)) as {name:string}).name}catch{/* Only the identifier is available. */}
  queue.enqueuePut(id,entry,version,name)
  if(localStorage.getItem('rockdb-logbook-queue-v1:'+owner)!==JSON.stringify(queue.list()))throw Error('Unable to persist entry')
  return {queued:true} as T
}
export async function loadAccess():Promise<Access|null>{
  const ticket=++generation
  if(!navigator.onLine && offlineUser())return offlineUser()!
  try {
    const response=await platformRequest('/v1/rockdb/capabilities').catch(error=>{
      if(offlineUser())return null
      throw error
    })
    if(!response)return offlineUser()??null
    const access=response.status===401 ? null : projection.parse(await decode(response))
    if(ticket===generation){
      const changed=account!==access?.user.id || !!offlineUser()
      const reconnect=!!offlineUser()
      if(changed)resetOffline()
      if(reconnect)window.dispatchEvent(new Event('rockdb:records-changed'))
      account=access?.user.id
      rememberAccount(account)
      queueAccount(account)
      setAccount(access?.user)
      await liveField(access??undefined)
      if(account && navigator.onLine && getQueue(account).list().length)void getQueue(account).flush()
    }
    return access
  } catch(error) {
    if(ticket===generation){
      if(error instanceof TypeError || error instanceof DOMException && error.name==='TimeoutError'){
        const saved=await resumeOffline(account).catch(()=>null)
        if(saved)return saved
      }else rememberAccount()
      account=undefined;queueAccount();resetOffline()
    }
    throw error
  }
}
export function signIn() {
  const locale=navigator.language.startsWith('pt')?'pt-PT':'en'
  location.assign('/platform-api/v1/auth/login?'+new URLSearchParams({locale,returnTo:location.pathname+location.search+location.hash}))
}
export async function signOut(){
  generation++
  rememberAccount()
  account=undefined;queueAccount();resetOffline()
  window.dispatchEvent(new Event('topomare:signed-out'))
  if(!navigator.onLine)return
  const result=await decode<{logoutUrl:string}>(await platformRequest('/v1/auth/logout/workspace',{method:'POST'}))
  const url=new URL(result.logoutUrl)
  if(url.protocol!=='https:' && url.hostname!=='localhost')throw Error('Invalid logout URL')
  location.assign(url.href)
}

export async function request<T>(path:string,init:RequestInit={}):Promise<T>{
  const user=offlineUser()?.user.id??account
  const offline=!!offlineUser()||!navigator.onLine
  const history=path.startsWith('/v1/logbook/entries?')||path==='/v1/logbook/entries'
  const reading=!init.method||init.method==='GET'
  const localAccess=offlineUser()
  if(localAccess&&currentVault()?.device.userId!==localAccess.user.id)throw Error('Device locked')
  const entry=/^\/v1\/logbook\/entries\/([0-9a-f-]{36})$/i.exec(path)
  if(offline&&entry&&user&&init.method==='PUT'&&typeof init.body==='string')return queued<T>(user,entry[1],init.body)
  if(offline){
    if(path.startsWith('/development/')){
      // Nothing is sent from a device-only session: a write fails like a lost connection, and its caller saves it
      // in the contribution queue.
      if(!reading)throw new TypeError('Offline')
      // What Library kept with a saved lead answers for it while there is no connection.
      if(user&&keepsReads(path)){
        const kept=await keptRead(user,path).catch(()=>undefined)
        if(kept!==undefined)return kept as T
      }
      const saved=await fieldRequest(path,init) as Record<string,unknown>
      const unsent=unsentPatch(path)
      return (unsent?{...saved,...unsent}:saved) as T
    }
    if(init.method && init.method!=='GET') throw Error('Reconnect to make this change')
    if(history&&user)return (await journal(user,path)??{entries:[]}) as T
    return offlineRead(path) as T
  }
  let result:T
  try{result=await network<T>(path,init)}
  catch(error){
    if(user&&account===user&&!init.signal?.aborted&&(error instanceof TypeError||error instanceof DOMException&&error.name==='TimeoutError')){
      // A transport failure can precede the browser's offline event. The server
      // deduplicates retries using the original entry UUID and version.
      if(entry&&init.method==='PUT'&&typeof init.body==='string'){
        const result=queued<T>(user,entry[1],init.body)
        window.dispatchEvent(new Event('rockdb:reauthorize'))
        return result
      }
      if(history&&reading){
        const cached=await journal(user,path).catch(()=>undefined)
        if(cached)return cached as T
      }
      if(reading&&keepsReads(path)){
        const kept=await keptRead(user,path).catch(()=>undefined)
        if(kept!==undefined)return kept as T
      }
      if(reading&&path.startsWith('/v1/explorer/detail?')){
        const key=new URLSearchParams(path.split('?')[1]).get('id')
        const rows=await deviceVault(user).then(v=>readValue<{id:string}[]>(v,'recent:v1')).catch(()=>undefined)
        const found=rows?.find(r=>r.id===key)
        if(found)return found as T
      }
    }
    throw error
  }
  if(reading&&user&&account===user&&!init.signal?.aborted){
    if(path.startsWith('/v1/explorer/items?parent=')&&autoEnabled(user))
      rememberLegend(path,result as Parameters<typeof rememberLegend>[1])
    if(history)void cacheJournal(user,path,result as JournalPage).catch(()=>{})
    if(path.startsWith('/v1/explorer/detail?'))void rememberPlace(user,result as Parameters<typeof rememberPlace>[1]).catch(()=>{})
  }
  if(init.method && !['GET','HEAD'].includes(init.method.toUpperCase()) && !path.startsWith('/ingest/'))
    window.dispatchEvent(new Event('rockdb:records-changed'))
  return result
}
window.addEventListener('online',()=>window.dispatchEvent(new Event('rockdb:reauthorize')))
