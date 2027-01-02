import { Accordion, Alert, BodyParagraph, BodyText, Button, Segmented, Slider, Switch } from "@topomare/ui";
import {LEGEND_PLACE_KINDS,ContainerLegendHelp,SourceAssessmentStatus,fieldVerification,markedMapName,UnverifiedTag} from '@topomare/rockexplorer';
import {VerificationSchema} from '@topomare/rockexplorer/climbing/unverified';
import type {MapNodeViewportBoundsV1} from '@topomare/rockexplorer/map/hierarchy';
import {useAdministrativePlaces} from '@topomare/rockexplorer/map/administrative-places';
import type {AdministrativeAssignment} from '@topomare/rockexplorer/map/administrative-areas';
import {getPreferences} from './workspace-preferences.js';
import {explorerSourceAssessments,explorerItemVerification,filterMapItems,geographicSelectionGeometry,hierarchyPlaces,borderMembers} from './explorer-hierarchy.js';
import {hierarchyContext,containerFootprintStyle} from '@topomare/rockexplorer/map/container-footprints';
import {groupBorderIndex,withGroupExtents,type GroupBorderIndex} from '@topomare/rockexplorer/map/group-borders';
import {useShownGroupBorders} from '@topomare/rockexplorer/map/use-group-borders';
import {placeSelection} from '@topomare/rockexplorer/map/selection-camera';
import {useContainerColors} from './use-container-colors.js';
import type {ExplorerAccess} from '@topomare/rockexplorer/map/access-presentation';
import {catalogAccess} from './catalog-access.js';
import {useExplorerTrails} from './useExplorerTrails.js';
import {defaultAppearance,explorerRasters,explorerStyle,presentationSources,tileUrl,underlays,type MapAppearance,type MapManifest,type MapSource} from './explorer-map-style.js';
export {defaultAppearance,explorerStyle,tileUrl};export type {MapAppearance,MapManifest,MapSource};
import {updateThematicLayers} from '@topomare/rockexplorer/map/map-thematic-layers';
import {useExplorerLayers} from './useExplorerLayers.js';
import {ROCK_TYPE_LEAVES} from '@topomare/rockexplorer/map/rock-types';
import {z} from 'zod';
import {mapHitBounds,type MapHit,type MapHitCollection} from '@topomare/rockexplorer/map/map-hits';
import 'maplibre-gl/dist/maplibre-gl.css';
import {useCallback,useEffect,useMemo,useState} from 'react';
import type {StyleSpecification} from 'maplibre-gl';
import type {GeographyProfile,ExplorerParking,ExplorerTrail,ExplorerOverlay,NavigationDataset,ExplorerItemV1} from '@topomare/rockdb-contracts';
import {type LegendGroup,explorerLegendContent,visibilityGroup,pathLayers,RockTypeTree,MapView,MapContextMenu,MapHitChooser,WorkspacePanel,type MapContextPoint,MapControls,MapToolbar,MapLayers,MapLegend,DistanceMeasurePanel,NavigationPanel,NavigationView,CoordinateDetailsPanel,useRouteTool,type GeographicEntry} from '@topomare/rockexplorer';
import {buildCatalogStyle} from '@topomare/rockexplorer/map/catalog-style';
import {mapMarkerImageId,lifecyclePresentation,placeMarkerKey} from '@topomare/rockexplorer/map/presentation-registry';
import type {MapSource as PresentationSource,PlaceLifecycle,PoiCategory} from '@topomare/rockexplorer/map/presentation-types';
import {DEFAULT_MAP_ANNOTATIONS,POI_CATEGORIES} from '@topomare/rockexplorer/map/map-annotations';
import {geometryBounds} from '@topomare/rockexplorer/map/primitives';
import {hierarchyFeatures} from '@topomare/rockexplorer/map/hierarchy-features';
import {mapHierarchyExpansion,type HierarchyPlace} from '@topomare/rockexplorer/map/hierarchy';
import {twoDPresentation,applyDisplayHillshade,type ExplorerRasterLayer} from '@topomare/rockexplorer/map/two-d-presentation';
import {updateRasterLayers} from '@topomare/rockexplorer/map/map-raster-layers';
import {useMapLocation} from '@topomare/rockexplorer/map/use-map-location';
import {useExplorerNavigation} from '@topomare/rockexplorer/map/use-explorer-navigation';
import '@topomare/rockexplorer/styles.css';

import {t} from './i18n.js';
export {t as mapText};
export {missingAncestorIds,withMatchedAncestors,hierarchyPlaces,filterMapItems,borderMembers} from './explorer-hierarchy.js';
export type {ExplorerItemV1};
import {createExplorerNavigationProvider,inspectionProvider,loadToolCapabilities} from './explorer-tools.js';
import {loadFerrostar} from './ferrostar-loader.js';
import {ExplorerGeology} from './ExplorerGeology.js';
export function readAppearance():MapAppearance{
  const result={...defaultAppearance};
  try{
    const saved:unknown=JSON.parse(localStorage.getItem('rockdb-map-presentation-v1')??'null');
    if(!saved||typeof saved!=='object'||Array.isArray(saved))return result;
    const value=saved as Record<string,unknown>;
    if(value.basemap==='TOPOGRAPHIC'||value.basemap==='PLAIN')result.basemap=value.basemap;
    for(const key of ['imagery','geology','roads','trails','pois','access','names','viaFerratas','officialRoutes','rockdevTrails','parking'] as const){
      if(typeof value[key]==='boolean')result[key]=value[key];
    }
    for(const key of ['imageryOpacity','geologyOpacity'] as const){
      if(typeof value[key]==='number'&&Number.isFinite(value[key]))result[key]=Math.max(0,Math.min(1,value[key]));
    }
    const overlays=z.record(z.object({visible:z.boolean(),opacity:z.number().min(0).max(1),categories:z.array(z.string().max(100)).max(100).optional()}).strip()).refine(o=>Object.keys(o).length<=200).safeParse(value.overlays);if(overlays.success)result.overlays=overlays.data;
    const rockTypes=z.array(z.string().max(100)).max(96).safeParse(value.rockTypes);if(rockTypes.success)result.rockTypes=rockTypes.data;
    for(const key of ['geologyRockTypes','icnfDatasets','hiddenKinds'] as const){const list=z.array(z.string().max(100)).max(96).safeParse(value[key]);if(list.success)result[key]=list.data;}
    if(Array.isArray(value.poiCategories))result.poiCategories=defaultAppearance.poiCategories!.filter(c=>(value.poiCategories as unknown[]).includes(c));
  }catch{/* Use defaults when the browser preference is unavailable or corrupt. */}
  return result;
}
export function selectedMapSources(manifest:MapManifest,a:MapAppearance){return manifest.sources.filter(s=>
  s.role==='VECTOR_BASEMAP'||Boolean(s.outdoorContract)||s.role==='TRAIL_OVERLAY'&&(a.trails||a.viaFerratas)||s.role==='AUTHORITY_ROUTES'&&a.officialRoutes!==false||
  s.role==='LIDAR_DEM'&&a.basemap==='TOPOGRAPHIC'&&s.terrainPurpose!=='ANALYSIS'&&s.resolutionClass!=='DETAIL'||s.role==='LIDAR_CONTOURS'&&a.basemap==='TOPOGRAPHIC'||
  s.role==='IMAGERY_BASEMAP'&&a.imagery||s.role==='GEOLOGY_OVERLAY'&&a.geology||s.role==='THEMATIC_OVERLAY'&&a.overlays?.[s.id]?.visible); }
const EMPTY_KINDS:readonly string[]=[];
/** The places the markers are made from. The map asks for its markers again on every move and every selection, with
 * the same records: reading each record's details anew took tens of milliseconds a time on a desktop, and several
 * times that on a phone, before anything could be drawn. */
let lastFeaturePlaces:{items:readonly ExplorerItemV1[];administrative:ReadonlyMap<string,AdministrativeAssignment>|undefined;borders:GroupBorderIndex|undefined;
  places:ReturnType<typeof administered>}|undefined;
function administered(items:readonly ExplorerItemV1[],administrative:ReadonlyMap<string,AdministrativeAssignment>|undefined,borders:GroupBorderIndex|undefined){
  const drawn=hierarchyPlaces(items);
  return (borders?withGroupExtents(drawn,borders):drawn).map(place=>{const area=administrative?.get(place.placeId);return area?{...place,administrative:area}:place;});
}
function featurePlaces(items:readonly ExplorerItemV1[],administrative:ReadonlyMap<string,AdministrativeAssignment>|undefined,borders:GroupBorderIndex|undefined){
  const last=lastFeaturePlaces;
  if(last&&last.items===items&&last.administrative===administrative&&last.borders===borders)return last.places;
  const places=administered(items,administrative,borders);
  lastFeaturePlaces={items,administrative,borders,places};
  return places;
}
export function explorerFeatures(items:ExplorerItemV1[],access:boolean,zoom=6,selectedId?:string,viewport?:{west:number;south:number;east:number;north:number},parking=true,
  administrative?:ReadonlyMap<string,AdministrativeAssignment>,
  /** The borders of the groups (groupBorderIndex): a group opens, frames and is tinted by what it holds. The markers
   * must measure a group by the same box as the selection camera, which stops exactly where the group opens. */
  borders?:GroupBorderIndex):GeoJSON.FeatureCollection{
  // Far zooms collapse into regions, then countries (Rockexplorer marker-collapse step 5).
  const places=featurePlaces(items,administrative,borders),data=hierarchyFeatures(places,selectedId,zoom,(place,selected)=>({priority:300+(selected?20:0),color:lifecyclePresentation[place.lifecycle].color,iconId:mapMarkerImageId(placeMarkerKey(place),place.lifecycle)}),undefined,viewport,[],mapHierarchyExpansion(places,selectedId));
  return data;
}
export function ExplorerMap({unifiedGeography=false,trackedLocation,previewId,pointConsumer,contextActions,toolbarExtension,layerExtension,discoveryLegend,augmentStyle,relief,onReady,accessActive=false,accessCameraRequest,routeRequest,onNavigating,highlightedPlaceGeometry,highlightedPlaceKind,items,groupMembers,accessItems=items,manifest,selected,selectionRock,selectionId=selected?.id,selectionRevision,onSelect,onBounds,appearance,onAppearance,initialCamera,onCamera,offline=false,active=true,onInspectOpen,geographicSelection,navigationDatasets,savedTrails,savedParkings,closeInspectionRevision=0}: {
  /** Marker emphasis in the guide is independent of the selected sector's camera. */
  previewId?:string|undefined;
  /** Unified Explore supplies its foreground GPS source. Standalone maps retain manual location. */
  unifiedGeography?:boolean;
  trackedLocation?:ReturnType<typeof useMapLocation>&{following:boolean;stopFollowing:()=>void};
  /** Takes a map click before any selection or tool of the map itself, while the host draws on the map. */
  pointConsumer?:((point:[number,number],detail:{point:{x:number;y:number}})=>boolean)|undefined;
  /** Contextual actions the host offers on a map location, listed before the map's own. */
  contextActions?:((coordinate:[number,number])=>readonly {label:string;run:()=>void}[])|undefined;
  toolbarExtension?:React.ReactNode;layerExtension?:React.ReactNode;discoveryLegend?:readonly LegendGroup[]|undefined;
  augmentStyle?:(style:StyleSpecification)=>StyleSpecification;relief?:boolean;
  onReady?:(map:import('maplibre-gl').Map)=>void;
  accessActive?:boolean;accessCameraRequest?:{placeId:string;key:string}|undefined;
  routeRequest?:{coordinate:[number,number];id:string}|undefined;highlightedPlaceGeometry?:GeoJSON.Geometry|undefined;highlightedPlaceKind?:string|undefined;closeInspectionRevision?:number;items:ExplorerItemV1[];
  /** Everything known of the groups on the map: every region, area, sector, cliff and boulder of the catalogue or of the saved
   * guide, not only what is in view. The borders of groups are made from it; without it none is drawn. */groupMembers?:readonly ExplorerItemV1[]|undefined;
  accessItems?:readonly ExplorerItemV1[];manifest:MapManifest|null;selected:ExplorerItemV1|null;
  /** What frames a selected record with no geometry of its own: a climb's rock (2.8.2), or the nearest located ancestor of a
   * record nothing places (2.9.0). The camera frames it; the selection stays the record. */selectionRock?:ExplorerItemV1|null|undefined;selectionId?:string|undefined;selectionRevision?:number|undefined;onSelect:(id:string)=>void;onBounds:(bounds:number[])=>void;
  appearance:MapAppearance;onAppearance:(a:MapAppearance)=>void;initialCamera?:{lng:number;lat:number;zoom:number};onCamera:(camera:{lng:number;lat:number;zoom:number})=>void;offline?:boolean;active?:boolean;
  savedTrails?:readonly ExplorerTrail[]|undefined;savedParkings?:readonly ExplorerParking[]|undefined;navigationDatasets?:NavigationDataset[]|undefined;onInspectOpen:(open:boolean)=>void;geographicSelection?:GeographicEntry|undefined;
  /** Turn-by-turn guidance is showing; the workspace hides its chrome around it on phones. */onNavigating?:((value:boolean)=>void)|undefined;
}){
  const [hierarchyViewport,setHierarchyViewport]=useState<MapNodeViewportBoundsV1>();
  const [mapBounds,setMapBounds]=useState<number[]>(),[mapZoom,setMapZoom]=useState(initialCamera?.zoom??6);
  const authored=useExplorerTrails(mapBounds,active&&appearance.rockdevTrails!==false,!offline,savedTrails,mapZoom);
  const [geographicZoom,setGeographicZoom]=useState<{location:{type:'Point';coordinates:[number,number]};bounds:{west:number;south:number;east:number;north:number}}>();
  useEffect(()=>setGeographicZoom(undefined),[geographicSelection]);
  const [layersOpen,setLayersOpen]=useState(false),[legendOpen,setLegendOpen]=useState(false),
    [measuring,setMeasuring]=useState(false),[points,setPoints]=useState<[number,number][]>([]),[inspecting,setInspecting]=useState(false),[coordinate,setCoordinate]=useState<[number,number]>(),[geologyRetry,setGeologyRetry]=useState(0),[routeAvailable,setRouteAvailable]=useState(true),[mapHits,setMapHits]=useState<MapHitCollection>(),[object,setObject]=useState<MapHit>(),[context,setContext]=useState<MapContextPoint>(),[highlight,setHighlight]=useState<GeoJSON.Geometry>();
  const containerColors=useContainerColors(!offline);
  const [highlightKind,setHighlightKind]=useState<string>();
  const manual=useMapLocation(active&&!trackedLocation,undefined);
  const location=trackedLocation??manual,provider=useMemo(()=>createExplorerNavigationProvider(()=>!offline,navigationDatasets??[]),[offline,navigationDatasets]),navigation=useExplorerNavigation(provider,loadFerrostar,undefined,location.source);
  const route=useRouteTool(navigation,{available:routeAvailable,active});
  useEffect(()=>{onNavigating?.(route.navigating);},[route.navigating]);
  useEffect(()=>{if(offline)return;const c=new AbortController();void loadToolCapabilities(c.signal).then(value=>setRouteAvailable(value.route)).catch(()=>setRouteAvailable(true));return()=>c.abort();},[offline]);
  useEffect(()=>{onInspectOpen(Boolean(coordinate||mapHits||object));},[coordinate,mapHits,object]);
  useEffect(()=>{setCoordinate(undefined);setMapHits(undefined);setObject(undefined);setHighlight(undefined);},[selectionId,closeInspectionRevision]);
  useEffect(()=>{if(!active||coordinate||geographicSelection){setHighlight(undefined);setObject(undefined);setMapHits(undefined);}},[active,coordinate,geographicSelection]);
  useEffect(()=>{if(!active){setMeasuring(false);setInspecting(false);}},[active]);
  useEffect(()=>{const key=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!e.defaultPrevented){setMeasuring(false);setInspecting(false);setLegendOpen(false);setLayersOpen(false);}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);},[]);
  const thematic=useExplorerLayers(manifest,appearance,onAppearance,offline);
  const styleKey=JSON.stringify([appearance.basemap,appearance.roads,appearance.trails,appearance.viaFerratas,appearance.officialRoutes,appearance.names,appearance.pois,appearance.poiCategories]);
  const baseStyle=useMemo(()=>manifest?explorerStyle(manifest,appearance):buildCatalogStyle(undefined,undefined,[],{source:()=>{throw Error('No sources');}}),[manifest,styleKey]);
  const style=useMemo(()=>augmentStyle?augmentStyle(baseStyle):baseStyle,[baseStyle,augmentStyle]);
  const renderRevision=useMemo(()=>({appearance,retry:thematic.retry,trails:authored.features}),[appearance,thematic.retry,authored.features]);
  const shownItems=useMemo(()=>filterMapItems(items,appearance),[items,appearance.hiddenKinds,appearance.hiddenStages]);
  // A sector's border is what its rocks cover, an area's what its sectors cover, a region's what its areas cover. Hiding a
  // kind on the map does not change a border: it is read from all members.
  const borderIndex=useMemo(()=>groupMembers?groupBorderIndex(borderMembers(groupMembers)):undefined,[groupMembers]);
  const roots=useMemo(()=>{const drawn=hierarchyPlaces(shownItems);return borderIndex?withGroupExtents(drawn,borderIndex):drawn;},[shownItems,borderIndex]);
  const located=useAdministrativePlaces(roots,getPreferences().language==='pt'?'pt':'en');
  const places=unifiedGeography?roots:located;
  const administrative=useMemo(()=>new Map(places.flatMap(place=>{
    const area=(place as typeof place&{administrative?:AdministrativeAssignment}).administrative;return area?[[place.placeId,area] as const]:[];})),[places]);
  // Reading another boulder changes marker emphasis without issuing a camera selection.
  const emphasis=previewId??selectionId;
  const stopFollowing=trackedLocation?.stopFollowing;
  useEffect(()=>{stopFollowing?.();},[selectionId,selectionRevision,active,route.navigating,stopFollowing]);
  const features=useMemo(()=>{return explorerFeatures(shownItems,appearance.access,6,emphasis,undefined,true,administrative,borderIndex);},[shownItems,appearance.access,emphasis,administrative,borderIndex]);
  const featuresAt=useCallback((zoom:number,bounds:{west:number;south:number;east:number;north:number})=>{return explorerFeatures(shownItems,appearance.access,zoom,emphasis,bounds,true,administrative,borderIndex);},[shownItems,appearance.access,emphasis,administrative,borderIndex]);
  const sources=useMemo(()=>manifest?presentationSources(manifest):[],[manifest]),rasters:ExplorerRasterLayer[]=manifest?explorerRasters(manifest,!offline,appearance.geologyRockTypes&&appearance.geologyRockTypes.length<ROCK_TYPE_LEAVES.length?appearance.geologyRockTypes:undefined):[];
  const containerContext=useMemo(()=>hierarchyContext(places,selectionId,new Set(places.map(p=>p.placeId)),mapZoom,
    hierarchyViewport),[places,selectionId,mapZoom,hierarchyViewport]);
  const accessPlace=accessActive&&selected?.kind==='SECTOR'&&selected.lifecycle!=='ARCHIVED'?hierarchyPlaces([selected])[0]:undefined;
  const accessPlaceId=accessPlace?.placeId;
  const footprints=useMemo(()=>accessPlace&&!containerContext.footprints.some(entry=>entry.place.placeId===accessPlace.placeId)
    ?[...containerContext.footprints,{place:accessPlace,active:true,interactive:false}]:containerContext.footprints,[containerContext,accessPlaceId]);
  // Only a group somebody chose is tinted a little stronger; browsing by zoom leaves every open group equal.
  // A tint never holds the markers up: what is worked out is drawn, the rest follows (Rockexplorer prepareGroupBorders).
  const borders=useShownGroupBorders(footprints,borderIndex,Boolean(containerContext.expansion)||Boolean(accessPlaceId));
  useEffect(()=>{if(routeRequest)route.routeTo(routeRequest.coordinate);},[routeRequest?.id]);
  const accessRecords=useMemo(()=>[...new Map([...items,...accessItems].map(item=>[item.id,item])).values()],[items,accessItems]);
  const selectionNode=useMemo(()=>{
    if(!selected||selected.lifecycle==='ARCHIVED'||selected.id!==selectionId)return undefined;
    // Rockexplorer frames the place's opening box, the same one its opening rule uses; RockDB adds nothing. A group is
    // framed as the map holds it (with the extent of its members): the record alone knows only the owner's box, and a
    // camera framed on that one stops where the markers, measured by the other, have not opened the group yet.
    const place=places.find(place=>place.placeId===selected.id)??hierarchyPlaces([selected])[0],own=place?placeSelection(place):undefined;if(own)return own;
    // Nothing places it (core 2.9.0): its nearest located container frames the camera by that container's own opening rule.
    // The map's selection stays the record itself, so the container is not shown as selected and no pin is drawn.
    const frame=selectionRock&&['REGION','AREA','SECTOR','SEARCH_AREA'].includes(selectionRock.kind)?hierarchyPlaces([selectionRock])[0]:undefined;
    return frame?placeSelection(frame):undefined;
  },[selected,selectionId,selectionRock,places]);
  const accessRequest=useMemo(()=>{
    if(!accessCameraRequest||accessCameraRequest.placeId!==selectionId)return undefined;
    const place=selected&&selected.id===selectionId?places.find(place=>place.placeId===selected.id)??hierarchyPlaces([selected])[0]:undefined;
    return {...accessCameraRequest,place};
  },[accessCameraRequest,selectionId,selected,places]);
  const access=useMemo<ExplorerAccess>(()=>{const data=catalogAccess(accessRecords,accessActive&&selectionId?{id:selectionId,kind:selected?.kind??''}:undefined,containerContext.accessSectorIds,containerContext.parkingPlaceIds);
    // The walks' technical passages (core 2.8.1) are drawn with their walks: hidden when the access layer is off (11-21: they
    // were computed and then dropped here, so no marker reached the map).
    return {parkings:appearance.parking===false?[]:data.parkings,lines:appearance.access?data.lines:[],...(appearance.access&&data.passages?{passages:data.passages}:{})};
  },[accessActive,selectionId,selected?.kind,accessRecords,containerContext.accessSectorIds,containerContext.parkingPlaceIds,appearance.parking,appearance.access]);
  const highlightHit=useCallback((hit:MapHit|undefined)=>{setHighlight(hit?.geometry);setHighlightKind(hit?.kind==='PLACE'?hit.objectType:undefined);},[]);
  const selectHit=(hit:MapHit)=>{setMapHits(undefined);if(hit.kind==='PLACE'||(hit.kind==='PARKING'||hit.kind==='APPROACH')&&accessRecords.some(item=>item.id===hit.id)){setHighlight(undefined);onSelect(hit.id);setObject(undefined);}else {setHighlightKind(undefined);setHighlight(hit.geometry);setCoordinate(undefined);setObject(hit);}};
  const patch=(p:Partial<MapAppearance>)=>onAppearance({...appearance,...p});
  const placeKinds=LEGEND_PLACE_KINDS,hiddenKinds=appearance.hiddenKinds??EMPTY_KINDS;
  const placeControls=visibilityGroup('places',placeKinds,kind=>!hiddenKinds.includes(kind),
    visible=>patch({hiddenKinds:placeKinds.filter(kind=>!visible.includes(kind))}));
  const accessControls=visibilityGroup('access',['parking','access'] as const,key=>appearance[key]!==false,
    visible=>patch({parking:visible.includes('parking'),access:visible.includes('access')}));
  const pathControls=visibilityGroup('paths',pathLayers,
    key=>appearance[key]??(key==='viaFerratas'?appearance.trails:true),
    visible=>patch(Object.fromEntries(pathLayers.map(key=>[key,visible.includes(key)]))));
  const categories=appearance.poiCategories??defaultAppearance.poiCategories!;
  const poiControls=visibilityGroup('pois',POI_CATEGORIES.map(c=>c.value),
    key=>appearance.pois&&categories.includes(key),
    visible=>patch({pois:visible.length>0,poiCategories:visible}),
    key=>!categories.length||categories.includes(key));

  const assessments=selected?explorerSourceAssessments(selected):[];
  const placement=selected&&fieldVerification({verification:explorerItemVerification(selected)},'climb','rockId');
  const namedCliff=placement&&(selected!.path??selected!.view?.ancestors)?.find(part=>part.id===selected!.parentId&&part.kind==='CLIFF');
  const cliffNameVerification=namedCliff&&'verification' in namedCliff?VerificationSchema.safeParse(namedCliff.verification).data:undefined;
  const tools=<><MapControls toolbar={<MapToolbar extension={toolbarExtension} routeAvailable={routeAvailable} active={[...route.toolbarActive,...(measuring?['measure' as const]:[]),...(inspecting?['inspect' as const]:[])]}
    onTool={tool=>{if(tool==='route'){route.toggle();setMeasuring(false);setInspecting(false);setLayersOpen(false);setLegendOpen(false);return;}
      setLayersOpen(false);setLegendOpen(false);route.giveWay();if(tool==='measure'){setInspecting(false);if(!measuring)setPoints([]);setMeasuring(v=>!v);}else{setMeasuring(false);setInspecting(v=>!v);}}}/>}
    legend={<MapLegend open={legendOpen} onOpenChange={open=>{setLegendOpen(open);if(open){setLayersOpen(false);route.giveWay();}}} content={explorerLegendContent({groups:discoveryLegend??[],pathControls,poiControls,
      roadsToggle:{checked:appearance.roads,onChange:roads=>patch({roads})},
      places:{kinds:placeKinds,toggle:placeControls.toggle,kindToggle:placeControls.row,containerColors,
        accessToggle:accessControls.toggle,parking:accessControls.row('parking'),approaches:accessControls.row('access'),
        footer:<ContainerLegendHelp/>},
      approaches:appearance.access,osmTrails:appearance.trails,rockdevTrails:appearance.rockdevTrails!==false,roads:appearance.roads,viaFerratas:appearance.viaFerratas??appearance.trails,officialRoutes:appearance.officialRoutes!==false,outdoor:sources.some(s=>s.outdoorContract),pois:appearance.pois,rasters:[]})}/>}
    layers={<MapLayers controls={{extensions:layerExtension,open:layersOpen,onOpenChange:open=>{setLayersOpen(open);if(open){setLegendOpen(false);route.giveWay();}},
      view:<Segmented block aria-label={t('Basemap')} value={appearance.basemap} onChange={basemap=>patch({basemap:basemap as MapAppearance['basemap']})} options={[{value:'TOPOGRAPHIC',label:t('Topographic')},{value:'PLAIN',label:t('Plain')}]} />,
      namesEnabled:appearance.names!==false,onNamesEnabled:names=>patch({names}),
      datasets:thematic.panel,rasters:<>{([{key:'geology',opacity:'geologyOpacity',id:'lneg-geological-sheets',label:'LNEG · Cartas geológicas'},{key:'imagery',opacity:'imageryOpacity',id:'ortofotos',label:'Orthophotos'}] as const).map(({key,opacity,id,label})=><section key={key} className="raster-layer-row"><div className="map-tool-toggle"><BodyText strong>{key==='geology'?manifest?.sources.find(s=>s.id===id)?.title??t(label):t(label)}</BodyText><Switch size="small" aria-label={t('Show {layer}',{layer:t(label)})} checked={appearance[key]} onChange={value=>patch({[key]:value})} /></div>
        {key==='geology'&&appearance.geology&&!offline?<div className="geology-rock-toggles"><BodyText strong>{t('Rock types')}</BodyText>
          <RockTypeTree selection={appearance.geologyRockTypes??ROCK_TYPE_LEAVES.map(leaf=>leaf.id)} onChange={geologyRockTypes=>patch({geologyRockTypes})} note={'Turning off a type removes its units from the map. Units with mixed rocks stay while any of their types is on.'}/></div>:null}
        {appearance[key]?<Slider aria-label={t(label+' opacity')} value={Math.round((appearance[opacity]??(key==='imagery'?1:.65))*100)} onChange={v=>patch({[opacity]:v/100})} />:null}
        <Accordion size="small" flat sections={[{key:'source',label:t('Legend & source'),children:<>{key==='geology'?<p><a href="https://ogcapi.lneg.pt/collections" target="_blank" rel="noreferrer">{t('LNEG mapped lithology')}</a></p>:null}<small>{manifest?.sources.find(s=>s.id===id)?.attribution}</small></>}]} /></section>)}</>,credits:<small>{[...new Set(selectedMapSources(manifest??{schemaVersion:1,contract:'topomare.maps-2d-provider.v1',revision:'',sources:[]},appearance).map(s=>s.attribution))].join(' · ')}</small>}}/>}/>
    <NavigationPanel {...route.panel} searchSelection={geographicSelection}/>
    <NavigationView {...route.view}/>
    {points.length?<DistanceMeasurePanel points={points} measuring={measuring} onUndo={()=>setPoints(p=>p.slice(0,-1))} onFinish={()=>setMeasuring(false)} onClear={()=>{setPoints([]);setMeasuring(false);}}/>:null}
    {inspecting||measuring&&!points.length?<Alert className="map-tool-hint" tone="info" title={t(inspecting?'Click the map to inspect a point.':'Click the map to start measuring.')} action={<Button size="small" onClick={()=>{setMeasuring(false);setInspecting(false);}}>{t('Cancel')}</Button>} />:null}
  </>;
  if(!manifest)return <div role="status">Loading map coverage…</div>;
  return <div className="explorer-map-shell"><MapView onStyleReady={onReady} canvasClassName="rx-canvas" accessRequest={accessRequest} hierarchyPlaces={places} hierarchyExpansion={containerContext.expansion} access={access} footprints={footprints} borders={borders} containerColors={containerColors} selectionNode={selectionNode} style={style} features={features} featuresAt={featuresAt} selectedId={emphasis} cameraSelectionKey={selectionId??null} selectionRevision={selectionRevision} selectedGeometry={selected?.id===selectionId?geographicSelectionGeometry(selected)??(selectionRock&&['BOULDER','CLIFF'].includes(selectionRock.kind)?geographicSelectionGeometry(selectionRock):undefined):undefined} active={active}
    onSelect={onSelect} onZoom={setMapZoom} onBounds={(b,view)=>{setMapBounds(b);setHierarchyViewport(view);onBounds(b);}} offline={offline} geographicSelection={geographicZoom??geographicSelection}
    initialCamera={initialCamera?{center:[initialCamera.lng,initialCamera.lat],zoom:initialCamera.zoom,bearing:0,pitch:0}:undefined} onCamera={c=>{setMapZoom(c.zoom);onCamera({lng:c.center[0],lat:c.center[1],zoom:c.zoom});}}
    locationSource={location.source} locationStatus={location.status} {...(location.recenter?{locationRecenterRequest:location.recenter}:{})} onLocate={location.locate} {...(trackedLocation?{locationFollowing:trackedLocation.following}:{})} onLocationOff={stopFollowing??(()=>manual.toggle(false))}
    navigation={navigation.state} navigationMode={navigation.mode} allowPitch={route.navigating||!!relief} onNavigationPan={()=>{stopFollowing?.();navigation.controller.follow(false);}} distancePoints={points} highlightedGeometry={highlightedPlaceGeometry??highlight} highlightedColor={containerFootprintStyle((highlightedPlaceGeometry?highlightedPlaceKind:highlightKind)??'',true,containerColors).color} cursor={measuring||inspecting||route.picking?'crosshair':''}
    onContextPoint={setContext} onMapHits={collection=>{if(collection.hits.length===1)selectHit(collection.hits[0]!);else{setHighlight(undefined);setObject(undefined);setCoordinate(undefined);setMapHits(collection);}}}
    onMapPoint={(point,detail)=>{if(pointConsumer?.(point,detail))return true;if(route.consumeMapPoint(point))return true;
      if(measuring){setPoints(p=>p.length<200?[...p,point]:p);return true;}if(inspecting){setCoordinate(point);setInspecting(false);return true;}return false;}}
    attach={thematic.attach} renderRevision={renderRevision} onFrame={map=>{thematic.frame();updateThematicLayers(map,authored.features);updateRasterLayers(map,rasters,underlays(appearance),!offline);applyDisplayHillshade(map,sources,twoDPresentation(sources,appearance.basemap,underlays(appearance),appearance.trails).hillshadeEnabled);}}
    tools={tools}/>
    {(namedCliff||assessments.length)?<div className="map-distance-panel" role="status">{namedCliff?<>{t('Physical cliff placement')} · {namedCliff.name} <UnverifiedTag entry={fieldVerification({verification:cliffNameVerification},'name')} subject={t('Name')}/><UnverifiedTag entry={placement}/></>:null}<SourceAssessmentStatus items={assessments}/></div>:null}
    {context?<MapContextMenu point={context} onClose={()=>setContext(undefined)} actions={[
      ...(contextActions?.(context.coordinate)??[]),
      ...route.contextActions(context.coordinate),
      {label:t('Open details'),run:()=>{setObject(undefined);setMapHits(undefined);setCoordinate(context.coordinate);}},
      {label:t('Measure distance'),run:()=>{setPoints([context.coordinate]);setMeasuring(true);setInspecting(false);route.giveWay();}},
    ]}/>:null}
    <WorkspacePanel title={t('Choose an object')} open={Boolean(mapHits)} onClose={()=>{setMapHits(undefined);setHighlight(undefined);}}>
      {mapHits?<MapHitChooser collection={mapHits} onSelect={selectHit} onHighlight={highlightHit} onZoom={()=>{
        const b=mapHitBounds(mapHits.hits);if(b)setGeographicZoom({location:{type:'Point',coordinates:[(b[0][0]+b[1][0])/2,(b[0][1]+b[1][1])/2]},bounds:{west:b[0][0],south:b[0][1],east:b[1][0],north:b[1][1]}});
      }}/>:null}
    </WorkspacePanel>
    <WorkspacePanel title={object?markedMapName(object.name,object.properties,t):t('Object details')} open={Boolean(object)} onClose={()=>{setObject(undefined);setHighlight(undefined);}}>
      {object?<><p>{t(object.objectType)} · {object.context}</p>{object.kind==='PARKING'||object.kind==='AUTHORED_TRAIL'?<>
        {typeof object.properties?.notes==='string'&&object.properties.notes?<BodyParagraph style={{whiteSpace:'pre-wrap'}}>{object.properties.notes}</BodyParagraph>:null}
        {typeof object.properties?.capacity==='number'?<p>{t('Capacity')}: {object.properties.capacity}</p>:null}
        {typeof object.properties?.difficulty==='string'?<p>{t('Difficulty')}: {object.properties.difficulty}</p>:null}
      </>:Object.entries(object.properties??{}).filter(([key,value])=>!key.startsWith('rd_')&&!['unverified','unverifiedName','nameUnverifiedReason','nameUnverifiedNote'].includes(key)&&['string','number','boolean'].includes(typeof value)).slice(0,64).map(([key,value])=><p key={key}><strong>{key}</strong>: {String(value).slice(0,300)}</p>)}</>:null}
    </WorkspacePanel>
    {coordinate?<CoordinateDetailsPanel coordinate={coordinate} online={!offline} onClose={()=>setCoordinate(undefined)} provider={inspectionProvider} onRetryGeology={()=>setGeologyRetry(v=>v+1)} geology={<ExplorerGeology coordinate={coordinate} online={!offline} revision={geologyRetry}/>}/>:null}

    {authored.error||authored.limited?<Alert className="rockexplorer-map-message" tone="warning" title={t(authored.error?'Rockdev trails are temporarily unavailable.':'Zoom in to show all Rockdev trails.')} action={authored.error?<Button onClick={authored.retry}>{t('Retry')}</Button>:undefined} />:null}
  </div>;
}
