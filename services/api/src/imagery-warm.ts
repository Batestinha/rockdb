import type {GeographyClient} from '@topomare/geography-client';

export type PlaceExtent={kind:string;west:number;south:number;east:number;north:number};
export type WarmArea={west:number;south:number;east:number;north:number;minimumZoom:number;maximumZoom:number};

/** Zooms people use to look at each kind of place. Containers stay coarser; ground-level places get full detail. */
export const WARM_ZOOMS:Readonly<Record<string,readonly [number,number]>>={
  REGION:[10,16],AREA:[12,18],SECTOR:[12,19],CRAG:[12,19],WALL:[14,19],BOULDER:[14,19],PARKING:[14,19],APPROACH:[14,19],
};
/** Margin around a place, so framing it with surrounding context is also warm. */
export const WARM_MARGIN_METRES=250;
const AREAS_PER_REQUEST=2000;

export function warmAreas(places:readonly PlaceExtent[]):WarmArea[]{
  const areas=new Map<string,WarmArea>();
  for(const place of places){
    const zooms=WARM_ZOOMS[place.kind.toUpperCase()];
    if(!zooms||![place.west,place.south,place.east,place.north].every(Number.isFinite))continue;
    const latitude=Math.max(-85,Math.min(85,(place.south+place.north)/2));
    const dLat=WARM_MARGIN_METRES/111_320,dLon=WARM_MARGIN_METRES/(111_320*Math.max(0.01,Math.cos(latitude*Math.PI/180)));
    const round=(n:number)=>Math.round(n*1e6)/1e6;
    const area={west:round(Math.max(-180,place.west-dLon)),south:round(Math.max(-85,place.south-dLat)),
      east:round(Math.min(180,place.east+dLon)),north:round(Math.min(85,place.north+dLat)),minimumZoom:zooms[0],maximumZoom:zooms[1]};
    areas.set(JSON.stringify(area),area);
  }
  return [...areas.values()];
}

/** Ask the shared geography service to keep imagery for every mapped place warm. Repeats daily. */
export function startImageryWarm(input:{extents:()=>Promise<PlaceExtent[]>;geography:Pick<GeographyClient,'rpc'>;onError:(e:unknown)=>void;
  onRequested?:(summary:{areas:number;accepted:number})=>void;initialDelayMs?:number;intervalMs?:number;
  /** Decides whether this pass may warm. Without it, every pass does. */claim?:()=>Promise<boolean>}){
  let pending:Promise<void>|undefined;
  const run=()=>{if(pending)return;pending=(async()=>{
    if(input.claim&&!await input.claim())return;
    const areas=warmAreas(await input.extents());let accepted=0;
    for(let i=0;i<areas.length;i+=AREAS_PER_REQUEST){
      const result=await input.geography.rpc<{accepted:number}>('national.warm',[{areas:areas.slice(i,i+AREAS_PER_REQUEST)}]);accepted+=result.accepted;
    }
    input.onRequested?.({areas:areas.length,accepted});
  })().catch(input.onError).finally(()=>{pending=undefined;});};
  const first=setTimeout(run,input.initialDelayMs??120_000);first.unref();
  const timer=setInterval(run,input.intervalMs??86_400_000);timer.unref();
  return async()=>{clearTimeout(first);clearInterval(timer);await pending;};
}

/** Warming is daily, not per restart: a pass only proceeds if the last one was about a day ago and it isn't paused.
 * The claim is recorded before the run, so several starts can't all warm, and a failed run waits for the next day. */
export async function claimImageryWarm(pool:{query:(text:string)=>Promise<{rowCount:number|null}>}){
  const claimed=await pool.query(`UPDATE catalog.imagery_warm_state SET last_run_at=clock_timestamp()
    WHERE singleton AND NOT paused AND last_run_at<=clock_timestamp()-interval '23 hours 30 minutes'`);
  return claimed.rowCount===1;
}
export const IMAGERY_WARM_CHECK_MS=3_600_000;
