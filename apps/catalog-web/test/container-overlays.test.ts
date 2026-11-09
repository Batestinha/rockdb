import {expect,it} from 'vitest';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {hierarchyPlaces} from '../src/explorer-hierarchy.js';
import {hierarchyContext,containerFootprintGeoJson} from '@topomare/rockexplorer/map/container-footprints';

it('keeps polygon and multipolygon container extents in the shared selection hierarchy',()=>{
  const ring=[[-9.1,38.4],[-9,38.4],[-9,38.5],[-9.1,38.4]];
  const item=(id:string,parentId:string|null,kind:string,extent:unknown)=>({id,parentId,kind,name:id,lifecycle:'DEVELOPMENT_ADVANCED',geometry:{type:'Point',coordinates:[-9.05,38.45]},extent,details:{}} as unknown as ExplorerItemV1);
  const places=hierarchyPlaces([item('region',null,'REGION',{type:'MultiPolygon',coordinates:[[ring]]}),
    item('area','region','AREA',{type:'Polygon',coordinates:[ring]}),item('sector','area','SECTOR',{type:'MultiPolygon',coordinates:[[ring]]}),
    item('search',null,'SEARCH_AREA',{type:'Polygon',coordinates:[ring]})]);
  const eligible=new Set(places.map(p=>p.placeId));
  expect(containerFootprintGeoJson(hierarchyContext(places,undefined,eligible).footprints).features).toEqual([]);
  const opened=containerFootprintGeoJson(hierarchyContext(places,'sector',eligible).footprints);
  expect(opened.features.map(f=>f.id)).toEqual(['region','area','sector']);
  expect(opened.features.at(-1)?.geometry.type).toBe('MultiPolygon');
  expect(opened.features.at(-1)?.properties?.active).toBe(true);
  expect(containerFootprintGeoJson(hierarchyContext(places,'search',eligible).footprints).features.map(f=>f.id)).toContain('search');
});
