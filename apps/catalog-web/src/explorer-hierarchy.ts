import {isObsolete} from '@topomare/rockexplorer/map/obsolete-presentation';
import {VerificationSchema} from '@topomare/rockexplorer/climbing/unverified';
import {placeOpeningFields} from '@topomare/rockexplorer/climbing/editor-places';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import type {HierarchyPlace} from '@topomare/rockexplorer/map/hierarchy';
import {FacilityDetailsSchema} from '@topomare/rockexplorer/climbing/facility';
import {ProtectionStyleSchema} from '@topomare/rockexplorer/climbing/roped-model';
import type {PlaceLifecycle} from '@topomare/rockexplorer/map/presentation-types';
import {DisciplineMixSchema} from '@topomare/rockexplorer/map/discipline-mix';
import type {MapAppearance} from './explorer-map-style.js';
const mapStage=(item:ExplorerItemV1)=>(item.lifecycle&&item.lifecycle!=='SCOUTED'?item.lifecycle:'DEVELOPMENT_STARTED') as PlaceLifecycle;
/** A line's retained source point is not another geographic place marker. */
export function geographicSelectionGeometry(item:ExplorerItemV1|null|undefined){
 return !item||item.lifecycle==='ARCHIVED'||['PROBLEM','ROUTE','PITCH'].includes(item.kind)?undefined:item.extent??item.geometry??undefined;
}
/** Legend visibility applies before markers, groups and container outlines are built.
 * As in RockDev, gyms and search areas have their own kind controls, not development stages. */
export function filterMapItems(items:readonly ExplorerItemV1[],appearance:Pick<MapAppearance,'hiddenKinds'|'hiddenStages'>):ExplorerItemV1[]{
  return items.filter(item=>item.lifecycle!=='ARCHIVED'&&!(item.lifecycle==='BUSTED'&&item.kind!=='SEARCH_AREA')&&
    !appearance.hiddenKinds?.includes(item.kind)&&(item.kind==='CLIMBING_FACILITY'||item.kind==='SEARCH_AREA'||!appearance.hiddenStages?.includes(mapStage(item))));
}
/** The owner's marks of unverified readings on an item (core 2.6.0), for the shared list and record views; anything else is none. */
export function explorerItemVerification(item:Pick<ExplorerItemV1,'details'>){return VerificationSchema.safeParse(item.details.verification).data;}
export function hierarchyPlaces(items:readonly ExplorerItemV1[]){return items.flatMap(item=>{
  if(item.lifecycle==='ARCHIVED'||item.lifecycle==='BUSTED'&&item.kind!=='SEARCH_AREA'||(item.details.searchArea as {consumption?:{outcome?:string}}|undefined)?.consumption?.outcome==='SUCCEEDED')return [];
  if(!['REGION','AREA','SECTOR','BOULDER','CLIFF','SEARCH_AREA','CLIMBING_FACILITY'].includes(item.kind))return [];
  const point=item.geometry?.type==='Point'?{coordinates:item.geometry.coordinates as [number,number]}:null;
  return [{placeId:item.id,parentPlaceId:item.parentId,name:item.name,kind:item.kind as HierarchyPlace['kind'],location:point,labelPoint:point,footprint:item.extent?.type==='Polygon'||item.extent?.type==='MultiPolygon'?item.extent:null,
    sketch:item.details.sketch===true,facility:FacilityDetailsSchema.safeParse(item.details.facility).data,protectionStyle:ProtectionStyleSchema.safeParse(item.details.protectionStyle).data,
    // The owner's opening box (outline, sector parkings, child containers): read once, by Rockexplorer.
    ...placeOpeningFields(item.details),
    disciplineMix:DisciplineMixSchema.safeParse(item.details.disciplineMix).data,
    // Very rough (Rockexplorer isVeryRough, user 2026-11-10): faded, with a dashed ring, drawn inside its sector.
    veryRough:item.details.sketch===true&&item.details.veryRough===true,
    // Obsolete (awaiting an update from its producer): drawn faded with a clock badge by the shared map, never hidden.
    obsolete:isObsolete(item.details.obsolete),
    // Its name is an unverified reading (core 2.6.0): the shared map labels it "<name> · Não verificado".
    ...(item.details.unverifiedName===true?{unverifiedName:true}:{}),
    lifecycle:mapStage(item)}];
});}
