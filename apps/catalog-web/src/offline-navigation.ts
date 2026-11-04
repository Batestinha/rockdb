import type {NavigationDataset} from '@topomare/rockdb-contracts';
import {navigationDigest} from '@topomare/rockexplorer/map/offline-navigation';
import type {NavigationStore} from '@topomare/rockexplorer/map/navigation-provider';
import {currentVault,vaultGet} from './offline-vault.js';
let activePack:string|undefined;
export const setNavigationPack=(id:string|undefined)=>{activePack=id;};
export const navigationAssetUrl=(dataset:NavigationDataset,index:number)=>'/api/v1/explorer/navigation/'+dataset.bundle.sha256+'/'+index;
async function readAsset(pack:string,dataset:NavigationDataset,path:string){
 const vault=currentVault();if(!vault||activePack!==pack)throw Error('Unlock downloads before routing offline');
 const index=dataset.assets.findIndex(a=>a.path===path),asset=dataset.assets[index];if(!asset)throw Error('This route needs graph coverage outside the downloaded area');
 const value=await vaultGet(vault,'asset:'+pack+':'+navigationAssetUrl(dataset,index));if(!value)throw Error('Navigation data is missing; download this area again');
 const offset=4+new DataView(value.buffer,value.byteOffset,value.byteLength).getUint32(0),bytes=value.slice(offset);
 if(bytes.length!==asset.byteSize||await navigationDigest(bytes)!==asset.sha256)throw Error('Navigation data is damaged; download this area again');return bytes;
}
/** The unlocked encrypted pack is RockDB's navigation store. The complete published
 * inventory is verified before every cold engine start; the worker reads each
 * asset again through a channel to this thread, since only it can open the vault. */
export function navigationStore(datasets:readonly NavigationDataset[]):NavigationStore<NavigationDataset>{
 return {
  areas:async()=>activePack?datasets.map(dataset=>({id:activePack!,dataset})):[],
  async verify(area,signal){for(const asset of area.dataset.assets){signal.throwIfAborted();await readAsset(area.id,area.dataset,asset.path);}},
  createWorker(area){
   const worker=new Worker(new URL('./navigation-worker.ts',import.meta.url),{type:'module'});
   worker.addEventListener('message',event=>{
    if(event.data?.type!=='ROCKDB_NAVIGATION_ASSET'||!event.ports[0])return;
    const port=event.ports[0];
    void readAsset(area.id,area.dataset,String(event.data.path)).then(bytes=>port.postMessage({bytes},[bytes.buffer])).catch(()=>port.postMessage({error:'Saved navigation asset unavailable'})).finally(()=>port.close());
   });
   return worker;
  },
 };
}
