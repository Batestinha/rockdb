import {afterExplorerReady,prepareShellInBackground,ensureOfflineShell} from '@topomare/rockexplorer/map/offline-preparation';
let registration:Promise<ServiceWorkerRegistration>|undefined;
function register(){return registration??=navigator.serviceWorker.register('/service-worker.js',{scope:'/',type:'module'}).then(value=>{
  prepareShellInBackground(value);return value;
}).catch(error=>{registration=undefined;throw error;});}
export function initializeApplicationShell(){if(import.meta.env.PROD&&'serviceWorker' in navigator)afterExplorerReady(()=>void register().catch(()=>undefined));}
export async function prepareOfflineApplication(){if(import.meta.env.PROD&&'serviceWorker' in navigator)await ensureOfflineShell(await register());}
