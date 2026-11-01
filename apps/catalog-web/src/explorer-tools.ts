import {searchOfflineGeography} from '@topomare/rockexplorer/map/offline-geography';
import {parseCoordinateQuery} from '@topomare/rockexplorer/map/coordinate-search';
import {routeOffline} from './offline-navigation.js';
import type {NavigationDataset,GeographicOfflineRegion} from '@topomare/rockdb-contracts';
import {useEffect,useState} from 'react';
import {GlobalGeographicResultSchema,ExplorerToolCapabilitiesSchema,IcnfIdentifyResponseSchema,LandContextResponseSchema,CadastralContextSchema} from '@topomare/rockdb-contracts';
import type {GeographicGroup} from '@topomare/rockexplorer';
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
export function createExplorerNavigationProvider(online:()=>boolean,datasets:NavigationDataset[]=[]):NavigationProvider {
  let pending:AbortController|undefined;
  const stop=()=>{pending?.abort();pending=undefined;};
  return {stop,async route(request,signal){
    stop();
    const controller=new AbortController();pending=controller;
    const combined=AbortSignal.any([signal,controller.signal,AbortSignal.timeout(90000)]);
    try{
      if(online()){
        try{const result=await post('/v1/explorer/route',request,AbortSignal.any([combined,AbortSignal.timeout(20000)]));
          const bytes=new TextEncoder().encode(JSON.stringify(result));if(bytes.length>4*1024**2)throw Error('Route exceeds its response bound');return bytes;
        }catch(error){
          combined.throwIfAborted();
          if(error instanceof CatalogRequestError){
            if(error.status===401)throw Error('Sign in again to calculate a route.');
            if(error.status===403)throw Error('You do not have permission to calculate routes.');
            if(error.status===422)throw Error('No route is available. Check the selected points and travel mode.');
            if(![408,429,502,503,504].includes(error.status))throw Error('Route calculation failed. Please try again.');
          }
          if(!datasets.length)throw error;
        }
      }
      return await routeOffline(request,combined,datasets);
    }finally{if(pending===controller)pending=undefined;}
  }};
}
export function useGeographicSearch(query:string,offline:boolean,refresh:number,region?:GeographicOfflineRegion|GeographicOfflineRegion[]){
  const [group,setGroup]=useState<GeographicGroup>(),[loading,setLoading]=useState(false),[revision,setRevision]=useState(0),[cursor,setCursor]=useState<string>();
  useEffect(()=>setCursor(undefined),[query,refresh]);
  useEffect(()=>{
    if(!query.trim()){setGroup(undefined);setLoading(false);return;}
    // A typed coordinate is answered locally by GeographicResults. Do not
    // spend the paid provider's quota on text it cannot match.
    if(parseCoordinateQuery(query)){setGroup({state:'READY',entries:[],message:null,nextCursor:null,snapshot:null});setLoading(false);return;}
    if(offline){
      try{setGroup(searchOfflineGeography({q:query,limit:25,...(cursor?{geographicCursor:cursor}:{})},Array.isArray(region)?region:region?[region]:[]));}
      catch(error){setGroup({state:'UNAVAILABLE',entries:[],message:error instanceof Error?error.message:'Downloaded search unavailable',nextCursor:null,snapshot:null});}
      setLoading(false);return;
    }
    const c=new AbortController(),timer=setTimeout(()=>{
      setLoading(true);const q=new URLSearchParams({q:query,limit:'25'});if(cursor)q.set('geographicCursor',cursor);
      void catalogRequest('/v2/explorer/search?'+q,{signal:c.signal}).then(raw=>{if(!c.signal.aborted)setGroup(GlobalGeographicResultSchema.parse(raw));})
        .catch(()=>{if(!c.signal.aborted)setGroup({state:'UNAVAILABLE',entries:[],message:'Geographic search is temporarily unavailable.',nextCursor:null,snapshot:null});})
        .finally(()=>{if(!c.signal.aborted)setLoading(false);});
    },180);return()=>{clearTimeout(timer);c.abort();};
  },[query,offline,refresh,revision,cursor,region]);
  return {group,loading,next:group?.nextCursor,more:()=>{if(group?.nextCursor)setCursor(group.nextCursor);},retry:()=>setRevision(v=>v+1)};
}
