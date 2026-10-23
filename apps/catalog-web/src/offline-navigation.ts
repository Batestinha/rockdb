import type {NavigationDataset,NavigationRequest} from '@topomare/rockdb-contracts';
import {navigationCovers,navigationDigest,offlineNavigationRoute} from '@topomare/rockexplorer/map/offline-navigation';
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
export async function routeOffline(request:NavigationRequest,signal:AbortSignal,datasets:NavigationDataset[]){
 const pack=activePack,dataset=datasets.find(d=>navigationCovers(d,request.origin)&&navigationCovers(d,request.destination));
 if(!pack||!dataset)throw Error('Download navigation data covering both points before routing offline');
 // Verify the complete published graph inventory before starting a cold engine.
 for(const asset of dataset.assets){signal.throwIfAborted();await readAsset(pack,dataset,asset.path);}
 return offlineNavigationRoute(request,signal,{id:pack,dataset},()=>{
  const worker=new Worker(new URL('./navigation-worker.ts',import.meta.url),{type:'module'});
  worker.addEventListener('message',event=>{
   if(event.data?.type!=='ROCKDB_NAVIGATION_ASSET'||!event.ports[0])return;
   const port=event.ports[0];void readAsset(pack,dataset,String(event.data.path)).then(bytes=>port.postMessage({bytes},[bytes.buffer])).catch(()=>port.postMessage({error:'Saved navigation asset unavailable'})).finally(()=>port.close());
  });return worker;
 });
}
