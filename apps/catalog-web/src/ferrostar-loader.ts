import wasmUrl from '@stadiamaps/ferrostar/ferrostar_bg.wasm?url';
import * as bindings from '@stadiamaps/ferrostar/ferrostar_bg.js';
let ready:Promise<typeof import('@stadiamaps/ferrostar')>|undefined;
/** Explicit async initialization keeps the existing Vite/Drawpile isolation contract. */
export function loadFerrostar(){
  return ready??=(async()=>{
    const response=await fetch(wasmUrl);if(!response.ok)throw Error('Navigation runtime is unavailable');
    const bytes=await response.arrayBuffer();
    const {instance}=await WebAssembly.instantiate(bytes,{'./ferrostar_bg.js':bindings});
    bindings.__wbg_set_wasm(instance.exports);
    (instance.exports.__wbindgen_start as ()=>void)();return bindings;
  })().catch(error=>{ready=undefined;throw error;});
}
