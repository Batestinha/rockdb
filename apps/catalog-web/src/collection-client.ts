import {ExplorerItemV1Schema,type CollectionEditionManifest,type ExplorerItemV1} from '@topomare/rockdb-contracts';
import {digest,vaultGet,vaultPut,type Vault} from './offline-vault.js';
/** Hash-verified frozen chunks resume independently and remain encrypted on the device. */
export async function readCollectionItems(manifest:CollectionEditionManifest,vault?:Vault|null,onProgress?:(n:number)=>void){
 const items:ExplorerItemV1[]=[];let total=0;
 for(const chunk of manifest.chunks){const key=`collection-chunk:${manifest.id}:${chunk.ordinal}`;let bytes=vault?await vaultGet(vault,key):null;
  if(!bytes){const r=await fetch(`/api/v1/collection-editions/${manifest.id}/chunks/${chunk.ordinal}`,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000)});if(!r.ok)throw Error(`Snapshot download interrupted (${r.status}). Retry to resume.`);
   if(Number(r.headers.get('content-length'))>4*1024**2)throw Error('Snapshot chunk exceeds its limit');bytes=new Uint8Array(await r.arrayBuffer());}
  total+=bytes.length;if(bytes.length!==chunk.byteSize||bytes.length>4*1024**2||total>256*1024**2||await digest(bytes)!==chunk.sha256)throw Error('Snapshot integrity check failed');
  const values=ExplorerItemV1Schema.array().parse(JSON.parse(new TextDecoder().decode(bytes)));if(values.length!==chunk.itemCount)throw Error('Snapshot count differs');items.push(...values);
  if(vault)await vaultPut(vault,key,bytes);onProgress?.(Math.round(items.length/Math.max(1,manifest.itemCount)*100));
 }
 if(items.length!==manifest.itemCount||new Set(items.map(i=>i.id)).size!==items.length)throw Error('Snapshot is incomplete');return items;
}
