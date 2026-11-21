import {isObsolete} from '@topomare/rockexplorer/map/obsolete-presentation';
import {VerificationSchema} from '@topomare/rockexplorer/climbing/unverified';
import {placeOpeningFields} from '@topomare/rockexplorer/climbing/editor-places';
import {placeSelection} from '@topomare/rockexplorer/map/selection-camera';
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
/** Whether the map can frame this record by itself: its own outline or point, or (a container) its opening box. */
export function framesItself(item:ExplorerItemV1){
 if(geographicSelectionGeometry(item))return true;const place=hierarchyPlaces([item])[0];return Boolean(place&&placeSelection(place));
}
/** Whether an ancestor frames a record that nothing places (core 2.9.0 "Por localizar"; e7 for the user, 2026-11-21): the
 * nearest one with a real extent, never world zoom and never a pin. A climb's rock frames it by any geometry, as since 2.8.2.
 * A container frames it by its outline or opening box, or by its own point unless that point is a sketch: a SKETCH point
 * (or a withheld one) never counts as located for framing. Routes and pitches are passed through to their rock. */
export function ancestorFrames(item:ExplorerItemV1):boolean{
 if(item.lifecycle==='ARCHIVED')return false;
 if(['BOULDER','CLIFF'].includes(item.kind))return Boolean(geographicSelectionGeometry(item));
 if(!['REGION','AREA','SECTOR','SEARCH_AREA'].includes(item.kind))return false;
 if(item.extent||placeOpeningFields(item.details).openingBounds)return true;
 return item.geometry?.type==='Point'&&item.details.sketch!==true;
}

const MAP_PLACE_KINDS=new Set(['REGION','AREA','SECTOR','BOULDER','CLIFF','SEARCH_AREA','CLIMBING_FACILITY']);
const CONTAINER_KINDS=new Set(['REGION','AREA','SECTOR']);
/** Legend visibility applies before markers, groups and container outlines are built.
 * As in RockDev, gyms and search areas have their own kind controls, not development stages.
 * A shown place is never containerless (user, 2026-11-21: Praia da Califórnia's advanced boulders lost their started
 * sector, area and region): every container above a shown place stays, whatever its own stage. A stage control hides a
 * container only when nothing under it is shown. Kind controls still hide their kind. */
export function filterMapItems(items:readonly ExplorerItemV1[],appearance:Pick<MapAppearance,'hiddenKinds'|'hiddenStages'>):ExplorerItemV1[]{
  const live=items.filter(item=>item.lifecycle!=='ARCHIVED'&&!(item.lifecycle==='BUSTED'&&item.kind!=='SEARCH_AREA')&&!appearance.hiddenKinds?.includes(item.kind));
  if(!appearance.hiddenStages?.length)return live;
  const passes=(item:ExplorerItemV1)=>item.kind==='CLIMBING_FACILITY'||item.kind==='SEARCH_AREA'||!appearance.hiddenStages?.includes(mapStage(item));
  const shown=new Set(live.filter(passes).map(item=>item.id));
  const containers=new Map(items.filter(item=>CONTAINER_KINDS.has(item.kind)).map(item=>[item.id,item])),liveIds=new Set(live.map(item=>item.id));
  for(const item of live){
    if(!shown.has(item.id)||!MAP_PLACE_KINDS.has(item.kind))continue;
    // Up the whole chain: a container whose kind is turned off is skipped, not a stop, so its own container still shows.
    const seen=new Set([item.id]);let parent=item.parentId?containers.get(item.parentId):undefined;
    while(parent&&!seen.has(parent.id)){seen.add(parent.id);if(liveIds.has(parent.id))shown.add(parent.id);parent=parent.parentId?containers.get(parent.parentId):undefined;}
  }
  return live.filter(item=>shown.has(item.id));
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
