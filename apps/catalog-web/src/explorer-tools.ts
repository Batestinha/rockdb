import {navigationStore} from './offline-navigation.js';
import {RouteTransportError,createNavigationProvider} from '@topomare/rockexplorer/map/navigation-provider';
import type {NavigationDataset} from '@topomare/rockdb-contracts';
import {GlobalGeographicResultSchema,ExplorerToolCapabilitiesSchema,IcnfIdentifyResponseSchema,LandContextResponseSchema,CadastralContextSchema} from '@topomare/rockdb-contracts';
import type {GeographicSearchSource} from '@topomare/rockexplorer';
import type {InspectionProvider} from '@topomare/rockexplorer/map/inspection-types';
import type {NavigationProvider} from '@topomare/rockexplorer/map/navigation-controller';
import {catalogRequest,CatalogRequestError} from './catalog-request.js';
const post=(path:string,body:unknown,signal:AbortSignal)=>catalogRequest(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal});
export const loadToolCapabilities=async(signal:AbortSignal)=>ExplorerToolCapabilitiesSchema.parse(await catalogRequest('/v2/explorer/tools',{signal}));
export const inspectionProvider:InspectionProvider={
  icnf:async(input,signal)=>IcnfIdentifyResponseSchema.parse(await post('/v1/explorer/inspect/icnf',input,signal)),
  land:async({coordinate,section},signal)=>LandContextResponseSchema.parse(await post('/v1/explorer/inspect/'+section,{coordinate},signal)),
  cadastral:async(input,signal)=>CadastralContextSchema.parse(await post('/v1/explorer/inspect/cadastral',input,signal)),
};
export const loadExplorerGeology=(coordinate:[number,number],signal:AbortSignal)=>post('/v1/explorer/inspect/geology',{coordinate},signal);
/** RockDB contributes its catalog API and its encrypted pack; the routing policy is shared. */
export function createExplorerNavigationProvider(online:()=>boolean,datasets:NavigationDataset[]=[]):NavigationProvider {
  return createNavigationProvider({online,
    async requestRoute(request,signal){
      let result:unknown;
      try{result=await post('/v1/explorer/route',request,signal);}
      catch(error){throw error instanceof CatalogRequestError?new RouteTransportError(error.status,error.message):error;}
      return new TextEncoder().encode(JSON.stringify(result));
    },
    offline:navigationStore(datasets)});
}
/** RockDB contributes its catalog search call; debounce, paging, coordinates and downloaded regions are shared. */
export const geographicSearchSource:GeographicSearchSource={
  search:async(query,signal)=>{
    const q=new URLSearchParams({q:query.q,limit:String(query.limit)});if(query.geographicCursor)q.set('geographicCursor',query.geographicCursor);
    if(query.longitude!==undefined&&query.latitude!==undefined){q.set('longitude',String(query.longitude));q.set('latitude',String(query.latitude));}
    return GlobalGeographicResultSchema.parse(await catalogRequest('/v2/explorer/search?'+q,{signal}));
  },
};
