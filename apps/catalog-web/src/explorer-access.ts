import {ExplorerParkingsSchema,ExplorerTrailsSchema,type ExplorerParking,type ExplorerTrail} from '@topomare/rockdb-contracts';
import {catalogRequest} from './catalog-request.js';
import {mapQueryBounds} from '@topomare/rockexplorer/map/primitives';

/** Bound both network work and rendered geometry. Stored trail coordinates remain exact. */
export async function loadExplorerAccess(kind:'trails',bbox:string,signal?:AbortSignal):Promise<{records:ExplorerTrail[];limited:boolean}>;
export async function loadExplorerAccess(kind:'parkings',bbox:string,signal?:AbortSignal):Promise<{records:ExplorerParking[];limited:boolean}>;
export async function loadExplorerAccess(kind:'trails'|'parkings',bbox:string,signal?:AbortSignal){
  const records:Array<ExplorerTrail|ExplorerParking>=[],seen=new Set<string>();
  const bounds=bbox.split(',').map(Number);
  if(bounds.length!==4)throw Error('Invalid map bounds');
  const boxes=mapQueryBounds(bounds as [number,number,number,number],85);
  let vertices=0;
  for(const box of boxes){
   let cursor:string|null=null;
   do {
    signal?.throwIfAborted();
    const query=new URLSearchParams({bbox:box.join(','),limit:'100',...(cursor?{cursor}:{})});
    const raw:unknown=await catalogRequest('/v1/explorer/'+kind+'?'+query,signal?{signal}:{});
    const result=kind==='trails'?ExplorerTrailsSchema.parse(raw):ExplorerParkingsSchema.parse(raw);
    for(const record of result.records){
      if(seen.has(record.id))continue;
      const count='parts' in record?record.parts.reduce((n,p)=>n+p.coordinates.length,0):1;
      if(vertices+count>100000||records.length>=500)return {records,limited:true};
      vertices+=count;records.push(record);seen.add(record.id);
    }
    cursor=result.nextCursor;
   }while(cursor);
  }
  return {records,limited:false};
}
