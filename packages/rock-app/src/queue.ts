import {LogbookQueue,browserStorage} from './logbook-queue'
import type {LogbookEntry} from '@topomare/rockdb-contracts'
import {network} from './transport'
let active:string|undefined
let instance:LogbookQueue|undefined
export function queueAccount(id?:string) {
  if(active!==id){instance=undefined;active=id}
}
export function getQueue(userId:string) {
  function assertOwner(){if(userId!==active)throw Error('Please reconnect to your account')}
  assertOwner()
  return instance??=new LogbookQueue('rockdb-logbook-queue-v1:'+userId,browserStorage(),{
    put(id,entry,version){
      assertOwner()
      return network<LogbookEntry>('/v1/logbook/entries/'+encodeURIComponent(id),{method:'PUT',body:JSON.stringify({entry,version})})
    },
    async delete(id){
      assertOwner()
      await network('/v1/logbook/entries/'+encodeURIComponent(id),{method:'DELETE'})
    },
    async version(id,climbId){
      assertOwner()
      const {entries}=await network<{entries:LogbookEntry[]}>('/v1/logbook/entries?'+new URLSearchParams({climbId}))
      return entries.find(e=>e.id===id)?.version??null
    }
  })
}
