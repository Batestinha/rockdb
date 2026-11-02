/// <reference lib="dom" />
import {createServer,type Server} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname,join,normalize} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {Browser} from 'playwright-core';
import type {GuidebookMapRender,GuidebookMapStyle} from '@topomare/rockdb-contracts';

export type GuideMapPlan=Pick<GuidebookMapRender,'bounds'|'footprints'|'lines'|'markers'|'parkings'>&{key:string};
export type GuideMapImage={bytes:Buffer;type:string;fellBackToVector:boolean};
type Tile={bytes:Buffer;type:string}|null;
export type GuideMapPorts={manifest:unknown;colors?:GuidebookMapRender['colors'];tile:(path:string,signal:AbortSignal)=>Promise<Tile>};

const STATIC_ROOT=process.env.ROCKDB_GUIDEBOOK_MAP_ROOT??fileURLToPath(new URL('../guidebook-map/',import.meta.url));
const TYPES:Record<string,string>={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css','.pbf':'application/x-protobuf','.json':'application/json','.wasm':'application/wasm'};
const TILE_PATH=/^\/api\/v1\/explorer\/tiles\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/\d+\/\d+\/\d+)$/u;
/** A page is 124 mm (A5) or 186 mm (A4) wide; 2.36 device pixels per CSS pixel gives 300 dpi at both. */
export function guideMapSize(format:'A4'|'A5'){const width=format==='A5'?620:930;return {width,height:Math.round(width*.72),pixelRatio:2.36,padding:44};}

/** Loopback-only, for this job's renderer: the map page and the tiles of the provider this API already uses. */
async function mapServer(ports:GuideMapPorts){
  const controller=new AbortController();
  const server:Server=createServer((request,response)=>void (async()=>{
    const path=decodeURIComponent(new URL(request.url??'/','http://localhost').pathname);
    const tile=TILE_PATH.exec(path);
    if(tile){const value=await ports.tile(tile[1]!,controller.signal);if(!value){response.writeHead(204);response.end();return;}
      response.writeHead(200,{'content-type':value.type});response.end(value.bytes);return;}
    const relative=normalize(path).replace(/^\/+/u,'');
    if(relative.startsWith('..'))throw Error('outside');
    const bytes=await readFile(join(STATIC_ROOT,relative));
    response.writeHead(200,{'content-type':TYPES[extname(relative)]??'application/octet-stream'});response.end(bytes);
  })().catch(()=>{if(!response.headersSent)response.writeHead(404);response.end();}));
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();if(!address||typeof address==='string')throw Error('guidebook_map_server');
  return {origin:`http://127.0.0.1:${address.port}`,close:async()=>{controller.abort();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}
/** Each map is independent: one that cannot be drawn is left out, and the template falls back for it. */
export async function renderGuidebookMaps(browser:Browser,plans:readonly GuideMapPlan[],format:'A4'|'A5',mapStyle:GuidebookMapStyle,ports:GuideMapPorts,onMap:()=>Promise<void>=async()=>undefined,timeoutMs=90000){
  const out=new Map<string,GuideMapImage>();if(!plans.length)return out;
  const server=await mapServer(ports),size=guideMapSize(format);
  const context=await browser.newContext({viewport:{width:size.width+8,height:size.height+8},serviceWorkers:'block'});
  try{
    await context.route('**/*',route=>route.request().url().startsWith(server.origin+'/')||route.request().url().startsWith('blob:')?route.continue():route.abort());
    const page=await context.newPage();page.setDefaultTimeout(timeoutMs+15000);
    await page.goto(server.origin+'/guidebook-map.html',{waitUntil:'load'});
    const draw=async(plan:GuideMapPlan,style:GuidebookMapStyle)=>page.evaluate(spec=>window.renderGuidebookMap(spec),{...plan,...size,mapStyle:style,manifest:ports.manifest,timeoutMs,...(ports.colors?{colors:ports.colors}:{})} as GuidebookMapRender);
    for(const plan of plans){
      await onMap();
      try{
        let result=await draw(plan,mapStyle).catch(error=>{if(mapStyle==='IMAGERY')return {image:'',imageryFailed:true};throw error;}),fellBackToVector=false;
        if(result.imageryFailed){fellBackToVector=true;result=await draw(plan,'VECTOR');}
        const [head,data]=result.image.split(',');
        if(data)out.set(plan.key,{bytes:Buffer.from(data,'base64'),type:head!.includes('jpeg')?'image/jpeg':'image/png',fellBackToVector});
      }catch{/* The template draws its coordinate map for this one. */}
    }
  }finally{await context.close().catch(()=>{});await server.close();}
  return out;
}
declare global{interface Window{renderGuidebookMap:(spec:GuidebookMapRender)=>Promise<{image:string;imageryFailed:boolean}>}}
