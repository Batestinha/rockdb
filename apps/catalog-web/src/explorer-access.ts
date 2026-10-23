import {ExplorerParkingsSchema,ExplorerTrailsSchema,type ExplorerParking,type ExplorerTrail} from '@topomare/rockdb-contracts';
import {catalogRequest} from './catalog-request.js';

/** Bound both network work and rendered geometry. Stored trail coordinates remain exact. */
export async function loadExplorerAccess(kind:'trails',bbox:string,signal?:AbortSignal):Promise<{records:ExplorerTrail[];limited:boolean}>;
export async function loadExplorerAccess(kind:'parkings',bbox:string,signal?:AbortSignal):Promise<{records:ExplorerParking[];limited:boolean}>;
export async function loadExplorerAccess(kind:'trails'|'parkings',bbox:string,signal?:AbortSignal){
  const records:Array<ExplorerTrail|ExplorerParking>=[];
  let cursor:string|null=null,vertices=0;
  do {
    const query=new URLSearchParams({bbox,limit:'100',...(cursor?{cursor}:{})});
    const raw=await catalogRequest('/v1/explorer/'+kind+'?'+query,signal?{signal}:{});
    const result=kind==='trails'?ExplorerTrailsSchema.parse(raw):ExplorerParkingsSchema.parse(raw);
    for(const record of result.records){
      const count='parts' in record?record.parts.reduce((n,p)=>n+p.coordinates.length,0):1;
      if(vertices+count>100000)return {records,limited:true};
      vertices+=count;records.push(record);
    }
    cursor=result.nextCursor;
  }while(cursor&&records.length<500&&!signal?.aborted);
  return {records,limited:Boolean(cursor)};
}
