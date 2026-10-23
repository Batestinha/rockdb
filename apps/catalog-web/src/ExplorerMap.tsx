import {hierarchyContext} from '@topomare/rockexplorer/map/container-footprints';
import {containerExploreMaximumZoom} from '@topomare/rockexplorer/map/selection-camera';
import {MAP_PLACE_EXPANSION_ZOOMS,type MapNodeV1} from '@topomare/rockexplorer/map/hierarchy';
import type {ExplorerAccess} from '@topomare/rockexplorer/map/access-presentation';
import {presentationTileUrl,isDisplayTerrain} from '@topomare/rockexplorer/map/tile-presentation';
import {useExplorerParkings} from './useExplorerParkings.js';
import {useExplorerTrails} from './useExplorerTrails.js';
import {updateThematicLayers} from '@topomare/rockexplorer/map/map-thematic-layers';
import {useExplorerLayers} from './useExplorerLayers.js';
import {z} from 'zod';
import {mapHitBounds,type MapHit,type MapHitCollection} from '@topomare/rockexplorer/map/map-hits';
import {rememberOsmLabelCapabilities} from '@topomare/rockexplorer/map/osm-label-capability';
import 'maplibre-gl/dist/maplibre-gl.css';
import {useCallback,useEffect,useMemo,useState} from 'react';
import type {StyleSpecification} from 'maplibre-gl';
import type {ExplorerParking,ExplorerTrail,ExplorerOverlay,NavigationDataset,ExplorerItemV1} from '@topomare/rockdb-contracts';
import {PlaceSymbol,MapView,MapContextMenu,MapHitChooser,WorkspacePanel,type MapContextPoint,MapControls,MapToolbar,MapLayers,MapLegend,DistanceMeasurePanel,NavigationPanel,CoordinateDetailsPanel,type GeographicEntry,type RoutePickTarget} from '@topomare/rockexplorer';
import {buildCatalogStyle} from '@topomare/rockexplorer/map/catalog-style';
import {mapMarkerImageId,lifecyclePresentation,type MapMarkerKey} from '@topomare/rockexplorer/map/presentation-registry';
import type {MapSource as PresentationSource,PlaceLifecycle,PoiCategory} from '@topomare/rockexplorer/map/presentation-types';
import {DEFAULT_MAP_ANNOTATIONS} from '@topomare/rockexplorer/map/map-annotations';
import {geometryBounds} from '@topomare/rockexplorer/map/primitives';
import {hierarchyFeatures} from '@topomare/rockexplorer/map/hierarchy-features';
import {mapHierarchyExpansion,type HierarchyPlace} from '@topomare/rockexplorer/map/hierarchy';
import {twoDPresentation,applyDisplayHillshade,type ExplorerRasterLayer} from '@topomare/rockexplorer/map/two-d-presentation';
import {updateRasterLayers} from '@topomare/rockexplorer/map/map-raster-layers';
import {useMapLocation} from '@topomare/rockexplorer/map/use-map-location';
import {useExplorerNavigation} from '@topomare/rockexplorer/map/use-explorer-navigation';
import '@topomare/rockexplorer/styles.css';
import {Alert,Button,Radio,Slider,Switch,Typography} from 'antd';
import {t} from './i18n.js';
import {displayedMinimumZoom} from './offline-coverage.js';
import {createExplorerNavigationProvider,inspectionProvider,loadToolCapabilities} from './explorer-tools.js';
import {loadFerrostar} from './ferrostar-loader.js';
import {ExplorerGeology} from './ExplorerGeology.js';
export type MapSource={overlay?:ExplorerOverlay;id:string;title:string;revision:string;kind:'vector'|'raster'|'dem';role:string;minzoom:number;maxzoom:number;tileSize:number;encoding?:string;sourceLayer?:string;attribution:string;offlineAllowed:boolean;coverage?:unknown;vectorSchema?:string;outdoorContract?:string;labelSchema?:string;labelMetadata?:{name:string;description:string;vector_layers:{id:string}[]};resolutionClass?:string;nativeResolutionMetres?:number;terrainPurpose?:string};
export type MapManifest={schemaVersion:1;contract:'topomare.maps-2d-provider.v1';revision:string|number;sources:MapSource[]};
export type MapAppearance={rockdevTrails?:boolean;parking?:boolean;overlays?:Record<string,{visible:boolean;opacity:number;categories?:string[]|undefined}>;rockTypes?:string[];basemap:'TOPOGRAPHIC'|'PLAIN';imagery:boolean;geology:boolean;roads:boolean;trails:boolean;pois:boolean;access:boolean;names?:boolean;viaFerratas?:boolean;officialRoutes?:boolean;poiCategories?:PoiCategory[];imageryOpacity?:number;geologyOpacity?:number};
export const defaultAppearance:MapAppearance={rockdevTrails:true,parking:true,basemap:'TOPOGRAPHIC',imagery:true,geology:false,roads:true,trails:true,pois:true,access:true,names:true,viaFerratas:true,officialRoutes:true,poiCategories:['OUTDOORS','TRANSPORT','FACILITIES','FOOD','STAY','OTHER'],imageryOpacity:1,geologyOpacity:.65};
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
    if(Array.isArray(value.poiCategories))result.poiCategories=defaultAppearance.poiCategories!.filter(c=>(value.poiCategories as unknown[]).includes(c));
  }catch{/* Use defaults when the browser preference is unavailable or corrupt. */}
  return result;
}
export const tileUrl=(s:MapSource,z:string|number='{z}',x:string|number='{x}',y:string|number='{y}')=>`/api/v1/explorer/tiles/${s.id}/${s.revision}/${z}/${x}/${y}`;
export function selectedMapSources(manifest:MapManifest,a:MapAppearance){return manifest.sources.filter(s=>
  s.role==='VECTOR_BASEMAP'||Boolean(s.outdoorContract)||s.role==='TRAIL_OVERLAY'&&(a.trails||a.viaFerratas)||s.role==='AUTHORITY_ROUTES'&&a.officialRoutes!==false||
  s.role==='LIDAR_DEM'&&a.basemap==='TOPOGRAPHIC'&&s.terrainPurpose!=='ANALYSIS'&&s.resolutionClass!=='DETAIL'||s.id==='dgt-mainland-topographic-contours'&&a.basemap==='TOPOGRAPHIC'||
  s.role==='IMAGERY_BASEMAP'&&a.imagery||s.role==='GEOLOGY_OVERLAY'&&a.geology||s.role==='THEMATIC_OVERLAY'&&a.overlays?.[s.id]?.visible); }
const world:GeoJSON.Polygon={type:'Polygon',coordinates:[[[-180,-85],[180,-85],[180,85],[-180,85],[-180,-85]]]};
function presentationSources(manifest:MapManifest):PresentationSource[]{return manifest.sources.filter(s=>s.role!=='THEMATIC_OVERLAY').map(s=>({sourceId:s.id,sourceVersion:s.revision,
  kind:s.kind==='dem'?'RASTER_DEM_PMTILES':s.role==='GEOLOGY_OVERLAY'?'GEOLOGY_RASTER_PMTILES':s.role==='TRAIL_OVERLAY'?'VECTOR_TRAILS_PMTILES':s.kind==='vector'?'VECTOR_PMTILES':'XYZ_RASTER',
  role:s.role,minimumZoom:displayedMinimumZoom(s),maximumZoom:s.maxzoom,tileSize:s.tileSize,coverage:s.coverage&&typeof s.coverage==='object'&&'coordinates' in s.coverage?s.coverage as GeoJSON.Polygon|GeoJSON.MultiPolygon:world,
  initialOpacity:s.role==='GEOLOGY_OVERLAY'?.65:1,...(s.sourceLayer?{sourceLayer:s.sourceLayer}:{}),...(s.vectorSchema?{vectorSchema:s.vectorSchema}:s.id==='portugal-vector'?{vectorSchema:'PROTOMAPS'}:{}),
  ...(s.outdoorContract?{outdoorContract:s.outdoorContract}:{}),...(s.labelSchema?{labelSchema:s.labelSchema}:{}),...(s.resolutionClass?{resolutionClass:s.resolutionClass}:{}),...(s.nativeResolutionMetres?{nativeResolutionMetres:s.nativeResolutionMetres}:{}),...(s.terrainPurpose?{terrainPurpose:s.terrainPurpose}:{})}));}
function underlays(a:MapAppearance){return [{id:'lneg-geological-sheets',visible:a.geology,opacity:a.geologyOpacity??.65},{id:'ortofotos',visible:a.imagery,opacity:a.imageryOpacity??1}];}
export function explorerStyle(manifest:MapManifest,a:MapAppearance):StyleSpecification{
  const sources=presentationSources(manifest),byId=new Map(manifest.sources.map(s=>[s.id,s])),presentation=twoDPresentation(sources,a.basemap,underlays(a),a.trails,a.viaFerratas??a.trails);
  for(const source of sources){const metadata=byId.get(source.sourceId)?.labelMetadata;if(metadata)rememberOsmLabelCapabilities(source,metadata);}
  const overlays=[...presentation.overlaySourceIds,...(a.officialRoutes!==false?sources.filter(s=>s.role==='AUTHORITY_ROUTES').map(s=>s.sourceId):[])];
  return buildCatalogStyle({sources},sources.find(s=>s.sourceId==='portugal-vector')?.sourceId??sources.find(s=>s.role==='VECTOR_BASEMAP')?.sourceId,overlays,{
    glyphs:`${location.origin}/map-assets/fonts/{fontstack}/{range}.pbf`,
    source:descriptor=>{const s=byId.get(descriptor.sourceId)!,bounds=geometryBounds(s.coverage);
      const common={tiles:[presentationTileUrl(window.location.origin+tileUrl(s),isDisplayTerrain(s)?'display-terrain':s.kind==='vector'?'vector':'raster')],minzoom:displayedMinimumZoom(s),maxzoom:s.maxzoom,attribution:s.attribution,...(bounds?{bounds}:{})};
      return s.kind==='vector'?{...common,type:'vector'}:s.kind==='raster'?{...common,type:'raster',tileSize:s.tileSize}:{...common,type:'raster-dem',tileSize:s.tileSize,encoding:s.encoding==='terrarium'?'terrarium':'mapbox'};
    }},{...DEFAULT_MAP_ANNOTATIONS,namesEnabled:a.names!==false,roadsEnabled:a.roads,trailsEnabled:a.trails,viaFerratasEnabled:a.viaFerratas??a.trails,poisEnabled:a.pois,poiCategories:a.poiCategories??defaultAppearance.poiCategories!},presentation.hillshadeEnabled);
}
function hierarchyPlaces(items:ExplorerItemV1[]){return items.flatMap(item=>{
  if(!['REGION','AREA','SECTOR','BOULDER'].includes(item.kind))return [];
  const point=item.geometry?.type==='Point'?{coordinates:item.geometry.coordinates as [number,number]}:null;
  return [{placeId:item.id,parentPlaceId:item.parentId,name:item.name,kind:item.kind as HierarchyPlace['kind'],location:point,labelPoint:point,footprint:item.extent?.type==='Polygon'?item.extent:null,
    lifecycle:(item.lifecycle&&item.lifecycle!=='SCOUTED'?item.lifecycle:'POTENTIAL_UNVISITED') as PlaceLifecycle}];
});}
export function explorerFeatures(items:ExplorerItemV1[],access:boolean,zoom=6,selectedId?:string,viewport?:{west:number;south:number;east:number;north:number},parking=true):GeoJSON.FeatureCollection{
  const places=hierarchyPlaces(items),data=hierarchyFeatures(places,selectedId,zoom,(place,selected)=>({priority:300+(selected?20:0),color:lifecyclePresentation[place.lifecycle].color,iconId:mapMarkerImageId(place.kind as MapMarkerKey,place.lifecycle)}),undefined,viewport,[],mapHierarchyExpansion(places,selectedId));
  return {...data,features:[...data.features,...items.flatMap(item=>{
    if(!item.geometry||!['PARKING','APPROACH'].includes(item.kind)||item.kind==='APPROACH'&&!access||item.kind==='PARKING'&&!parking)return [];
    return [{type:'Feature' as const,id:item.id,geometry:item.geometry,properties:{id:item.id,name:item.name,nodeKind:'CONTEXT',kind:item.kind,selected:item.id===selectedId}}];
  })]};
}
export function ExplorerMap({items,manifest,selected,onSelect,onBounds,appearance,onAppearance,initialCamera,onCamera,offline=false,active=true,onInspectOpen,geographicSelection,navigationDatasets,savedTrails,savedParkings,closeInspectionRevision=0}: {
  closeInspectionRevision?:number;items:ExplorerItemV1[];manifest:MapManifest|null;selected:ExplorerItemV1|null;onSelect:(id:string)=>void;onBounds:(bounds:number[])=>void;
  appearance:MapAppearance;onAppearance:(a:MapAppearance)=>void;initialCamera?:{lng:number;lat:number;zoom:number};onCamera:(camera:{lng:number;lat:number;zoom:number})=>void;offline?:boolean;active?:boolean;
  savedTrails?:readonly ExplorerTrail[]|undefined;savedParkings?:readonly ExplorerParking[]|undefined;navigationDatasets?:NavigationDataset[]|undefined;onInspectOpen:(open:boolean)=>void;geographicSelection?:GeographicEntry|undefined;
}){
  const [mapBounds,setMapBounds]=useState<number[]>(),[mapZoom,setMapZoom]=useState(14);
  const authored=useExplorerTrails(mapBounds,active&&appearance.rockdevTrails!==false,!offline,savedTrails,mapZoom);
  const parkings=useExplorerParkings(mapBounds,active&&appearance.parking!==false,!offline,savedParkings);
  const catalogParkingIds=useMemo(()=>new Set(items.filter(i=>i.kind==='PARKING').map(i=>i.subjectId)),[items]);
  const parkingFeatures=useMemo<GeoJSON.Feature[]>(()=>appearance.parking===false?[]:parkings.records.filter(p=>!catalogParkingIds.has(p.id)).map(p=>({type:'Feature',id:'parking:'+p.id,geometry:p.geometry,properties:{id:'parking:'+p.id,name:p.name,nodeKind:'CONTEXT',kind:'PARKING',notes:p.notes,capacity:p.capacity,selected:false}})),[parkings.records,catalogParkingIds,appearance.parking]);
  const [geographicZoom,setGeographicZoom]=useState<{location:{type:'Point';coordinates:[number,number]};bounds:{west:number;south:number;east:number;north:number}}>();
  useEffect(()=>setGeographicZoom(undefined),[geographicSelection]);
  const [layersOpen,setLayersOpen]=useState(false),[legendOpen,setLegendOpen]=useState(false),[routeOpen,setRouteOpen]=useState(false),[routePick,setRoutePick]=useState<RoutePickTarget>(),
    [measuring,setMeasuring]=useState(false),[points,setPoints]=useState<[number,number][]>([]),[inspecting,setInspecting]=useState(false),[coordinate,setCoordinate]=useState<[number,number]>(),[geologyRetry,setGeologyRetry]=useState(0),[routeAvailable,setRouteAvailable]=useState(true),[mapHits,setMapHits]=useState<MapHitCollection>(),[object,setObject]=useState<MapHit>(),[context,setContext]=useState<MapContextPoint>(),[highlight,setHighlight]=useState<GeoJSON.Geometry>();
  const location=useMapLocation(active,undefined),provider=useMemo(()=>createExplorerNavigationProvider(()=>!offline,navigationDatasets??[]),[offline,navigationDatasets]),navigation=useExplorerNavigation(provider,loadFerrostar,undefined,location.source);
  useEffect(()=>{if(offline)return;const c=new AbortController();void loadToolCapabilities(c.signal).then(value=>setRouteAvailable(value.route)).catch(()=>setRouteAvailable(true));return()=>c.abort();},[offline]);
  useEffect(()=>{onInspectOpen(Boolean(coordinate||mapHits||object));},[coordinate,mapHits,object]);
  useEffect(()=>{setCoordinate(undefined);setMapHits(undefined);setObject(undefined);setHighlight(undefined);},[selected?.id,closeInspectionRevision]);
  useEffect(()=>{if(!active||coordinate||geographicSelection){setHighlight(undefined);setObject(undefined);setMapHits(undefined);}},[active,coordinate,geographicSelection]);
  useEffect(()=>{if(!active){setMeasuring(false);setInspecting(false);setRoutePick(undefined);setRouteOpen(false);}},[active]);
  useEffect(()=>{const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){setMeasuring(false);setInspecting(false);setRoutePick(undefined);}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);},[]);
  const thematic=useExplorerLayers(manifest,appearance,onAppearance,offline);
  const styleKey=JSON.stringify([appearance.basemap,appearance.roads,appearance.trails,appearance.viaFerratas,appearance.officialRoutes,appearance.names,appearance.pois,appearance.poiCategories]);
  const style=useMemo(()=>manifest?explorerStyle(manifest,appearance):buildCatalogStyle(undefined,undefined,[],{source:()=>{throw Error('No sources');}}),[manifest,styleKey]);
  const renderRevision=useMemo(()=>({appearance,retry:thematic.retry,trails:authored.features}),[appearance,thematic.retry,authored.features]);
  const features=useMemo(()=>{const data=explorerFeatures(items,appearance.access,6,undefined,undefined,appearance.parking!==false);return {...data,features:[...data.features,...parkingFeatures]};},[items,appearance.access,appearance.parking,parkingFeatures]);
  const featuresAt=useCallback((zoom:number,bounds:{west:number;south:number;east:number;north:number})=>{const data=explorerFeatures(items,appearance.access,zoom,selected?.id,bounds,appearance.parking!==false);return {...data,features:[...data.features,...parkingFeatures]};},[items,appearance.access,appearance.parking,selected?.id,parkingFeatures]);
  const sources=useMemo(()=>manifest?presentationSources(manifest):[],[manifest]),rasters:ExplorerRasterLayer[]=manifest?.sources.filter(s=>s.id==='ortofotos'||s.id==='lneg-geological-sheets').map(s=>({id:s.id,tiles:presentationTileUrl(window.location.origin+tileUrl(s),'raster'),minimumZoom:displayedMinimumZoom(s),maximumZoom:s.maxzoom,availability:'READY',delivery:'IMMUTABLE',sources:[{attribution:s.attribution}]}))??[];
  const places=useMemo(()=>hierarchyPlaces(items),[items]);
  const footprints=useMemo(()=>hierarchyContext(places,selected?.id,new Set(places.map(p=>p.placeId))).footprints,[places,selected?.id]);
  const selectionNode=useMemo(()=>{
    if(!selected||!['REGION','AREA','SECTOR'].includes(selected.kind))return undefined;
    const bounds=geometryBounds(selected.extent??selected.geometry);if(!bounds)return undefined;
    const kind=selected.kind as 'REGION'|'AREA'|'SECTOR';
    const node:MapNodeV1={kind:'PLACE',key:'place:'+selected.id,placeId:selected.id,
      point:selected.geometry?.type==='Point'?selected.geometry.coordinates as [number,number]:[(bounds[0]+bounds[2])/2,(bounds[1]+bounds[3])/2],
      bounds:[[bounds[0],bounds[1]],[bounds[2],bounds[3]]],immediateMemberCount:1,underlyingPlaceCount:1,children:[],nextExpansionZoom:Math.floor(MAP_PLACE_EXPANSION_ZOOMS[kind])+1};
    return {node,maximumZoom:containerExploreMaximumZoom(kind)};
  },[selected]);
  const access=useMemo<ExplorerAccess>(()=>({
    parkings:appearance.parking===false?[]:[...items.flatMap(i=>i.kind==='PARKING'&&i.geometry?.type==='Point'?[{id:i.id,name:i.name,coordinate:i.geometry.coordinates as [number,number],properties:i.details}]:[]),
      ...parkingFeatures.flatMap(p=>p.geometry.type==='Point'?[{id:String(p.id),name:String(p.properties?.name),coordinate:p.geometry.coordinates as [number,number],properties:p.properties??{}}]:[])],
    lines:appearance.access?items.flatMap(i=>i.kind==='APPROACH'&&i.geometry?.type==='LineString'?[{id:i.id,name:i.name,coordinates:i.geometry.coordinates as [number,number][],preferred:i.details.preferred===true,properties:i.details}]:[]):[],
  }),[items,parkingFeatures,appearance.parking,appearance.access]);
  const highlightHit=useCallback((hit:MapHit|undefined)=>setHighlight(hit?.geometry),[]);
  const selectHit=(hit:MapHit)=>{setMapHits(undefined);if(['PLACE','PARKING','APPROACH'].includes(hit.kind)&&!hit.id.startsWith('parking:')){setHighlight(undefined);onSelect(hit.id);setObject(undefined);}else {setHighlight(hit.geometry);setCoordinate(undefined);setObject(hit);}};
  const patch=(p:Partial<MapAppearance>)=>onAppearance({...appearance,...p});
  const tools=<><MapControls toolbar={<MapToolbar routeAvailable={routeAvailable} active={[...(routeOpen?['route' as const]:[]),...(measuring?['measure' as const]:[]),...(inspecting?['inspect' as const]:[])]}
    onTool={tool=>{if(tool==='route'){setRouteOpen(v=>!v);setMeasuring(false);setInspecting(false);setLayersOpen(false);setLegendOpen(false);return;}
      setRouteOpen(false);setRoutePick(undefined);if(tool==='measure'){setInspecting(false);if(!measuring)setPoints([]);setMeasuring(v=>!v);}else{setMeasuring(false);setInspecting(v=>!v);}}}/>}
    legend={<MapLegend open={legendOpen} onOpenChange={open=>{setLegendOpen(open);if(open){setLayersOpen(false);setRouteOpen(false);}}} content={{objects:<>{['REGION','AREA','SECTOR','BOULDER'].filter(kind=>items.some(i=>i.kind===kind)).map(kind=><span className="legend-row" key={kind}><PlaceSymbol kind={kind as 'REGION'|'AREA'|'SECTOR'|'BOULDER'} badge={false}/>{t(kind.charAt(0)+kind.slice(1).toLowerCase())}</span>)}<p>{t('Opening a container reveals its immediate children. Neighboring containers remain available at each level.')}</p></>,approaches:appearance.access,osmTrails:appearance.trails,rockdevTrails:appearance.rockdevTrails!==false,roads:appearance.roads,viaFerratas:appearance.viaFerratas??appearance.trails,officialRoutes:appearance.officialRoutes!==false,outdoor:sources.some(s=>s.outdoorContract),pois:appearance.pois,rasters:[]}}/>}
    layers={<MapLayers controls={{open:layersOpen,onOpenChange:open=>{setLayersOpen(open);if(open){setLegendOpen(false);setRouteOpen(false);}},
      view:<Radio.Group value={appearance.basemap} onChange={e=>patch({basemap:e.target.value})} options={[{value:'TOPOGRAPHIC',label:t('Topographic')},{value:'PLAIN',label:t('Plain')}]}/>,
      namesEnabled:appearance.names!==false,onNamesEnabled:names=>patch({names}),roadsEnabled:appearance.roads,roadsAvailable:true,onRoadsEnabled:roads=>patch({roads}),
      trailsEnabled:appearance.trails,trailsAvailable:true,onTrailsEnabled:trails=>patch({trails}),viaFerratasEnabled:appearance.viaFerratas??appearance.trails,onViaFerratasEnabled:viaFerratas=>patch({viaFerratas}),
      officialRoutes:<><div className="map-tool-toggle"><Typography.Text>{t('Trails · Rockdev')}</Typography.Text><Switch aria-label={t('Show Rockdev trails')} checked={appearance.rockdevTrails!==false} onChange={rockdevTrails=>patch({rockdevTrails})}/></div><div className="map-tool-toggle"><Typography.Text>{t('Official routes')}</Typography.Text><Switch aria-label={t('Official routes')} checked={appearance.officialRoutes!==false} onChange={officialRoutes=>patch({officialRoutes})}/></div></>,
      poisEnabled:appearance.pois,poisAvailable:true,onPoisEnabled:pois=>patch({pois}),poiCategories:appearance.poiCategories??defaultAppearance.poiCategories!,onPoiCategoryChange:(category,enabled)=>patch({poiCategories:enabled?[...new Set([...(appearance.poiCategories??defaultAppearance.poiCategories!),category])]:(appearance.poiCategories??defaultAppearance.poiCategories!).filter(c=>c!==category)}),
      parkingEnabled:appearance.parking!==false,onParkingEnabled:parking=>patch({parking}),approachesEnabled:appearance.access,onApproachesEnabled:access=>patch({access}),datasets:thematic.panel,rasters:<>{([{key:'imagery',opacity:'imageryOpacity',label:'Imagery'},{key:'geology',opacity:'geologyOpacity',label:'Geology'}] as const).map(({key,opacity,label})=><section key={key}><div className="map-tool-toggle"><Typography.Text>{t(label)}</Typography.Text><Switch aria-label={t(label)} checked={appearance[key]} onChange={value=>patch({[key]:value})}/></div>{appearance[key]?<Slider ariaLabelForHandle={t(label+' opacity')} value={Math.round((appearance[opacity]??(key==='imagery'?1:.65))*100)} onChange={v=>patch({[opacity]:v/100})}/>:null}</section>)}</>,credits:<small>{[...new Set(selectedMapSources(manifest??{schemaVersion:1,contract:'topomare.maps-2d-provider.v1',revision:'',sources:[]},appearance).map(s=>s.attribution))].join(' · ')}</small>}}/>}/>
    <NavigationPanel navigation={navigation} searchSelection={geographicSelection} open={routeOpen} onOpenChange={setRouteOpen} picking={routePick} onPick={setRoutePick}/>
    {points.length?<DistanceMeasurePanel points={points} measuring={measuring} onUndo={()=>setPoints(p=>p.slice(0,-1))} onFinish={()=>setMeasuring(false)} onClear={()=>{setPoints([]);setMeasuring(false);}}/>:null}
    {inspecting||measuring&&!points.length?<Alert className="map-tool-hint" type="info" message={t(inspecting?'Click the map to inspect a point.':'Click the map to start measuring.')} action={<Button size="small" onClick={()=>{setMeasuring(false);setInspecting(false);}}>{t('Cancel')}</Button>}/>:null}
  </>;
  return <div className="explorer-map-shell"><MapView access={access} footprints={footprints} selectionNode={selectionNode} style={style} features={features} featuresAt={featuresAt} selectedId={selected?.id} selectedGeometry={selected?.extent??selected?.geometry} active={active}
    onSelect={onSelect} onBounds={b=>{setMapBounds(b);onBounds(b);}} offline={offline} geographicSelection={geographicZoom??geographicSelection}
    initialCamera={initialCamera?{center:[initialCamera.lng,initialCamera.lat],zoom:initialCamera.zoom,bearing:0,pitch:0}:undefined} onCamera={c=>{setMapZoom(c.zoom);onCamera({lng:c.center[0],lat:c.center[1],zoom:c.zoom});}}
    locationSource={location.source} locationStatus={location.status} {...(location.recenter?{locationRecenterRequest:location.recenter}:{})} onLocate={location.locate} onLocationOff={()=>location.toggle(false)}
    navigation={navigation.state} onNavigationPan={()=>navigation.controller.follow(false)} distancePoints={points} highlightedGeometry={highlight} cursor={measuring||inspecting||routePick?'crosshair':''}
    onContextPoint={setContext} onMapHits={collection=>{if(collection.hits.length===1)selectHit(collection.hits[0]!);else{setHighlight(undefined);setObject(undefined);setCoordinate(undefined);setMapHits(collection);}}}
    onMapPoint={point=>{if(routePick){if(routePick==='origin')navigation.setOrigin(point);else navigation.setDestination(point);setRoutePick(undefined);return true;}
      if(measuring){setPoints(p=>p.length<200?[...p,point]:p);return true;}if(inspecting){setCoordinate(point);setInspecting(false);return true;}return false;}}
    attach={thematic.attach} renderRevision={renderRevision} onFrame={map=>{thematic.frame();updateThematicLayers(map,authored.features);updateRasterLayers(map,rasters,underlays(appearance),!offline);applyDisplayHillshade(map,sources,twoDPresentation(sources,appearance.basemap,underlays(appearance),appearance.trails).hillshadeEnabled);}}
    tools={tools}/>
    {context?<MapContextMenu point={context} onClose={()=>setContext(undefined)} actions={[
      {label:t('Route from here'),run:()=>{navigation.setOrigin(context.coordinate);setRouteOpen(true);}},
      {label:t('Route to here'),run:()=>{navigation.setDestination(context.coordinate);setRouteOpen(true);}},
      {label:t('Open details'),run:()=>{setObject(undefined);setMapHits(undefined);setCoordinate(context.coordinate);}},
      {label:t('Measure distance'),run:()=>{setPoints([context.coordinate]);setMeasuring(true);setInspecting(false);setRouteOpen(false);}},
    ]}/>:null}
    <WorkspacePanel title={t('Choose an object')} open={Boolean(mapHits)} onClose={()=>{setMapHits(undefined);setHighlight(undefined);}}>
      {mapHits?<MapHitChooser collection={mapHits} onSelect={selectHit} onHighlight={highlightHit} onZoom={()=>{
        const b=mapHitBounds(mapHits.hits);if(b)setGeographicZoom({location:{type:'Point',coordinates:[(b[0][0]+b[1][0])/2,(b[0][1]+b[1][1])/2]},bounds:{west:b[0][0],south:b[0][1],east:b[1][0],north:b[1][1]}});
      }}/>:null}
    </WorkspacePanel>
    <WorkspacePanel title={object?.name??t('Object details')} open={Boolean(object)} onClose={()=>{setObject(undefined);setHighlight(undefined);}}>
      {object?<><p>{t(object.objectType)} · {object.context}</p>{object.kind==='PARKING'||object.kind==='AUTHORED_TRAIL'?<>
        {typeof object.properties?.notes==='string'&&object.properties.notes?<Typography.Paragraph style={{whiteSpace:'pre-wrap'}}>{object.properties.notes}</Typography.Paragraph>:null}
        {typeof object.properties?.capacity==='number'?<p>{t('Capacity')}: {object.properties.capacity}</p>:null}
        {typeof object.properties?.difficulty==='string'?<p>{t('Difficulty')}: {object.properties.difficulty}</p>:null}
      </>:Object.entries(object.properties??{}).filter(([key,value])=>!key.startsWith('rd_')&&['string','number','boolean'].includes(typeof value)).slice(0,64).map(([key,value])=><p key={key}><strong>{key}</strong>: {String(value).slice(0,300)}</p>)}</>:null}
    </WorkspacePanel>
    {coordinate?<CoordinateDetailsPanel coordinate={coordinate} online={!offline} onClose={()=>setCoordinate(undefined)} provider={inspectionProvider} onRetryGeology={()=>setGeologyRetry(v=>v+1)} geology={<ExplorerGeology coordinate={coordinate} online={!offline} revision={geologyRetry}/>}/>:null}
    {parkings.error||parkings.limited?<Alert className="rockexplorer-map-message" type="warning" message={t(parkings.error?'Parking is temporarily unavailable.':'Zoom in to show all parking.')} action={parkings.error?<Button onClick={parkings.retry}>{t('Retry')}</Button>:undefined}/>:null}
    {authored.error||authored.limited?<Alert className="rockexplorer-map-message" type="warning" message={t(authored.error?'Rockdev trails are temporarily unavailable.':'Zoom in to show all Rockdev trails.')} action={authored.error?<Button onClick={authored.retry}>{t('Retry')}</Button>:undefined}/>:null}
  </div>;
}
