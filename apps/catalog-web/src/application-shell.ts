import {afterExplorerReady,prepareShellInBackground,ensureOfflineShell} from '@topomare/rockexplorer/map/offline-preparation';
const UPDATE_CHECK_INTERVAL_MS=60_000;
let registration:Promise<ServiceWorkerRegistration>|undefined;
function register(){return registration??=navigator.serviceWorker.register('/service-worker.js',{scope:'/',type:'module'}).then(value=>{
  prepareShellInBackground(value);return value;
}).catch(error=>{registration=undefined;throw error;});}

const listeners=new Set<()=>void>();
let updateAvailable=false;
const announce=()=>{updateAvailable=true;for(const listener of listeners)listener();};
export function subscribeToApplicationUpdates(listener:()=>void){listeners.add(listener);if(updateAvailable)listener();return()=>{listeners.delete(listener);};}

/** A new worker takes over by itself. Replacing one that was already in control means a newer build is ready.
 * A first install is not an update, and the page never reloads on its own: something unsaved may be open. */
export function watchWorkerChanges(worker:Pick<ServiceWorkerContainer,'controller'|'addEventListener'>,onUpdate:()=>void){
  let hadController=worker.controller!==null;
  worker.addEventListener('controllerchange',()=>{if(hadController)onUpdate();hadController=worker.controller!==null;});
}

export function initializeApplicationShell(){
  if(!import.meta.env.PROD||!('serviceWorker' in navigator))return;
  afterExplorerReady(()=>void register().catch(()=>undefined));
  watchWorkerChanges(navigator.serviceWorker,announce);
  let last=-Infinity;
  const check=()=>{
    if(!navigator.onLine||document.visibilityState!=='visible'||Date.now()-last<UPDATE_CHECK_INTERVAL_MS)return;
    last=Date.now();void register().then(value=>value.update()).catch(()=>undefined);
  };
  window.setInterval(check,UPDATE_CHECK_INTERVAL_MS);window.addEventListener('online',check);document.addEventListener('visibilitychange',check);
}
export async function prepareOfflineApplication(){if(import.meta.env.PROD&&'serviceWorker' in navigator)await ensureOfflineShell(await register());}
