import {useEffect,useRef,useState} from 'react';
import maplibregl,{type Map as LibreMap,type StyleSpecification,type LayerSpecification,type GeoJSONSource} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {createMapRenderer,geometryBounds,mapWayWidth} from '@topomare/maps-2d';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {Alert,Button,Checkbox,Popover,Radio,Space} from 'antd';
import {Layers,LocateFixed,Maximize} from 'lucide-react';
import {t} from './i18n.js';
import {displayedMinimumZoom} from './offline-coverage.js';
export type MapSource={id:string;title:string;revision:string;kind:'vector'|'raster'|'dem';role:string;minzoom:number;maxzoom:number;tileSize:number;encoding?:string;sourceLayer?:string;attribution:string;offlineAllowed:boolean;coverage?:unknown};
export type MapManifest={schemaVersion:1;contract:'topomare.maps-2d-provider.v1';revision:string|number;sources:MapSource[]};
export type MapAppearance={basemap:'TOPOGRAPHIC'|'PLAIN';imagery:boolean;geology:boolean;roads:boolean;trails:boolean;pois:boolean;access:boolean};
export const defaultAppearance:MapAppearance={basemap:'TOPOGRAPHIC',imagery:false,geology:false,roads:true,trails:true,pois:true,access:true};
export const tileUrl=(s:MapSource,z:string|number='{z}',x:string|number='{x}',y:string|number='{y}')=>`/api/v1/explorer/tiles/${s.id}/${s.revision}/${z}/${x}/${y}`;
export function selectedMapSources(manifest:MapManifest,a:MapAppearance){return manifest.sources.filter(s=>
  s.id==='portugal-vector'||s.id==='portugal-outdoor-detail'||s.role==='TRAIL_OVERLAY'&&a.trails||s.role==='AUTHORITY_ROUTES'&&a.trails||
  s.role==='LIDAR_DEM'&&a.basemap==='TOPOGRAPHIC'||s.role==='LIDAR_CONTOURS'&&a.basemap==='TOPOGRAPHIC'||
  s.role==='IMAGERY_BASEMAP'&&a.imagery||s.role==='GEOLOGY_OVERLAY'&&a.geology);}
export function explorerStyle(manifest:MapManifest,a:MapAppearance):StyleSpecification{
  const sources:StyleSpecification['sources']={},layers:LayerSpecification[]=[{id:'background',type:'background',paint:{'background-color':'#eae8d8'}}];
  const glyphs=`${location.origin}/map-assets/fonts/{fontstack}/{range}.pbf`;
  for(const s of selectedMapSources(manifest,a)){
    const id=s.id;
    const common={tiles:[location.origin+tileUrl(s)],minzoom:displayedMinimumZoom(s),maxzoom:s.maxzoom,attribution:s.attribution};
    sources[id]=s.kind==='vector'?{...common,type:'vector'}:s.kind==='raster'?{...common,type:'raster',tileSize:s.tileSize}:
      {...common,type:'raster-dem',tileSize:s.tileSize,encoding:s.encoding==='terrarium'?'terrarium':'mapbox'};
    if(s.kind==='raster')layers.push({id:id+'-raster',type:'raster',source:id,paint:{'raster-opacity':s.role==='GEOLOGY_OVERLAY'?.6:1}});
    if(s.kind==='dem')layers.push({id:id+'-shade',type:'hillshade',source:id,paint:{'hillshade-exaggeration':.35}});
    if(s.role==='LIDAR_CONTOURS')layers.push({id:id+'-contours',type:'line',source:id,'source-layer':s.sourceLayer??'contours',paint:{'line-color':'#8b816c','line-width':.65,'line-opacity':.5}});
    if(s.role==='TRAIL_OVERLAY'||s.role==='AUTHORITY_ROUTES')layers.push({id:id+'-routes',type:'line',source:id,'source-layer':s.sourceLayer??'trails',minzoom:Math.max(9,s.minzoom),
      filter:['==',['geometry-type'],'LineString'],paint:{'line-color':s.role==='AUTHORITY_ROUTES'?'#426e75':'#9a6847','line-width':2,'line-dasharray':[3,2]}});
  }
  // Neutral 2D context, using the same Protomaps and Rockdev outdoor sources.
  const vector=manifest.sources.find(s=>s.id==='portugal-vector');
  if(vector){const source=vector.id;
    const fills:LayerSpecification[]=[];
    for(const [id,color] of [['earth','#e6e2cf'],['landcover','#d4dec5'],['water','#a9cfdd']] as const)
      fills.push({id:id+'-fill',type:'fill',source,'source-layer':id,filter:['==',['geometry-type'],'Polygon'],paint:{'fill-color':color}});
    layers.splice(1,0,...fills);
    if(a.basemap==='TOPOGRAPHIC'&&!a.imagery)layers.push({id:'water-above-terrain',type:'fill',source,'source-layer':'water',filter:['==',['geometry-type'],'Polygon'],paint:{'fill-color':'#a9cfdd'}});
    if(a.roads)layers.push({id:'roads',type:'line',source,'source-layer':'roads',minzoom:6,filter:['==',['geometry-type'],'LineString'],
      paint:{'line-color':'#f8f5e7','line-width':mapWayWidth(['coalesce',['get','kind_detail'],['get','kind'],'residential'])}});
    layers.push({id:'places-labels',type:'symbol',source,'source-layer':'places',layout:{'text-field':['coalesce',['get','name:pt'],['get','name'],''],'text-font':['Noto Sans Regular'],'text-size':12},paint:{'text-color':'#445047','text-halo-color':'#fff','text-halo-width':1.5}});
    if(a.pois)layers.push({id:'pois-labels',type:'symbol',source,'source-layer':'pois',minzoom:14,layout:{'text-field':['coalesce',['get','name:pt'],['get','name'],''],'text-font':['Noto Sans Regular'],'text-size':11,'text-max-width':12},paint:{'text-color':'#625041','text-halo-color':'#fff','text-halo-width':1}});
  }
  if(a.trails&&sources['portugal-outdoor-detail'])layers.push({id:'outdoor-trails',type:'line',source:'portugal-outdoor-detail','source-layer':'trails',minzoom:10,paint:{'line-color':'#9a6847','line-width':1.8,'line-dasharray':[3,2]}});
  return {version:8,glyphs,sources,layers};
}
const features=(items:ExplorerItemV1[],access:boolean)=>({type:'FeatureCollection' as const,features:items.flatMap(item=>{
  if(!item.geometry||!access&&['PARKING','APPROACH'].includes(item.kind))return [];
  const props={id:item.id,name:item.name,kind:item.kind,context:item.context};return [{type:'Feature' as const,id:item.id,geometry:item.geometry,properties:props},
    ...(item.extent?[{type:'Feature' as const,id:item.id+':extent',geometry:item.extent,properties:props}]:[])];})});
export function ExplorerMap({items,manifest,selected,onSelect,onBounds,appearance,onAppearance,initialCamera,onCamera,offline=false}: {
  items:ExplorerItemV1[];manifest:MapManifest|null;selected:ExplorerItemV1|null;onSelect:(id:string)=>void;onBounds:(bounds:number[])=>void;
  appearance:MapAppearance;onAppearance:(a:MapAppearance)=>void;initialCamera?:{lng:number;lat:number;zoom:number};onCamera:(camera:{lng:number;lat:number;zoom:number})=>void;offline?:boolean;
}){
  const container=useRef<HTMLDivElement>(null),map=useRef<LibreMap|null>(null),positionMarker=useRef<maplibregl.Marker|null>(null),latest=useRef({items,selected,onSelect,onBounds,onCamera,appearance});
  latest.current={items,selected,onSelect,onBounds,onCamera,appearance};const [error,setError]=useState(''),[ready,setReady]=useState(false);
  const update=()=>{const m=map.current,source=m?.getSource('places') as GeoJSONSource|undefined;if(!m||!source||!m.getLayer('selected'))return;
    const data=features(latest.current.items,latest.current.appearance.access);source.setData(data);
    m.setFilter('selected',['all',['==',['geometry-type'],'Point'],['==',['get','id'],latest.current.selected?.id??'']]);};
  useEffect(()=>{if(!container.current)return;let m:LibreMap;
    try{m=createMapRenderer({container:container.current,style:manifest?explorerStyle(manifest,appearance):{version:8,sources:{},layers:[{id:'background',type:'background',paint:{'background-color':'#eae8d8'}}]},
      center:initialCamera?[initialCamera.lng,initialCamera.lat]:[-8,39.6],zoom:initialCamera?.zoom??6,maxPitch:0,pitch:0,attributionControl:{compact:true}});}catch(e){setError(e instanceof Error?e.message:String(e));return;}
    map.current=m;let disposed=false;m.addControl(new maplibregl.NavigationControl({showCompass:false}),'bottom-right');
    m.on('load',()=>{if(disposed)return;
      m.addSource('places',{type:'geojson',data:features(latest.current.items,latest.current.appearance.access)});
      m.addLayer({id:'extents',type:'fill',source:'places',filter:['==',['geometry-type'],'Polygon'],paint:{'fill-color':'#28896b','fill-opacity':.12,'fill-outline-color':'#28896b'}});
      m.addLayer({id:'approaches',type:'line',source:'places',filter:['==',['geometry-type'],'LineString'],paint:{'line-color':'#d78332','line-width':4}});
      m.addLayer({id:'places',type:'circle',source:'places',filter:['==',['geometry-type'],'Point'],paint:{'circle-radius':['case',['get','context'],5,8],
        'circle-color':['match',['get','kind'],'PARKING','#3b7eb9','BOULDER','#c07a46','#246950'],'circle-stroke-color':'#fff','circle-stroke-width':2}});
      m.addLayer({id:'selected',type:'circle',source:'places',filter:['all',['==',['geometry-type'],'Point'],['==',['get','id'],latest.current.selected?.id??'']],paint:{'circle-radius':13,'circle-color':'#fff','circle-opacity':.3,'circle-stroke-color':'#17382d','circle-stroke-width':3}});
      m.on('click',e=>{const f=m.queryRenderedFeatures(e.point,{layers:['places','approaches','extents']})[0];if(f?.properties?.id)latest.current.onSelect(String(f.properties.id));});
      m.on('mousemove',e=>{m.getCanvas().style.cursor=m.queryRenderedFeatures(e.point,{layers:['places','approaches']}).length?'pointer':'';});
      const report=()=>{const b=m.getBounds(),c=m.getCenter();latest.current.onBounds([Math.max(-180,b.getWest()),Math.max(-85,b.getSouth()),Math.min(180,b.getEast()),Math.min(85,b.getNorth())]);latest.current.onCamera({lng:c.lng,lat:c.lat,zoom:m.getZoom()});};
      m.on('moveend',report);report();setReady(true);update();
    });
    m.on('error',e=>{if(!disposed)setError(offline?t('This layer is outside the saved coverage.'):t('Some map tiles are temporarily unavailable.'));});
    const observer=new ResizeObserver(()=>m.resize());observer.observe(container.current);
    return()=>{disposed=true;setReady(false);observer.disconnect();positionMarker.current?.remove();positionMarker.current=null;m.remove();map.current=null;};
  },[manifest,appearance.basemap,appearance.imagery,appearance.geology,appearance.roads,appearance.trails,appearance.pois,offline]);
  useEffect(update,[items,selected,appearance.access,ready]);
  useEffect(()=>{const m=map.current,b=geometryBounds(selected?.geometry??null);if(!m||!b)return;
    if(b[0]===b[2]&&b[1]===b[3])m.flyTo({center:[b[0],b[1]],zoom:Math.max(m.getZoom(),14),duration:700});
    else m.fitBounds([[b[0],b[1]],[b[2],b[3]]],{padding:65,maxZoom:17,duration:700});
  },[selected?.id]);
  const locate=()=>navigator.geolocation.getCurrentPosition(p=>{const m=map.current;if(!m)return;positionMarker.current??=new maplibregl.Marker({color:'#2878cc'});positionMarker.current.setLngLat([p.coords.longitude,p.coords.latitude]).addTo(m);
    m.flyTo({center:[p.coords.longitude,p.coords.latitude],zoom:16});},()=>setError(t('Location is unavailable. Allow location access and try again.')),{enableHighAccuracy:true,timeout:15000});
  return <div className="explorer-map-shell"><div ref={container} className="explorer-map" role="region" aria-label={t('Climbing places map')}/>
    <div className="map-tools"><Popover trigger="click" placement="bottom" content={<Space className="explorer-layer-panel" direction="vertical">
      <Radio.Group value={appearance.basemap} onChange={e=>onAppearance({...appearance,basemap:e.target.value})} options={[{value:'TOPOGRAPHIC',label:t('Topographic')},{value:'PLAIN',label:t('Plain')}]}/>
      {(['imagery','geology','roads','trails','pois','access'] as const).map(key=><Checkbox key={key} checked={appearance[key]} onChange={e=>onAppearance({...appearance,[key]:e.target.checked})}>{t(({imagery:'Imagery',geology:'Geology',roads:'Roads',trails:'Trails',pois:'Points of interest',access:'Parking and approaches'})[key])}</Checkbox>)}
      {manifest?.sources.filter(s=>selectedMapSources(manifest,appearance).includes(s)).map(s=><small key={s.id}>{s.attribution}</small>)}
    </Space>}><Button icon={<Layers size={18}/>}>{t('Layers')}</Button></Popover>
    <Button icon={<LocateFixed size={18}/>} aria-label={t('My location')} onClick={locate}/>
    <Button icon={<Maximize size={18}/>} aria-label={t('Show all places')} onClick={()=>{const boxes=items.map(i=>geometryBounds(i.geometry)).filter(b=>b!==null);if(!boxes.length)return;
      const b=boxes.reduce((a,b)=>[Math.min(a[0]!,b[0]),Math.min(a[1]!,b[1]),Math.max(a[2]!,b[2]),Math.max(a[3]!,b[3])]);map.current?.fitBounds([[b[0]!,b[1]!],[b[2]!,b[3]!]],{padding:60,maxZoom:16});}}/>
    </div>{error?<Alert className="map-message" type="warning" closable onClose={()=>setError('')} message={error}/>:!manifest?<Alert className="map-message" type="info" message={t('Map layers are loading. Places remain available in the list.')}/>:null}
  </div>;
}
