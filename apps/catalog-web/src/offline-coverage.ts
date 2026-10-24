import {geometryBounds} from '@topomare/rockexplorer/map/primitives';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';

export function displayedMinimumZoom(source:{id:string;role:string;minzoom:number;outdoorContract?:string}):number{
  return Math.max(source.minzoom,source.role==='OUTDOOR_DETAIL'||source.outdoorContract?10:
    source.role==='TRAIL_OVERLAY'||source.role==='AUTHORITY_ROUTES'?9:0);
}

export function downloadBounds(items:ExplorerItemV1[],selected:ExplorerItemV1|null,viewport:number[]):[number,number,number,number]{
  const ancestors=new Set<string>();
  let parent=selected?.parentId;
  while(parent&&!ancestors.has(parent)){ancestors.add(parent);parent=items.find(i=>i.id===parent)?.parentId;}
  let bounds=selected?geometryBounds(selected.extent??selected.geometry):null;
  for(const item of items){
    if(ancestors.has(item.id)||!selected&&!['PARKING','APPROACH'].includes(item.kind))continue;
    const next=geometryBounds(item.extent??item.geometry);if(!next)continue;
    bounds=bounds?[Math.min(bounds[0],next[0]),Math.min(bounds[1],next[1]),Math.max(bounds[2],next[2]),Math.max(bounds[3],next[3])]:next;
  }
  if(!selected){const view=viewport as [number,number,number,number];bounds=bounds?[Math.min(bounds[0],view[0]),Math.min(bounds[1],view[1]),Math.max(bounds[2],view[2]),Math.max(bounds[3],view[3])]:[...view];}
  bounds??=[...viewport] as [number,number,number,number];
  if(bounds.length!==4||bounds.some(v=>!Number.isFinite(v)))throw Error('Wait for the map to finish loading');
  if(bounds[0]===bounds[2]){bounds[0]-=.005;bounds[2]+=.005;}
  if(bounds[1]===bounds[3]){bounds[1]-=.005;bounds[3]+=.005;}
  return bounds;
}
