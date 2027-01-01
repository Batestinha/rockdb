import {documentaryPhotoForMedia} from '@topomare/rockexplorer/model';
import {sourceAssessmentPending} from '@topomare/rockexplorer';
import {isObsolete} from '@topomare/rockexplorer/map/obsolete-presentation';
import {VerificationSchema,fieldVerification} from '@topomare/rockexplorer/climbing/unverified';
import {placeOpeningFields} from '@topomare/rockexplorer/climbing/editor-places';
import {placeSelection} from '@topomare/rockexplorer/map/selection-camera';
import {publicExplorerItem,publicExplorerItems,type ExplorerItemV1} from '@topomare/rockdb-contracts';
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
const liveOnMap=(item:ExplorerItemV1)=>publicExplorerItem(item)&&!(item.lifecycle==='BUSTED'&&item.kind!=='SEARCH_AREA');
/** Legend visibility applies before markers, groups and container outlines are built.
 * As in RockDev, gyms and search areas have their own kind controls, not development stages.
 * A shown place is never containerless (user, 2026-11-21: Praia da Califórnia's advanced boulders lost their started
 * sector, area and region; e7's ruling for every filter): every container above a shown place stays, whatever its own
 * stage or kind. A stage or kind control hides a container only when nothing under it is shown. */
export function filterMapItems(items:readonly ExplorerItemV1[],appearance:Pick<MapAppearance,'hiddenKinds'|'hiddenStages'>):ExplorerItemV1[]{
  const live=publicExplorerItems(items).filter(liveOnMap);
  if(!appearance.hiddenStages?.length&&!appearance.hiddenKinds?.length)return live;
  const passes=(item:ExplorerItemV1)=>!appearance.hiddenKinds?.includes(item.kind)&&
    (item.kind==='CLIMBING_FACILITY'||item.kind==='SEARCH_AREA'||!appearance.hiddenStages?.includes(mapStage(item)));
  const shown=new Set(live.filter(passes).map(item=>item.id));
  const containers=new Map(live.filter(item=>CONTAINER_KINDS.has(item.kind)).map(item=>[item.id,item]));
  // Climbs are not markers: a climb never holds up its rock against the legend (the boulder control would do nothing).
  for(const item of live)if(shown.has(item.id)&&MAP_PLACE_KINDS.has(item.kind))
    for(const id of containerChain(item,containers))shown.add(id);
  return live.filter(item=>shown.has(item.id));
}
function containerChain(item:ExplorerItemV1,containers:ReadonlyMap<string,ExplorerItemV1>):string[]{
  const chain:string[]=[],seen=new Set([item.id]);let parent=item.parentId?containers.get(item.parentId):undefined;
  while(parent&&!seen.has(parent.id)){seen.add(parent.id);chain.push(parent.id);parent=parent.parentId?containers.get(parent.parentId):undefined;}
  return chain;
}
/** The owner answers a narrowed map read (a content type or source in the results panel) with the matches alone. Each match
 * keeps its whole chain on the map, from the owner's path: for a climb its rock, then its sector, area and region (e7 for
 * the user, 2026-11-21). `context` is the unnarrowed map; what is already there is not repeated. */
export function missingAncestorIds(items:readonly ExplorerItemV1[]):Set<string>{
  const present=new Set(items.map(item=>item.id));
  return new Set(items.flatMap(item=>(item.path??[]).map(part=>part.id).filter(id=>id!==item.id&&!present.has(id))));
}
export function withMatchedAncestors(items:readonly ExplorerItemV1[],context:readonly ExplorerItemV1[]):ExplorerItemV1[]{
  const missing=missingAncestorIds(items);
  return publicExplorerItems(missing.size?[...items,...context.filter(item=>missing.has(item.id)&&liveOnMap(item))]:items);
}
/** The owner's marks of unverified readings on an item (core 2.6.0), for the shared list and record views; anything else is none. */
/** The owner detail wins over thin summary data, including when work has resolved.
 * Adjacent records may report the sector-map status from owner-projected ancestry. */
export function explorerSourceAssessments(item:ExplorerItemV1,fallback:readonly unknown[]=[]){
  const record=item.view?.record??{...item.details,id:item.id,kind:item.kind};
  return sourceAssessmentPending(record,item.view?.ancestors??item.path??fallback);
}
export function explorerItemVerification(item:Pick<ExplorerItemV1,'details'|'view'>){return item.view?.record.verification??VerificationSchema.safeParse(item.details.verification).data;}
export function explorerItemNameVerification(item:ExplorerItemV1){
  const verification=explorerItemVerification(item);
  return fieldVerification({verification},'name')??
    (item.details.unverifiedName===true&&(!item.view?.record.name)?fieldVerification({verification},'printedLabel'):undefined);
}
const GROUP_KINDS=['REGION','AREA','SECTOR'],ROCK_KINDS=['BOULDER','CLIFF'];
/** What the borders of sectors, areas and regions are made from: the tree, and where each rock stands (Rockexplorer
 * group-borders.ts; user, 2027-01-01). Every boulder and cliff with a position of its own counts, precise or
 * approximate; one whose position is unknown does not, and no stored point or outline of a group does either.
 * Give it everything known of each group, never only what is in view. */
export function borderMembers(items:readonly ExplorerItemV1[]):{placeId:string;parentPlaceId:string|null;kind:string;geometry:GeoJSON.Geometry|null}[]{return publicExplorerItems(items).flatMap(item=>{
  if(item.lifecycle==='ARCHIVED'||item.lifecycle==='BUSTED')return [];
  const rock=ROCK_KINDS.includes(item.kind);
  if(!rock&&!GROUP_KINDS.includes(item.kind))return [];
  return [{placeId:item.id,parentPlaceId:item.parentId,kind:item.kind,
    geometry:rock&&item.details.certainty!=='UNKNOWN'?(item.geometry??null) as GeoJSON.Geometry|null:null}];
});}
export function hierarchyPlaces(items:readonly ExplorerItemV1[]){return publicExplorerItems(items).flatMap(item=>{
  if(item.lifecycle==='ARCHIVED'||item.lifecycle==='BUSTED'&&item.kind!=='SEARCH_AREA'||(item.details.searchArea as {consumption?:{outcome?:string}}|undefined)?.consumption?.outcome==='SUCCEEDED')return [];
  if(!['REGION','AREA','SECTOR','BOULDER','CLIFF','SEARCH_AREA','CLIMBING_FACILITY'].includes(item.kind))return [];
  const point=item.geometry?.type==='Point'?{coordinates:item.geometry.coordinates as [number,number]}:null;
  return [{placeId:item.id,parentPlaceId:item.parentId,name:item.name,kind:item.kind as HierarchyPlace['kind'],location:point,labelPoint:point,
    // A stored outline of a sector, an area or a region is not its border (borderMembers below): only other kinds keep theirs.
    footprint:!GROUP_KINDS.includes(item.kind)&&(item.extent?.type==='Polygon'||item.extent?.type==='MultiPolygon')?item.extent:null,
    sketch:item.details.sketch===true||item.details.certainty==='ESTIMATED',facility:FacilityDetailsSchema.safeParse(item.details.facility).data,protectionStyle:ProtectionStyleSchema.safeParse(item.details.protectionStyle).data,
    // The owner's opening box (outline, sector parkings, child containers): read once, by Rockexplorer.
    ...placeOpeningFields(item.details),
    disciplineMix:DisciplineMixSchema.safeParse(item.details.disciplineMix).data,
    // Very rough (Rockexplorer isVeryRough, user 2026-11-10): faded, with a dashed ring, drawn inside its sector.
    veryRough:item.details.veryRough===true||item.details.certainty==='VERY_UNCERTAIN',
    // Obsolete (awaiting an update from its producer): drawn faded with a clock badge by the shared map, never hidden.
    obsolete:isObsolete(item.details.obsolete),
    // Its name is an unverified reading (core 2.6.0): the shared map labels it "<name> · Não verificado".
    nameVerification:explorerItemNameVerification(item),
    lifecycle:mapStage(item)}];
});}

/** Documentary media are reached as photos, including older saved full views. */
export function documentaryMediaAffordance(item:ExplorerItemV1){
  return item.media.some(m=>Boolean(documentaryPhotoForMedia(item,m)))
    ?item.media.some(m=>m.kind==='TOPO')?'View photos and topos':'View documentary photo':undefined;
}
