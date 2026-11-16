import {Button} from 'antd';
import {ChevronRight} from 'lucide-react';
import {PlaceBreadcrumb,PlaceChildList,PlaceSections} from '@topomare/rockexplorer';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {t} from './i18n.js';

export const climbPlaceTrail=(path:NonNullable<ExplorerItemV1['path']>)=>path.filter(p=>
 ['REGION','AREA','SECTOR','BOULDER','CLIFF','CLIMBING_FACILITY'].includes(p.kind));

/** A climb belongs on a rock's topo. Its place trail stops at that rock; the
 * line itself is not another geographic level, even when it has pitches. */
export function ClimbLocation({item,onSelect}:{item:ExplorerItemV1;onSelect:(id:string)=>void}){
 const places=climbPlaceTrail(item.path??[]);
 if(!places.length)return null;
 return <nav className="rockexplorer-breadcrumb" aria-label={t('Climbing place')}><ol>
  {places.map((place,index)=><li key={place.id}><Button type="link" size="small" onClick={()=>onSelect(place.id)}>{place.name}</Button>
   {index<places.length-1?<ChevronRight size={14} aria-hidden="true"/>:null}</li>)}
 </ol></nav>;
}

export function ExplorerDetailNavigation({item,related,active,onChange,onSelect,onHighlight}:{item:ExplorerItemV1;
 related:readonly ExplorerItemV1[];active:string;onChange:(tab:string)=>void;onSelect:(id:string)=>void;
 onHighlight:(item:ExplorerItemV1|undefined)=>void}){
 if(['PROBLEM','ROUTE','PITCH'].includes(item.kind))return <ClimbLocation item={item} onSelect={onSelect}/>;
 return <>
  <PlaceBreadcrumb ancestors={(item.path??[]).filter(p=>p.id!==item.id).map(p=>({placeId:p.id,name:p.name}))} current={item.name} onSelect={onSelect}/>
  {!['BOULDER','CLIFF'].includes(item.kind)?<PlaceChildList children={related.filter(i=>i.parentId===item.id).map(i=>({...i,placeId:i.id}))} onSelect={onSelect} onHighlight={onHighlight}/>:null}
  <PlaceSections kind={item.kind} active={active} onChange={onChange}/>
 </>;
}
