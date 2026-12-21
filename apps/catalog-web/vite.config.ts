/// <reference types="vitest/config" />
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath as uiPath } from "node:url";
import { uiNotices } from "../../packages/ui/src/asset-notices.js";
import {coreOfflineAssets} from '@topomare/rockexplorer/map/offline-manifest';
import {navigationRuntimePlugin} from './navigation-runtime-plugin.js';
import {readFile,writeFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  worker:{format:'es'},build:{manifest:true},
  // The shared presenter imports the workspace's TypeScript UI sources.
  test: { server: { deps: { inline: [/@topomare\/(?:rockexplorer|ui|rock(?:db|dev)-web-ui)\//] } } },
  plugins: [tailwindcss(), uiNotices(uiPath(new URL("../../packages/ui/src/", import.meta.url))), react(),navigationRuntimePlugin(),{name:'rockdb-offline-shell',async closeBundle(){
    const root='dist';const paths:string[]=[];const walk=async(dir:string)=>{for(const entry of await readdir(join(root,dir),{withFileTypes:true})){const relative=dir+'/'+entry.name;if(entry.isDirectory())await walk(relative);else if(/\.(js|css|pbf|svg|wasm|txt|ttf|woff2?)$/u.test(entry.name)&&entry.name!=='service-worker.js')paths.push(relative);}};
    await walk('');const html=await readFile(join(root,'index.html'),'utf8'),helper=await readFile('../../node_modules/@topomare/rockexplorer/dist/map/offline-shell.js'),version=createHash('sha256').update(html).update(helper).digest('hex').slice(0,16);
    const core=coreOfflineAssets(JSON.parse(await readFile(join(root,'.vite/manifest.json'),'utf8')));
    const module='offline-shell-'+version+'.js';await writeFile(join(root,module),helper);
    const assets:{url:string;revision?:string;core:boolean}[]=await Promise.all(paths.map(async url=>({url,revision:createHash('sha256').update(await readFile(join(root,url))).digest('hex').slice(0,16),core:core.has(url.replace(/^\//u,''))||/display-terrain-worker-/.test(url)})));
    assets.push({url:'/'+module,core:true},{url:'/',core:true});
    const source=await readFile('public/service-worker.js','utf8');await writeFile(join(root,'service-worker.js'),source.replace('__BUILD__',version).replace('__ASSETS__',JSON.stringify(assets)).replace('__SHELL_MODULE__',module));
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
