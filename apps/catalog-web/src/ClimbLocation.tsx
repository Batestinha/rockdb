import {Button} from 'antd';
import {PlaceBreadcrumb,PlaceChildList,PlaceSections} from '@topomare/rockexplorer';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {t} from './i18n.js';

export const climbPlaceTrail=(path:NonNullable<ExplorerItemV1['path']>)=>path.filter(p=>
 ['REGION','AREA','SECTOR','BOULDER','CLIFF','CLIMBING_FACILITY'].includes(p.kind));

/** A line has a physical host, not a geographic breadcrumb of its own. */
export function ClimbLocation({item,onSelect}:{item:ExplorerItemV1;onSelect:(id:string)=>void}){
 const rock=climbPlaceTrail(item.path??[]).filter(p=>['BOULDER','CLIFF','CLIMBING_FACILITY'].includes(p.kind)).at(-1);
 if(!rock)return null;
 return <div className="rockdb-climb-host"><span>{t(rock.kind==='CLIFF'?'Cliff':rock.kind==='BOULDER'?'Boulder':'Climbing Gym')}:</span>{' '}
  <Button type="link" size="small" onClick={()=>onSelect(rock.id)}>{rock.name}</Button></div>;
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
