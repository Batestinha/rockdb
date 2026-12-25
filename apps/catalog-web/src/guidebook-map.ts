import maplibregl,{type GeoJSONSource,type Map as LibreMap} from 'maplibre-gl';
import {explorerTileProtocol} from '@topomare/rockexplorer/map/tile-presentation';
import {retainDisplayTerrainDecoder} from '@topomare/rockexplorer/map/display-terrain-decoder';
import {installOutdoorImages} from '@topomare/rockexplorer/map/outdoor-map-style';
import {installPoiIcons,MAP_FONT} from '@topomare/rockexplorer/map/map-annotations';
import {updateRasterLayers} from '@topomare/rockexplorer/map/map-raster-layers';
import {applyDisplayHillshade,twoDPresentation} from '@topomare/rockexplorer/map/two-d-presentation';
import {updateContainerFootprints} from '@topomare/rockexplorer/map/container-footprints';
import {attachAccessPresentation,readConnectorRanges} from '@topomare/rockexplorer/map/access-presentation';
import type {GuidebookMapRender} from '@topomare/rockdb-contracts';
import {spreadMarkers} from './guidebook-map-layout.js';
import {explorerRasters,explorerStyle,presentationSources,underlays,defaultAppearance,type MapAppearance,type MapManifest} from './explorer-map-style.js';

maplibregl.addProtocol('rockexplorer-tile',explorerTileProtocol);
retainDisplayTerrainDecoder();

const appearanceFor=(imagery:boolean):MapAppearance=>({...defaultAppearance,imagery,imageryOpacity:1,geology:false,basemap:'TOPOGRAPHIC',pois:false,officialRoutes:false});

function addOverlays(map:LibreMap,spec:GuidebookMapRender){
  updateContainerFootprints(map,spec.footprints.map(f=>({place:{placeId:f.id,parentPlaceId:null,name:f.name,kind:f.kind as 'SECTOR',location:null,labelPoint:null,footprint:f.geometry},active:f.active,interactive:false,faded:f.faded})),spec.colors);
  attachAccessPresentation(map).update({parkings:[],lines:spec.lines.map(line=>({id:line.id,name:line.name,coordinates:line.coordinates,connectorRanges:readConnectorRanges(line.connectorRanges,line.coordinates.length),reconstructedRanges:readConnectorRanges(line.reconstructedRanges,line.coordinates.length),unverifiedRanges:readConnectorRanges(line.unverifiedRanges,line.coordinates.length),preferred:line.preferred,properties:{},ownerSectorIds:[]}))},{interactive:false});
  const collection=(features:GeoJSON.Feature[]):GeoJSON.FeatureCollection=>({type:'FeatureCollection',features});
  const named=spec.markers.filter(m=>m.label),spread=spreadMarkers(named.map(m=>map.project(m.coordinate)),21);
  const leaders:GeoJSON.Feature[]=[],numbered:GeoJSON.Feature[]=[];
  named.forEach((marker,i)=>{const at=map.unproject([spread[i]!.x,spread[i]!.y]),coordinate:[number,number]=[at.lng,at.lat];
    leaders.push({type:'Feature',properties:{},geometry:{type:'LineString',coordinates:[marker.coordinate,coordinate]}});
    numbered.push({type:'Feature',properties:{label:marker.label},geometry:{type:'Point',coordinates:coordinate}});});
  map.addSource('guide-leaders',{type:'geojson',data:collection(leaders)});
  map.addLayer({id:'guide-leaders',type:'line',source:'guide-leaders',paint:{'line-color':'#102a43','line-width':1.2}});
  map.addSource('guide-dots',{type:'geojson',data:collection(spec.markers.filter(m=>!m.label).map(m=>({type:'Feature',properties:{},geometry:{type:'Point',coordinates:m.coordinate}})))});
  map.addLayer({id:'guide-dots',type:'circle',source:'guide-dots',paint:{'circle-radius':3.5,'circle-color':'#102a43','circle-stroke-color':'#fff','circle-stroke-width':1.2}});
  map.addSource('guide-parking',{type:'geojson',data:collection(spec.parkings.map(p=>({type:'Feature',properties:{name:p.name},geometry:{type:'Point',coordinates:p.coordinate}})))});
  map.addLayer({id:'guide-parking',type:'circle',source:'guide-parking',paint:{'circle-radius':10,'circle-color':'#1d4ed8','circle-stroke-color':'#fff','circle-stroke-width':2}});
  map.addLayer({id:'guide-parking-label',type:'symbol',source:'guide-parking',layout:{'text-field':['format','P',{'font-scale':1}],'text-font':[MAP_FONT],'text-size':13,'text-allow-overlap':true,'text-ignore-placement':true},paint:{'text-color':'#fff','text-halo-color':'#fff','text-halo-width':.4}});
  map.addLayer({id:'guide-parking-name',type:'symbol',source:'guide-parking',layout:{'text-field':['get','name'],'text-font':[MAP_FONT],'text-size':11,'text-anchor':'top','text-offset':[0,1.1],'text-max-width':12,'text-allow-overlap':true},paint:{'text-color':'#102a43','text-halo-color':'#fff','text-halo-width':1.6}});
  map.addSource('guide-numbers',{type:'geojson',data:collection(numbered)});
  map.addLayer({id:'guide-numbers',type:'circle',source:'guide-numbers',paint:{'circle-radius':9.5,'circle-color':'#fff','circle-stroke-color':'#102a43','circle-stroke-width':1.6}});
  map.addLayer({id:'guide-number-labels',type:'symbol',source:'guide-numbers',layout:{'text-field':['get','label'],'text-font':[MAP_FONT],'text-size':11,'text-allow-overlap':true,'text-ignore-placement':true},paint:{'text-color':'#102a43','text-halo-color':'#102a43','text-halo-width':.25}});
  (map.getSource('guide-numbers') as GeoJSONSource|undefined)?.setData(collection(numbered));
}
declare global{interface Window{renderGuidebookMap:(spec:GuidebookMapRender)=>Promise<{image:string;imageryFailed:boolean}>}}
window.renderGuidebookMap=async spec=>{
  const element=document.getElementById('map')!,manifest=spec.manifest as MapManifest,appearance=appearanceFor(spec.mapStyle==='IMAGERY');
  element.style.width=spec.width+'px';element.style.height=spec.height+'px';
  const map=new maplibregl.Map({container:element,style:explorerStyle(manifest,appearance),pixelRatio:spec.pixelRatio,canvasContextAttributes:{preserveDrawingBuffer:true},interactive:false,fadeDuration:0,attributionControl:false,
    bounds:spec.bounds,fitBoundsOptions:{padding:spec.padding,maxZoom:18},pitch:0,bearing:0,maxPitch:0});
  let imageryFailed=false;
  map.on('error',event=>{const e=event as unknown as {sourceId?:string};if(spec.mapStyle==='IMAGERY'&&e.sourceId==='rockdev-raster-ortofotos')imageryFailed=true;});
  try{
    await new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('guidebook_map_timeout')),spec.timeoutMs);
      map.once('load',()=>{try{
        installPoiIcons(map);installOutdoorImages(map);
        const sources=presentationSources(manifest);
        updateRasterLayers(map,explorerRasters(manifest),underlays(appearance),true);
        applyDisplayHillshade(map,sources,twoDPresentation(sources,appearance.basemap,underlays(appearance),appearance.trails).hillshadeEnabled);
        addOverlays(map,spec);
        map.once('idle',()=>{clearTimeout(timer);resolve();});map.triggerRepaint();
      }catch(error){clearTimeout(timer);reject(error);}});
    });
    return {image:map.getCanvas().toDataURL(spec.mapStyle==='IMAGERY'?'image/jpeg':'image/png',.88),imageryFailed};
  }finally{map.remove();}
};
