import {useCallback,useMemo,useRef,useState} from 'react';
import {ThematicLayersPanel} from '@topomare/rockexplorer';
import {NativeThematicLayers,type NativeThematicReport} from '@topomare/rockexplorer/map/native-thematic-layers';
import {landOverlayDefinition} from '@topomare/rockexplorer/map/land-overlays';
import {DEFAULT_ROCK_TYPE_SELECTION} from '@topomare/rockexplorer/map/rock-types';
import {thematicStack,type ThematicLayer} from '@topomare/rockexplorer/map/thematic-types';
import type {Map as LibreMap} from 'maplibre-gl';
import {tileUrl,type MapManifest,type MapAppearance} from './ExplorerMap.js';
export function useExplorerLayers(manifest:MapManifest|null,appearance:MapAppearance,onAppearance:(a:MapAppearance)=>void,offline:boolean){
 const renderer=useRef<NativeThematicLayers|undefined>(undefined),[retry,setRetry]=useState(0),[report,setReport]=useState<NativeThematicReport>({statuses:{},categories:{},filteredEmpty:{}});
 const layers=useMemo<ThematicLayer[]>(()=>manifest?.sources.flatMap(s=>s.overlay?[{...s.overlay,id:s.id,title:s.title,displayReleaseId:s.revision,attribution:s.attribution,tiles:tileUrl(s)}]:[]).sort((a,b)=>thematicStack(a.key)-thematicStack(b.key))??[],[manifest]);
 const states=layers.map(l=>({id:l.id,visible:appearance.overlays?.[l.id]?.visible??false,opacity:appearance.overlays?.[l.id]?.opacity??(l.key==='geology.rock-types'?.65:l.key.startsWith('land.')?.45:.18)}));
 const categories=(layer:ThematicLayer)=>appearance.overlays?.[layer.id]?.categories??Object.keys(landOverlayDefinition(layer.key)?.colors??{});
 const native=layers.filter(l=>states.find(s=>s.id===l.id)?.visible).map(layer=>({layer,state:states.find(s=>s.id===layer.id)!,categories:categories(layer),rockTypes:appearance.rockTypes??DEFAULT_ROCK_TYPE_SELECTION}));
 const attach=useCallback((map:LibreMap)=>{const instance=new NativeThematicLayers(map,window.location.origin,layer=>layer.tiles!);renderer.current=instance;return()=>{instance.dispose();renderer.current=undefined;};},[]);
 const panel=<ThematicLayersPanel online={!offline} canAdmin={false} model={{layers,states,statuses:report.statuses,filteredEmpty:report.filteredEmpty,limited:false,
   rockTypes:{selection:appearance.rockTypes??DEFAULT_ROCK_TYPE_SELECTION,setSelection:rockTypes=>onAppearance({...appearance,rockTypes})},
   categories,availableCategories:layer=>new Set(report.categories[layer.id]??[]),retry:()=>setRetry(v=>v+1),
   change:state=>{const layer=layers.find(l=>l.id===state.id)!;const overlays={...appearance.overlays,[state.id]:{...appearance.overlays?.[state.id],...state}};
     if(state.visible&&layer.key.startsWith('icnf.'))for(const other of layers.filter(l=>l.key.startsWith('icnf.')&&(l.key==='icnf.composite')!==(layer.key==='icnf.composite')))overlays[other.id]={...overlays[other.id],visible:false,opacity:overlays[other.id]?.opacity??.18};
     onAppearance({...appearance,overlays});},
   setCategories:(layer,values)=>onAppearance({...appearance,overlays:{...appearance.overlays,[layer.id]:{...states.find(s=>s.id===layer.id)!,categories:values}}}),
 }}/>; 
 return {attach,frame:()=>renderer.current?.update(native,retry,setReport),panel,retry};
}
