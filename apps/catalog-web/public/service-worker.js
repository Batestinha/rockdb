import {createOfflineShell} from './__SHELL_MODULE__';
/* RockDB owns this scope and cache. Protected content is encrypted in IndexedDB. */
const SHELL='rockdb-shell-v2-__BUILD__',ASSETS=__ASSETS__,sessions=new Map();
const shell=createOfflineShell({assets:ASSETS,cacheName:SHELL,retainedCachePrefixes:['rockdb-shell-'],
  canPrepareBackground:async()=>(await self.clients.matchAll({type:'window',includeUncontrolled:true}))
    .some(client=>client.visibilityState==='visible'&&client.url.startsWith(self.registration.scope))});
self.addEventListener('install',event=>event.waitUntil(shell.install().then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim().then(()=>shell.cleanup())));
self.addEventListener('message',event=>{if(!event.source?.id)return;
  if(event.data?.type==='ROCKEXPLORER_SHELL_BUSY')shell.pause(Number(event.data.milliseconds)||0);
  if(event.data?.type==='ROCKEXPLORER_PREPARE_SHELL')event.waitUntil((event.data.explicit?shell.prepare():shell.prepareBackground()).then(()=>event.ports[0]?.postMessage({ready:true}),()=>event.ports[0]?.postMessage({ready:false})));
  if(event.data?.type==='ROCKDB_LOCK')sessions.delete(event.source.id);
  if(event.data?.type==='ROCKDB_UNLOCK'&&event.data.expiry>Date.now()&&event.data.key instanceof CryptoKey){sessions.set(event.source.id,event.data);event.ports[0]?.postMessage({ready:true});}
});
function getRecord(key){return new Promise((resolve,reject)=>{const r=indexedDB.open('topomare-rockdb-offline-v1',1);r.onerror=()=>reject(r.error);r.onsuccess=()=>{const db=r.result;if(!db.objectStoreNames.contains('records')){db.close();resolve(null);return;}const q=db.transaction('records').objectStore('records').get(key);q.onsuccess=()=>{db.close();resolve(q.result);};q.onerror=()=>{db.close();reject(q.error);};};});}
self.addEventListener('fetch',event=>{const url=new URL(event.request.url);if(url.origin!==self.location.origin||event.request.method!=='GET')return;
  const session=sessions.get(event.clientId);
  if(url.pathname.startsWith('/api/v1/explorer/tiles/')||url.pathname.startsWith('/api/v1/explorer/media/')){
    if(!session)return;
    event.respondWith((async()=>{const device=await getRecord('device:'+session.device);if(session.expiry<=Date.now()||device?.revoked){sessions.delete(event.clientId);return new Response('Offline access expired',{status:403});}
      let id,record;
      for(const pack of (session.packIds??[session.packId])){
        if(typeof pack!=='string'||!/^[a-zA-Z0-9_-]+$/.test(pack))continue;
        id=session.account+':'+session.device+':asset:'+pack+':'+url.pathname;
        // Old packs and unchanged photos have only the original. Never
        // answer an original request with an adjusted presentation asset.
        if(url.pathname.startsWith('/api/v1/explorer/media/')&&/^\?tone=photo-v1(?:&background=[a-f0-9]{64})?$/.test(url.search)){
          record=await getRecord(id+url.search);
          if(record){id+=url.search;break;}
        }
        record=await getRecord(id);
        if(record)break;
      }
      if(!record)return new Response('Outside saved coverage',{status:404});
      const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:record.iv,additionalData:new TextEncoder().encode(id)},session.key,record.data);
      const data=new Uint8Array(bytes),view=new DataView(bytes),metaLength=view.getUint32(0),meta=JSON.parse(new TextDecoder().decode(data.slice(4,4+metaLength)));
      return new Response(meta.status===204?null:data.slice(4+metaLength),{status:meta.status,headers:{'content-type':meta.type,'cache-control':'no-store'}});
    })().catch(()=>new Response('Saved data unavailable',{status:503})));return;
  }
  if(url.pathname.startsWith('/api/')||url.pathname.startsWith('/platform-api/'))return;
  if(event.request.mode==='navigate'){shell.pause(15000);event.respondWith(fetch(event.request).catch(()=>shell.match('/').then(response=>response??new Response('Offline application is not prepared',{status:503}))));}
  else if(shell.has(url.pathname))event.respondWith(shell.fetch(event.request,work=>event.waitUntil(work)));
});
