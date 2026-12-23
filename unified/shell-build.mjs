import {cpSync,readFileSync,readdirSync,writeFileSync} from "node:fs"
import {createHash} from "node:crypto"
import {transformWithEsbuild} from "vite"

export function offlineShell(){
  return {name:"rockdb-public-shell",apply:"build",async closeBundle(){
    cpSync('../apps/catalog-web/public/map-assets','dist/map-assets',{recursive:true})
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
    const assets=["/","/"+file,...readdirSync("dist/assets").map(name=>"/assets/"+name)].map(url=>({
      url,core: !/^\/assets\/[A-Z]{2}-/.test(url)
    }))
    // Install Latin labels with the application. Cache other scripts and country
    // boundaries on demand, without fetching hundreds of files at sign-in.
    for(const family of ['Noto Sans Regular','Noto Sans Italic']){
      const dir='/map-assets/fonts/'+family+'/'
      for(const name of readdirSync('dist'+dir).filter(n=>n.endsWith('.pbf'))){
        const revision=createHash('sha256').update(readFileSync('dist'+dir+name)).digest('hex').slice(0,16)
        assets.push({url:encodeURI(dir+name),revision,core:/^(0|256|512|8192)-/.test(name)})
      }
    }
    writeFileSync("dist/service-worker.js",source.replace("__ASSETS__",JSON.stringify(assets)).replace("__SHELL_MODULE__",file).replace("__BUILD__",version))
  }}
}
