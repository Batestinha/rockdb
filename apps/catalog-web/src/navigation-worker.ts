/// <reference lib="webworker" />
import {announceNavigationWorkerReady,installOfflineNavigationFetch} from '@topomare/rockexplorer/map/offline-navigation-worker';
import workerUrl from 'routewasm/worker?url';
// The encrypted pack is readable only on the main thread: each asset is requested
// over its own channel. A silent main thread answers as a gateway timeout.
installOfflineNavigationFetch((_area,path)=>new Promise<BodyInit|Response>((resolve,reject)=>{
 const channel=new MessageChannel(),timer=setTimeout(()=>{channel.port1.close();resolve(new Response(null,{status:504}));},10000);
 channel.port1.onmessage=event=>{clearTimeout(timer);channel.port1.close();
  if(event.data.bytes)resolve(event.data.bytes as Uint8Array<ArrayBuffer>);else reject(Error(String(event.data.error??'Saved navigation asset unavailable')));};
 self.postMessage({type:'ROCKDB_NAVIGATION_ASSET',path},{transfer:[channel.port2]});
}));
await import(/* @vite-ignore */ workerUrl);
announceNavigationWorkerReady();
