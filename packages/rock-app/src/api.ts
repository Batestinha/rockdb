import {liveField,fieldRequest} from './field'
import {z} from 'zod'
import type {Access} from './contract'
import {platformRequest,network,decode} from './transport'
import {getQueue,queueAccount} from './queue'
import {offlineRead,offlineUser,resetOffline,setAccount} from './offline'

const projection=z.object({
  user:z.object({id:z.string().uuid(),displayName:z.string()}),
  development:z.boolean(),actions:z.array(z.string()),
  ingest:z.object({view:z.literal(true),review:z.boolean(),operate:z.boolean(),configure:z.boolean()}).nullable()
}).strict().refine(c=>c.development||!c.ingest)
let generation=0
let account:string|undefined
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
      queueAccount(account)
      setAccount(access?.user)
      await liveField(access??undefined)
      if(account && navigator.onLine && getQueue(account).list().length)void getQueue(account).flush()
    }
    return access
  } catch(error) {
    if(ticket===generation){account=undefined;queueAccount();resetOffline()}
    throw error
  }
}
export function signIn() {
  const locale=navigator.language.startsWith('pt')?'pt-PT':'en'
  location.assign('/platform-api/v1/auth/login?'+new URLSearchParams({locale,returnTo:location.pathname+location.search+location.hash}))
}
export async function signOut(){
  generation++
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
  const entry=/^\/v1\/logbook\/entries\/([0-9a-f-]{36})$/i.exec(path)
  if(offline && entry && user && init.method==='PUT' && typeof init.body==='string'){
    const {entry:body,version}=JSON.parse(init.body)
    const queue=getQueue(user)
    queue.enqueuePut(entry[1],body,version,body.climbId)
    if(!localStorage.getItem('rockdb-logbook-queue-v1:'+user))throw Error('Unable to persist entry')
    return {queued:true} as T
  }
  if(offline){
    if(path.startsWith('/development/'))return await fieldRequest(path,init) as T
    if(init.method && init.method!=='GET') throw Error('Reconnect to make this change')
    if(path.startsWith('/v1/logbook/entries?')||path==='/v1/logbook/entries')return {entries:[]} as T
    return offlineRead(path) as T
  }
  const result=await network<T>(path,init)
  if(init.method && !['GET','HEAD'].includes(init.method.toUpperCase()) && !path.startsWith('/ingest/'))
    window.dispatchEvent(new Event('rockdb:records-changed'))
  return result
}
window.addEventListener('online',()=>window.dispatchEvent(new Event('rockdb:reauthorize')))
