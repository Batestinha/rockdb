import {presentationTileUrl,isDisplayTerrain} from '@topomare/rockexplorer/map/tile-presentation';
import {rememberOsmLabelCapabilities} from '@topomare/rockexplorer/map/osm-label-capability';
import type {StyleSpecification} from 'maplibre-gl';
import type {GeographyProfile,ExplorerOverlay} from '@topomare/rockdb-contracts';
import {buildCatalogStyle} from '@topomare/rockexplorer/map/catalog-style';
import type {MapSource as PresentationSource,PoiCategory} from '@topomare/rockexplorer/map/presentation-types';
import {DEFAULT_MAP_ANNOTATIONS} from '@topomare/rockexplorer/map/map-annotations';
import {geometryBounds} from '@topomare/rockexplorer/map/primitives';
import {twoDPresentation,type ExplorerRasterLayer} from '@topomare/rockexplorer/map/two-d-presentation';
import {displayedMinimumZoom} from './offline-coverage.js';
/** The RockDB map's style, shared by the interactive map and the guidebook map renderer.
 * It must stay free of React and of the application shell. */
export type MapSource={legend?:readonly {value:string|number;color:string}[];units?:string|null;overlay?:ExplorerOverlay;id:string;title:string;revision:string;kind:'vector'|'raster'|'dem';role:string;minzoom:number;maxzoom:number;tileSize:number;encoding?:string;sourceLayer?:string;attribution:string;offlineAllowed:boolean;coverage?:unknown;vectorSchema?:string;outdoorContract?:string;labelSchema?:string;labelMetadata?:{name:string;description:string;vector_layers:{id:string}[]};resolutionClass?:string;nativeResolutionMetres?:number;terrainPurpose?:string};
export type MapManifest={geography?:{initialCamera:GeographyProfile['initialCamera'];regional:GeographyProfile['regional']|null};schemaVersion:1|2;contract:'topomare.maps-2d-provider.v1'|'topomare.maps-2d-provider.v2';revision:string|number;sources:MapSource[]};
export type MapAppearance={hiddenStages?:string[];hiddenKinds?:string[];icnfDatasets?:string[];geologyRockTypes?:string[];rockdevTrails?:boolean;parking?:boolean;overlays?:Record<string,{visible:boolean;opacity:number;categories?:string[]|undefined}>;rockTypes?:string[];basemap:'TOPOGRAPHIC'|'PLAIN';imagery:boolean;geology:boolean;roads:boolean;trails:boolean;pois:boolean;access:boolean;names?:boolean;viaFerratas?:boolean;officialRoutes?:boolean;poiCategories?:PoiCategory[];imageryOpacity?:number;geologyOpacity?:number};
export const defaultAppearance:MapAppearance={rockdevTrails:true,parking:true,basemap:'TOPOGRAPHIC',imagery:true,geology:false,roads:true,trails:true,pois:true,access:true,names:true,viaFerratas:true,officialRoutes:true,poiCategories:['OUTDOORS','TRANSPORT','FACILITIES','FOOD','STAY','OTHER'],imageryOpacity:1,geologyOpacity:.65};
export const tileUrl=(s:MapSource,z:string|number='{z}',x:string|number='{x}',y:string|number='{y}')=>`/api/v1/explorer/tiles/${s.id}/${s.revision}/${z}/${x}/${y}`;
const world:GeoJSON.Polygon={type:'Polygon',coordinates:[[[-180,-85],[180,-85],[180,85],[-180,85],[-180,-85]]]};
export function presentationSources(manifest:MapManifest):PresentationSource[]{return manifest.sources.filter(s=>s.role!=='THEMATIC_OVERLAY').map(s=>({sourceId:s.id,sourceVersion:s.revision,
  kind:s.kind==='dem'?'RASTER_DEM_PMTILES':s.role==='GEOLOGY_OVERLAY'?'GEOLOGY_RASTER_PMTILES':s.role==='TRAIL_OVERLAY'?'VECTOR_TRAILS_PMTILES':s.kind==='vector'?'VECTOR_PMTILES':'XYZ_RASTER',
  role:s.role,minimumZoom:displayedMinimumZoom(s),maximumZoom:s.maxzoom,tileSize:s.tileSize,coverage:s.coverage&&typeof s.coverage==='object'&&'coordinates' in s.coverage?s.coverage as GeoJSON.Polygon|GeoJSON.MultiPolygon:world,
  initialOpacity:s.role==='GEOLOGY_OVERLAY'?.65:1,...(s.sourceLayer?{sourceLayer:s.sourceLayer}:{}),...(s.vectorSchema?{vectorSchema:s.vectorSchema}:{}),
  ...(s.outdoorContract?{outdoorContract:s.outdoorContract}:{}),...(s.labelSchema?{labelSchema:s.labelSchema}:{}),...(s.resolutionClass?{resolutionClass:s.resolutionClass}:{}),...(s.nativeResolutionMetres?{nativeResolutionMetres:s.nativeResolutionMetres}:{}),...(s.terrainPurpose?{terrainPurpose:s.terrainPurpose}:{})}));}
export function underlays(a:MapAppearance){return [{id:'lneg-geological-sheets',visible:a.geology,opacity:a.geologyOpacity??.65},{id:'ortofotos',visible:a.imagery,opacity:a.imageryOpacity??1}];}
export function explorerStyle(manifest:MapManifest,a:MapAppearance):StyleSpecification{
  const sources=presentationSources(manifest),byId=new Map(manifest.sources.map(s=>[s.id,s])),presentation=twoDPresentation(sources,a.basemap,underlays(a),a.trails,a.viaFerratas??a.trails);
  for(const source of sources){const metadata=byId.get(source.sourceId)?.labelMetadata;if(metadata)rememberOsmLabelCapabilities(source,metadata);}
  const overlays=[...presentation.overlaySourceIds,...(a.officialRoutes!==false?sources.filter(s=>s.role==='AUTHORITY_ROUTES').map(s=>s.sourceId):[])];
  return buildCatalogStyle({sources},sources.find(s=>s.role==='VECTOR_BASEMAP'&&!s.outdoorContract)?.sourceId,overlays,{
    glyphs:`${location.origin}/map-assets/fonts/{fontstack}/{range}.pbf`,
    source:descriptor=>{const s=byId.get(descriptor.sourceId)!,bounds=geometryBounds(s.coverage);
      const common={tiles:[presentationTileUrl(window.location.origin+tileUrl(s),isDisplayTerrain(s)?'display-terrain':s.kind==='vector'?'vector':'raster')],minzoom:displayedMinimumZoom(s),maxzoom:s.maxzoom,attribution:s.attribution,...(bounds?{bounds}:{})};
      return s.kind==='vector'?{...common,type:'vector'}:s.kind==='raster'?{...common,type:'raster',tileSize:s.tileSize}:{...common,type:'raster-dem',tileSize:s.tileSize,encoding:s.encoding==='terrarium'?'terrarium':'mapbox'};
    }},{...DEFAULT_MAP_ANNOTATIONS,namesEnabled:a.names!==false,roadsEnabled:a.roads,trailsEnabled:a.trails,viaFerratasEnabled:a.viaFerratas??a.trails,poisEnabled:a.pois,poiCategories:a.poiCategories??defaultAppearance.poiCategories!},presentation.hillshadeEnabled);
}

export function explorerRasters(manifest:MapManifest,online=true,rockTypes?:readonly string[]):ExplorerRasterLayer[]{return manifest.sources.filter(s=>s.id==='ortofotos'||s.id==='lneg-geological-sheets').map(s=>{
  // Online the map draws geology itself, as Rockdev does. Saved areas keep the images they downloaded.
  const vector=online&&s.id==='lneg-geological-sheets'&&s.revision.startsWith('vector-');
  return {id:s.id,...(s.legend?{ramp:{id:s.id,title:s.title,units:s.units,legend:s.legend}}:{}),tiles:vector?presentationTileUrl(window.location.origin+tileUrl({...s,revision:s.revision.replace(/^vector-/u,'mvt2-')}),'vector'):presentationTileUrl(window.location.origin+tileUrl(s),'raster'),
    ...(vector?{vectorSourceLayer:'units',...(rockTypes?{visibleRockTypes:rockTypes}:{})}:{}),minimumZoom:displayedMinimumZoom(s),maximumZoom:s.maxzoom,availability:'READY',delivery:'IMMUTABLE',sources:[{attribution:s.attribution}]};});}
