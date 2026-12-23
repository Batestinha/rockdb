import {readFileSync,readdirSync,writeFileSync} from "node:fs"
import {createHash} from "node:crypto"
import {transformWithEsbuild} from "vite"

export function offlineShell(){
  return {name:"rockdb-public-shell",apply:"build",async closeBundle(){
    const helper="../../rockexplorer/src/map/offline-shell.ts"
    const worker="../apps/catalog-web/public/service-worker.js"
    const source=readFileSync(worker,"utf8")
    const shell=readFileSync(helper,"utf8")
    const hashes=JSON.parse(readFileSync('headless.json'))
    for(const [name,value] of Object.entries({"service-worker.js":source,"offline-shell.ts":shell})){
      if(createHash("sha256").update(value).digest("hex")!==hashes[name])throw Error("Re-audit "+name)
    }
    const {code}=await transformWithEsbuild(shell,helper,{loader:"ts",target:"es2022"})
    const version=createHash("sha256").update(readFileSync("dist/index.html")).update(code).update(source).digest("hex").slice(0,16)
    const file="offline-shell-"+version+".js"
    writeFileSync("dist/"+file,code)
    const assets=["/","/"+file,...readdirSync("dist/assets").map(name=>"/assets/"+name)].map(url=>({url,core:true}))
    writeFileSync("dist/service-worker.js",source.replace("__ASSETS__",JSON.stringify(assets)).replace("__SHELL_MODULE__",file).replace("__BUILD__",version))
  }}
}
