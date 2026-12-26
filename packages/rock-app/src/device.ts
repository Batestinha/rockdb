import {checkDevice,createVault,currentVault,deviceNeedsPin,records,unlockVault,vaultGet,vaultPut,type Device,type Vault} from './vault'
import {useCallback,useEffect,useState} from 'react'
import type {Access} from './contract'

// The same account/device vault protects both library and field notes.
// Never unlock another user's vault, enroll offline or bypass an existing PIN.
let active:Access['user']|undefined
export function deviceAccount(user?:Access['user']) { active=user }

export async function deviceVault(owner:string,pin?:string) {
  const account=active
  if(!account||account.id!==owner)throw Error('Account changed')
  const open=async()=>{
    if(active?.id!==owner)throw Error('Account changed')
    const existing=currentVault()
    if(existing?.device.userId===owner)return existing
    const device=(await records<Device>('device:')).find(d=>d.userId===owner&&!d.revoked)
    if(!device&&!navigator.onLine)throw Error('No device')
    if(device&&deviceNeedsPin(device)&&!pin)throw Error('PIN')
    const vault=device?await unlockVault(device,pin):await createVault({authenticated:true,user:account},pin)
    if(active?.id!==owner||vault!==currentVault())throw Error('Account changed')
    if(device&&navigator.onLine)await checkDevice(vault)
    return vault
  }
  return navigator.locks.request('rockdb-open:'+owner,open)
}

export async function readValue<T>(vault:Vault,key:string):Promise<T|undefined>{
  const data=await vaultGet(vault,key)
  if(currentVault()!==vault||active?.id!==vault.device.userId)throw Error('Device locked')
  return data?JSON.parse(new TextDecoder().decode(data)):undefined
}

export async function writeValue(vault:Vault,key:string,value:unknown){
  if(currentVault()!==vault||active?.id!==vault.device.userId)throw Error('Device locked')
  await vaultPut(vault,key,new TextEncoder().encode(JSON.stringify(value)))
}

export function useDeviceList<T>(owner:string,key:string){
  const [items,set]=useState<T[]>()
  const [error,failed]=useState(false)
  const [revision,load]=useState(0)
  useEffect(()=>{
    let canceled=false
    failed(false)
    deviceVault(owner).then(v=>readValue<T[]>(v,key)).then(value=>{
      if(!canceled)set(value??[])
    }).catch(()=>{if(!canceled)failed(true)})
    return ()=>{canceled=true}
  },[owner,key,revision])
  async function update(change:(old:T[])=>T[]){
    try{
      await navigator.locks.request('rockdb:'+key+':'+owner,async()=>{
        const vault=await deviceVault(owner)
        const data=change(await readValue<T[]>(vault,key)??[])
        await writeValue(vault,key,data)
        set(data)
        failed(false)
      })
      return true
    }catch{failed(true);return false}
  }
  const retry=useCallback(()=>load(n=>n+1),[])
  return {items,error,update,retry}
}
