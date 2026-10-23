import {navigationRuntimePlugin} from './navigation-runtime-plugin.js';
import {readFile,writeFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  worker:{format:'es'},
  plugins: [react(),navigationRuntimePlugin(),{name:'rockdb-offline-shell',async closeBundle(){
    const root='dist';const paths:string[]=[];const walk=async(dir:string)=>{for(const entry of await readdir(join(root,dir),{withFileTypes:true})){const relative=dir+'/'+entry.name;if(entry.isDirectory())await walk(relative);else if(/\.(js|css|pbf|svg|wasm|txt|woff2?)$/u.test(entry.name)&&entry.name!=='service-worker.js')paths.push(relative);}};
    await walk('');const html=await readFile(join(root,'index.html'),'utf8'),version=createHash('sha256').update(html).digest('hex').slice(0,16);
    const source=await readFile('public/service-worker.js','utf8');await writeFile(join(root,'service-worker.js'),source.replace('__BUILD__',version).replace('__ASSETS__',JSON.stringify(paths)));
  }}],
  server: {
    host: "127.0.0.1",
    allowedHosts: ["catalog.localhost"],
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3200",
        changeOrigin: false,
        rewrite: (path) => path.replace(/^\/api/u, ""),
      },
    },
  },
});
