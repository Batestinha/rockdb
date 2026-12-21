import "../../../src/ui.css";
import { AppearanceProvider } from "@topomare/ui";
import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';

import {ExplorerProvider,ExplorerWorkspace} from '@topomare/rockexplorer';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {ExplorerMap,readAppearance,type MapManifest} from '../../../src/ExplorerMap.js';
import {publishPreferences} from '../../../src/workspace-preferences.js';
import {t} from '../../../src/i18n.js';
import '../../../src/styles.css';
const language=new URLSearchParams(location.search).get('language')==='pt'?'pt':'en';
publishPreferences({language,theme:'dark'});
const items=[['early','DEVELOPMENT_STARTED','BOULDER'],['advanced','DEVELOPMENT_ADVANCED','CLIFF'],['gym','DEVELOPMENT_STARTED','CLIMBING_FACILITY']].map(([id,lifecycle,kind],i)=>({
  id,name:id,parentId:null,lifecycle,kind,details:{},geometry:{type:'Point',coordinates:[-9+(i-1)*.00015,38]},extent:null,
} as ExplorerItemV1));
const manifest:MapManifest={schemaVersion:1,contract:'topomare.maps-2d-provider.v1',revision:1,sources:[]};
function Fixture(){
  const [appearance,setAppearance]=useState(()=>({...readAppearance(),basemap:'PLAIN' as const,imagery:false,geology:false,roads:false,trails:false,rockdevTrails:false,pois:false}));
  useEffect(()=>localStorage.setItem('rockdb-map-presentation-v1',JSON.stringify(appearance)),[appearance]);
  return <ExplorerProvider t={t} locale={language==='pt'?'pt-PT':'en-GB'}><div className="rockdb-app"><ExplorerWorkspace view="map" onView={()=>{}} query="" onQuery={()=>{}} onRefresh={()=>{}} filtersOpen={false} onFilters={()=>{}} list={null} map={<ExplorerMap items={items} manifest={manifest} selected={null}
    appearance={appearance} onAppearance={setAppearance} initialCamera={{lng:-9,lat:38,zoom:18}} offline
    onSelect={()=>{}} onBounds={()=>{}} onCamera={()=>{}} onInspectOpen={()=>{}}/>}/></div></ExplorerProvider>;
}
document.body.style.margin='0';
createRoot(document.getElementById('root')!).render(<AppearanceProvider app="fixture" theme={"dark"}><Fixture/></AppearanceProvider>);
