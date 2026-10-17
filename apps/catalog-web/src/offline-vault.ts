import {platformRequest,type BrowserSession} from '@topomare/rockdb-web-ui';
const DB='topomare-rockdb-offline-v1',STORE='records';
export type Cipher={iv:Uint8Array;data:ArrayBuffer};
export type Device={id:string;userId:string;displayName:string;salt:Uint8Array;wrapped:Cipher;failures:number;blockedUntil:number;revoked:boolean;lastSeen:number};
export type Permit={token:string;keyId:string;publicKey:JsonWebKey};
export type Vault={device:Device;key:CryptoKey;expiry:number;permit:Permit};
export type SavedPack={id:string;name:string;userId:string;deviceId:string;complete:boolean;savedAt:string;bytes:number;total:number;done:number;fingerprint:string};
let active:Vault|null=null;
const encoder=new TextEncoder();
export function database():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{const request=indexedDB.open(DB,1);request.onupgradeneeded=()=>request.result.createObjectStore(STORE);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});}
export async function record<T>(key:string):Promise<T|undefined>{const db=await database();try{return await new Promise((resolve,reject)=>{const request=db.transaction(STORE).objectStore(STORE).get(key);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});}finally{db.close();}}
export async function saveRecord(key:string,value:unknown){const db=await database();try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite');tx.objectStore(STORE).put(value,key);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});}finally{db.close();}}
export async function records<T>(prefix:string):Promise<T[]>{const db=await database();try{return await new Promise((resolve,reject)=>{const request=db.transaction(STORE).objectStore(STORE).getAll(IDBKeyRange.bound(prefix,prefix+'\uffff'));request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});}finally{db.close();}}
export async function deletePrefix(prefix:string){const db=await database();try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite'),s=tx.objectStore(STORE),r=s.openKeyCursor(IDBKeyRange.bound(prefix,prefix+'\uffff'));r.onsuccess=()=>{const cursor=r.result;if(cursor){s.delete(cursor.key);cursor.continue();}};tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});}finally{db.close();}}
export const digest=async(bytes:ArrayBuffer|Uint8Array)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes instanceof Uint8Array?bytes:bytes)))).map(x=>x.toString(16).padStart(2,'0')).join('');
async function pinKey(pin:string,salt:Uint8Array){const material=await crypto.subtle.importKey('raw',encoder.encode(pin),'PBKDF2',false,['deriveKey']);return crypto.subtle.deriveKey({name:'PBKDF2',salt:new Uint8Array(salt),iterations:600000,hash:'SHA-256'},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);}
async function encrypt(key:CryptoKey,identity:string,bytes:Uint8Array):Promise<Cipher>{const iv=crypto.getRandomValues(new Uint8Array(12));return {iv,data:await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(identity)},key,new Uint8Array(bytes))};}
async function decrypt(key:CryptoKey,identity:string,cipher:Cipher){return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(cipher.iv),additionalData:encoder.encode(identity)},key,cipher.data));}
const b64=(value:string)=>Uint8Array.from(atob(value.replace(/-/gu,'+').replace(/_/gu,'/').padEnd(Math.ceil(value.length/4)*4,'=')),c=>c.charCodeAt(0));
export async function verifyPermit(permit:Permit,userId:string,deviceId:string){
  const [h,p,s,...rest]=permit.token.split('.');if(!h||!p||!s||rest.length)throw Error('Invalid offline permit');
  const header=JSON.parse(new TextDecoder().decode(b64(h))),claims=JSON.parse(new TextDecoder().decode(b64(p)));
  if(header.alg!=='EdDSA'||header.typ!=='rockdb-offline-permit+jwt'||header.kid!==permit.keyId)throw Error('Invalid offline signature');
  const key=await crypto.subtle.importKey('jwk',permit.publicKey,{name:'Ed25519'},false,['verify']);
  if(!await crypto.subtle.verify('Ed25519',key,b64(s),encoder.encode(`${h}.${p}`)))throw Error('Offline permit signature failed');
  const now=Math.floor(Date.now()/1000);
  if(claims.contract!=='topomare.platform.rockdb-offline-permit.v1'||claims.iss!=='topomare-platform'||claims.aud!=='rockdb-offline-explorer'||claims.applicationKey!=='catalog'||
    claims.sub!==userId||claims.deviceId!==deviceId||!Array.isArray(claims.permissions)||claims.permissions.length!==1||claims.permissions[0]!=='catalog.view'||
    !Number.isSafeInteger(claims.iat)||!Number.isSafeInteger(claims.exp)||claims.exp-claims.iat!==30*86400||claims.exp<=now||claims.iat>now+60)throw Error('Offline access expired or belongs to another account or device');
  return claims.exp*1000;
}
async function enrollment(deviceId:string){const response=await platformRequest('/v1/rockdb/offline/devices/enroll',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({schemaVersion:1,contract:'topomare.platform.rockdb-offline-permit.v1',deviceId})});
  if(!response.ok)throw Error(`Offline enrollment failed (${response.status})`);return await response.json() as Permit;}
export function lockVault(){active=null;navigator.serviceWorker?.controller?.postMessage({type:'ROCKDB_LOCK'});}
export function currentVault(){if(active&&(active.expiry<=Date.now()||active.device.revoked)){lockVault();}return active;}
export async function createVault(session:BrowserSession,pin:string){
  if(!/^\d{6,12}$/u.test(pin))throw Error('Use a device PIN with 6 to 12 digits');
  const existing=await records<Device>('device:');if(existing.some(d=>d.userId===session.user.id&&!d.revoked))throw Error('Unlock the existing device before saving another area');
  const id=crypto.randomUUID(),salt=crypto.getRandomValues(new Uint8Array(16)),raw=crypto.getRandomValues(new Uint8Array(32)),key=await crypto.subtle.importKey('raw',raw,{name:'AES-GCM'},false,['encrypt','decrypt']),permit=await enrollment(id),expiry=await verifyPermit(permit,session.user.id,id);
  const device:Device={id,userId:session.user.id,displayName:session.user.displayName,salt,wrapped:await encrypt(await pinKey(pin,salt),id,raw),failures:0,blockedUntil:0,revoked:false,lastSeen:Date.now()};
  await saveRecord('device:'+id,device);active={device,key,expiry,permit};await vaultPut(active,'permit',encoder.encode(JSON.stringify(permit)));raw.fill(0);return active;
}
export async function unlockVault(device:Device,pin:string){
  lockVault();if(device.revoked)throw Error('This device has been revoked');if(device.blockedUntil>Date.now())throw Error('Too many attempts. Try again in five minutes.');
  if(device.lastSeen>Date.now()+60000)throw Error('Reconnect to check the device clock');
  let key:CryptoKey;
  try{const raw=await decrypt(await pinKey(pin,device.salt),device.id,device.wrapped);key=await crypto.subtle.importKey('raw',new Uint8Array(raw),{name:'AES-GCM'},false,['encrypt','decrypt']);raw.fill(0);}
  catch{device.failures++;if(device.failures>=5){device.blockedUntil=Date.now()+300000;device.failures=0;}await saveRecord('device:'+device.id,device);throw Error('Incorrect device PIN');}
  const saved=await record<Cipher>(device.userId+':'+device.id+':permit');if(!saved)throw Error('No offline permit is saved');
  const permit=JSON.parse(new TextDecoder().decode(await decrypt(key,device.userId+':'+device.id+':permit',saved))) as Permit,expiry=await verifyPermit(permit,device.userId,device.id);
  device.failures=0;device.blockedUntil=0;device.lastSeen=Date.now();await saveRecord('device:'+device.id,device);active={device,key,expiry,permit};return active;
}
export async function checkDevice(vault:Vault){const response=await platformRequest(`/v1/rockdb/offline/devices/${vault.device.id}/status`);
  if(response.status===401||response.status===403||response.status===404){vault.device.revoked=true;await saveRecord('device:'+vault.device.id,vault.device);lockVault();throw Error('Offline access is no longer available for this account');}
  if(!response.ok)throw Error('Could not verify offline access');const status=await response.json() as {revoked:boolean};if(status.revoked){vault.device.revoked=true;await saveRecord('device:'+vault.device.id,vault.device);lockVault();throw Error('This offline device has been revoked');}
  if(vault.expiry-Date.now()<7*86400000){const permit=await enrollment(vault.device.id);vault.expiry=await verifyPermit(permit,vault.device.userId,vault.device.id);vault.permit=permit;await vaultPut(vault,'permit',encoder.encode(JSON.stringify(permit)));}
}
export async function vaultPut(vault:Vault,key:string,bytes:Uint8Array){const id=vault.device.userId+':'+vault.device.id+':'+key;await saveRecord(id,await encrypt(vault.key,id,bytes));}
export async function vaultGet(vault:Vault,key:string){if(vault.expiry<=Date.now()||vault.device.revoked)throw Error('Offline access expired');const id=vault.device.userId+':'+vault.device.id+':'+key,value=await record<Cipher>(id);return value?decrypt(vault.key,id,value):null;}
export async function activateOffline(vault:Vault,packId:string){const registration=await navigator.serviceWorker.ready;const worker=navigator.serviceWorker.controller??registration.active;if(!worker)throw Error('Reload RockDB once to activate offline support');
  await new Promise<void>((resolve,reject)=>{const channel=new MessageChannel(),timer=setTimeout(()=>reject(Error('Offline map did not start')),5000);channel.port1.onmessage=()=>{clearTimeout(timer);resolve();};worker.postMessage({type:'ROCKDB_UNLOCK',account:vault.device.userId,device:vault.device.id,key:vault.key,expiry:vault.expiry,packId},[channel.port2]);});}
window.addEventListener('topomare:signed-out',lockVault);
