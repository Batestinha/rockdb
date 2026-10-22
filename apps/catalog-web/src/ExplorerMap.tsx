import {rememberOsmLabelCapabilities} from '@topomare/rockexplorer/map/osm-label-capability';
import 'maplibre-gl/dist/maplibre-gl.css';
import {useMemo} from 'react';
import type {StyleSpecification} from 'maplibre-gl';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {ExplorerProvider,MapView} from '@topomare/rockexplorer';
import {buildCatalogStyle} from '@topomare/rockexplorer/map/catalog-style';
import {mapMarkerImageId,type MapMarkerKey} from '@topomare/rockexplorer/map/presentation-registry';
import type {MapSource as PresentationSource,PlaceLifecycle} from '@topomare/rockexplorer/map/presentation-types';
import {DEFAULT_MAP_ANNOTATIONS} from '@topomare/rockexplorer/map/map-annotations';
import '@topomare/rockexplorer/styles.css';
import {Alert,Button,Checkbox,Popover,Radio,Space} from 'antd';
import {Layers} from 'lucide-react';
import {t} from './i18n.js';
import {displayedMinimumZoom} from './offline-coverage.js';
export type MapSource={id:string;title:string;revision:string;kind:'vector'|'raster'|'dem';role:string;minzoom:number;maxzoom:number;tileSize:number;encoding?:string;sourceLayer?:string;attribution:string;offlineAllowed:boolean;coverage?:unknown;vectorSchema?:string;outdoorContract?:string;labelSchema?:string;labelMetadata?:{name:string;description:string;vector_layers:{id:string}[]}};
export type MapManifest={schemaVersion:1;contract:'topomare.maps-2d-provider.v1';revision:string|number;sources:MapSource[]};
export type MapAppearance={basemap:'TOPOGRAPHIC'|'PLAIN';imagery:boolean;geology:boolean;roads:boolean;trails:boolean;pois:boolean;access:boolean};
export const defaultAppearance:MapAppearance={basemap:'TOPOGRAPHIC',imagery:false,geology:false,roads:true,trails:true,pois:true,access:true};
export const tileUrl=(s:MapSource,z:string|number='{z}',x:string|number='{x}',y:string|number='{y}')=>`/api/v1/explorer/tiles/${s.id}/${s.revision}/${z}/${x}/${y}`;
export function selectedMapSources(manifest:MapManifest,a:MapAppearance){return manifest.sources.filter(s=>
  s.id==='portugal-vector'||s.id==='portugal-outdoor-detail'||s.role==='TRAIL_OVERLAY'&&a.trails||s.role==='AUTHORITY_ROUTES'&&a.trails||
  s.role==='LIDAR_DEM'&&a.basemap==='TOPOGRAPHIC'||s.role==='LIDAR_CONTOURS'&&a.basemap==='TOPOGRAPHIC'||
  s.role==='IMAGERY_BASEMAP'&&a.imagery||s.role==='GEOLOGY_OVERLAY'&&a.geology);}
const world:GeoJSON.Polygon={type:'Polygon',coordinates:[[[-180,-85],[180,-85],[180,85],[-180,85],[-180,-85]]]};
export function explorerStyle(manifest:MapManifest,a:MapAppearance):StyleSpecification{
  const selected=selectedMapSources(manifest,a),byId=new Map(selected.map(s=>[s.id,s]));
  const sources:PresentationSource[]=selected.map(s=>({sourceId:s.id,sourceVersion:s.revision,
    kind:s.kind==='dem'?'RASTER_DEM_PMTILES':s.role==='GEOLOGY_OVERLAY'?'GEOLOGY_RASTER_PMTILES':
      s.role==='TRAIL_OVERLAY'?'VECTOR_TRAILS_PMTILES':s.kind==='vector'?'VECTOR_PMTILES':'XYZ_RASTER',
    role:s.role,minimumZoom:displayedMinimumZoom(s),maximumZoom:s.maxzoom,tileSize:s.tileSize,
    coverage:s.coverage&&typeof s.coverage==='object'&&'coordinates' in s.coverage?s.coverage as GeoJSON.Polygon|GeoJSON.MultiPolygon:world,
    initialOpacity:.6,...(s.sourceLayer?{sourceLayer:s.sourceLayer}:{}),
    ...(s.vectorSchema?{vectorSchema:s.vectorSchema}:s.id==='portugal-vector'?{vectorSchema:'PROTOMAPS'}:{}),
    ...(s.outdoorContract?{outdoorContract:s.outdoorContract}:{}),...(s.labelSchema?{labelSchema:s.labelSchema}:{})}));
  for(const source of sources){const metadata=byId.get(source.sourceId)?.labelMetadata;if(metadata)rememberOsmLabelCapabilities(source,metadata);}
  return buildCatalogStyle({sources},a.imagery?selected.find(s=>s.role==='IMAGERY_BASEMAP')?.id:'portugal-vector',sources.map(s=>s.sourceId),{
    glyphs:`${location.origin}/map-assets/fonts/{fontstack}/{range}.pbf`,hillshade:a.basemap==='TOPOGRAPHIC',
    source:descriptor=>{const s=byId.get(descriptor.sourceId)!;
      const common={tiles:[location.origin+tileUrl(s)],minzoom:displayedMinimumZoom(s),maxzoom:s.maxzoom,attribution:s.attribution};
      return s.kind==='vector'?{...common,type:'vector'}:s.kind==='raster'?{...common,type:'raster',tileSize:s.tileSize}:
        {...common,type:'raster-dem',tileSize:s.tileSize,encoding:s.encoding==='terrarium'?'terrarium':'mapbox'};
    }}, {...DEFAULT_MAP_ANNOTATIONS,roadsEnabled:a.roads,trailsEnabled:a.trails,viaFerratasEnabled:a.trails,poisEnabled:a.pois},a.basemap==='TOPOGRAPHIC');
}
export function explorerFeatures(items:ExplorerItemV1[],access:boolean):GeoJSON.FeatureCollection{
  return {type:'FeatureCollection',features:items.flatMap(item=>{
    if(!item.geometry||!access&&['PARKING','APPROACH'].includes(item.kind))return [];
    const kind:MapMarkerKey=['REGION','AREA','SECTOR'].includes(item.kind)?item.kind as MapMarkerKey:'BOULDER';
    const lifecycle:PlaceLifecycle=item.lifecycle&&item.lifecycle!=='SCOUTED'?item.lifecycle:'POTENTIAL_UNVISITED';
    const props={id:item.id,name:item.name,kind:item.kind,nodeKind:['REGION','AREA','SECTOR','BOULDER'].includes(item.kind)?'PLACE':'CONTEXT',
      iconId:mapMarkerImageId(kind,lifecycle),priority:item.kind==='BOULDER'?100:10,selected:false,dimmed:item.context};
    return [{type:'Feature' as const,id:item.id,geometry:item.geometry,properties:props},
      ...(item.extent?[{type:'Feature' as const,id:item.id+':extent',geometry:item.extent,properties:{...props,nodeKind:'EXTENT'}}]:[])];
  })};
}
export function ExplorerMap({items,manifest,selected,onSelect,onBounds,appearance,onAppearance,initialCamera,onCamera,offline=false}: {
  items:ExplorerItemV1[];manifest:MapManifest|null;selected:ExplorerItemV1|null;onSelect:(id:string)=>void;onBounds:(bounds:number[])=>void;
  appearance:MapAppearance;onAppearance:(a:MapAppearance)=>void;initialCamera?:{lng:number;lat:number;zoom:number};onCamera:(camera:{lng:number;lat:number;zoom:number})=>void;offline?:boolean;
}){
  const style=useMemo(()=>manifest?explorerStyle(manifest,appearance):buildCatalogStyle(undefined,undefined,[],{source:()=>{throw Error('No sources');}}),[manifest,appearance]);
  const features=useMemo(()=>explorerFeatures(items,appearance.access),[items,appearance.access]);
  return <div className="explorer-map-shell"><ExplorerProvider t={t} locale="pt-PT"><MapView style={style} features={features} selectedId={selected?.id} selectedGeometry={selected?.geometry}
    onSelect={onSelect} onBounds={onBounds} offline={offline}
    initialCamera={initialCamera?{center:[initialCamera.lng,initialCamera.lat],zoom:initialCamera.zoom,bearing:0,pitch:0}:undefined}
    onCamera={c=>onCamera({lng:c.center[0],lat:c.center[1],zoom:c.zoom})}
    tools={<Popover trigger="click" placement="bottom" content={<Space className="explorer-layer-panel" direction="vertical">
      <Radio.Group value={appearance.basemap} onChange={e=>onAppearance({...appearance,basemap:e.target.value})} options={[{value:'TOPOGRAPHIC',label:t('Topographic')},{value:'PLAIN',label:t('Plain')}]}/>
      {(['imagery','geology','roads','trails','pois','access'] as const).map(key=><Checkbox key={key} checked={appearance[key]} onChange={e=>onAppearance({...appearance,[key]:e.target.checked})}>{t(({imagery:'Imagery',geology:'Geology',roads:'Roads',trails:'Trails',pois:'Points of interest',access:'Parking and approaches'})[key])}</Checkbox>)}
      {manifest?selectedMapSources(manifest,appearance).map(s=><small key={s.id}>{s.attribution}</small>):null}
    </Space>}><Button icon={<Layers size={18}/>}>{t('Layers')}</Button></Popover>}/></ExplorerProvider>
    {!manifest?<Alert className="map-message" type="info" message={t('Map layers are loading. Places remain available in the list.')}/>:null}
  </div>;
}
