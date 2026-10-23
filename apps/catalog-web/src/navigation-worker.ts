/// <reference lib="webworker" />
import workerUrl from 'routewasm/worker?url';
const networkFetch=globalThis.fetch.bind(globalThis);
globalThis.fetch=async(input:RequestInfo|URL,init?:RequestInit)=>{
 const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,self.location.href),match=/^\/offline-navigation\/[-a-f0-9]{36}\/(.+)$/u.exec(url.pathname);
 if(match)return new Promise<Response>(resolve=>{
  const channel=new MessageChannel(),timer=setTimeout(()=>{channel.port1.close();resolve(new Response(null,{status:504}));},10000);
  channel.port1.onmessage=event=>{clearTimeout(timer);channel.port1.close();resolve(event.data.bytes?new Response(event.data.bytes,{headers:{'content-type':match[1]!.endsWith('.json')?'application/json':'application/octet-stream'}}):new Response(null,{status:404}));};
  self.postMessage({type:'ROCKDB_NAVIGATION_ASSET',path:match[1]}, {transfer:[channel.port2]});
 });
 if(url.origin===self.location.origin&&url.pathname.startsWith('/navigation-runtime/'))return networkFetch(input,init);
 throw Error('Offline navigation cannot fetch external graph data');
};
await import(/* @vite-ignore */ workerUrl);
self.postMessage({type:'ROCKDEV_ROUTING_READY'});
