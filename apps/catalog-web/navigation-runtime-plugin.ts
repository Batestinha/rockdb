import type {Plugin} from 'vite';
import {readFileSync,createReadStream} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';

export function navigationRuntimePlugin():Plugin {
  const directory=new URL('../../node_modules/routewasm/dist/wasm/',import.meta.url);
  const digest=createHash('sha256').update(readFileSync(new URL('valhalla_wasm.wasm',directory))).digest('hex');
  return {name:'navigation-runtime',configureServer(server){
    server.middlewares.use('/navigation-runtime/'+digest+'/',(request,response,next)=>{
      const name=(request.url??'').split('?')[0]!.replace(/^\//u,'');
      if(!['valhalla_wasm.js','valhalla_wasm.wasm'].includes(name))return next();
      response.setHeader('content-type',name.endsWith('.wasm')?'application/wasm':'application/javascript');
      response.setHeader('Cross-Origin-Resource-Policy','same-origin');createReadStream(resolve(fileURLToPath(directory),name)).pipe(response);
    });
  },generateBundle(){
    for(const name of ['valhalla_wasm.js','valhalla_wasm.wasm'])this.emitFile({type:'asset',fileName:'navigation-runtime/'+digest+'/'+name,source:readFileSync(new URL(name,directory))});
    const notices=[['RouteWasm 0.3.3','../../node_modules/routewasm/LICENSE'],
      ['RouteWasm bundled dependencies','../../node_modules/routewasm/NOTICE'],
      ['Ferrostar 0.57.0','./licenses/ferrostar-BSD-3-Clause.txt']]
      .map(([name,path])=>name+'\n'+readFileSync(new URL(path!,import.meta.url),'utf8')).join('\n\n');
    this.emitFile({type:'asset',fileName:'navigation-runtime/NOTICE.txt',source:notices});
  }};
}
