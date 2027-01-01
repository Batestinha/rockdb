import {expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {hierarchyPlaces,borderMembers} from '../src/explorer-hierarchy.js';
import {hierarchyContext,containerFootprintGeoJson} from '@topomare/rockexplorer/map/container-footprints';
import {groupBorderIndex,withGroupExtents,shownGroupBorders} from '@topomare/rockexplorer/map/group-borders';

const ring=[[-9.1,38.4],[-9,38.4],[-9,38.5],[-9.1,38.4]];
const item=(id:string,parentId:string|null,kind:string,extent:unknown,geometry:unknown={type:'Point',coordinates:[-9.05,38.45]},details:Record<string,unknown>={},lifecycle='DEVELOPMENT_ADVANCED')=>
  ({id,parentId,kind,name:id,lifecycle,geometry,extent,details} as unknown as ExplorerItemV1);
const inside=(shape:GeoJSON.Polygon|GeoJSON.MultiPolygon|undefined,[x,y]:[number,number])=>!!shape&&(shape.type==='Polygon'?[shape.coordinates]:shape.coordinates).some(([outer])=>{
  let hit=false;for(let i=0,j=outer!.length-1;i<outer!.length;j=i++){const [xi,yi]=outer![i] as [number,number],[xj,yj]=outer![j] as [number,number];if((yi>y)!==(yj>y)&&x<(xj-xi)*(y-yi)/(yj-yi)+xi)hit=!hit;}return hit;});

it('never draws a stored outline of a region, an area or a sector; a search area keeps its own',()=>{
  const places=hierarchyPlaces([item('region',null,'REGION',{type:'MultiPolygon',coordinates:[[ring]]}),
    item('area','region','AREA',{type:'Polygon',coordinates:[ring]}),item('sector','area','SECTOR',{type:'MultiPolygon',coordinates:[[ring]]}),
    item('search',null,'SEARCH_AREA',{type:'Polygon',coordinates:[ring]})]);
  expect(places.filter(p=>p.footprint).map(p=>p.placeId)).toEqual(['search']);
  const eligible=new Set(places.map(p=>p.placeId));
  expect(containerFootprintGeoJson(hierarchyContext(places,undefined,eligible).footprints).features).toEqual([]);
  // The opening rules still choose the branch; there is simply no stored shape to draw for it.
  const opened=hierarchyContext(places,'sector',eligible);
  expect(opened.footprints.map(f=>f.place.placeId)).toEqual(['region','area','sector']);
  expect(containerFootprintGeoJson(opened.footprints).features).toEqual([]);
  expect(containerFootprintGeoJson(hierarchyContext(places,'search',eligible).footprints).features.map(f=>f.id)).toEqual(['search']);
});

it('borders a sector by its placed rocks, an area by its sectors and a region by its areas',()=>{
  const rock=(id:string,parent:string,x:number,y:number,details={},lifecycle?:string)=>item(id,parent,'BOULDER',null,{type:'Point',coordinates:[x,y]},details,lifecycle);
  const items=[item('region',null,'REGION',null,null),item('area','region','AREA',{type:'Polygon',coordinates:[ring]},null),
    item('sector','area','SECTOR',null,{type:'Point',coordinates:[-9.5,38.9]}),item('other','area','SECTOR',null,null),item('empty','area','SECTOR',null,null),
    rock('b1','sector',-9.05,38.45),rock('b2','sector',-9.0495,38.4502),rock('b3','sector',-9.0492,38.4497,{certainty:'ESTIMATED'}),
    // Not members: a rock whose position is unknown, an archived rock, a rock with no geometry.
    rock('unknown','sector',-9.03,38.47,{certainty:'UNKNOWN'}),rock('gone','sector',-9.02,38.48,{},'ARCHIVED'),item('unplaced','sector','BOULDER',null,null),
    item('cliff','other','CLIFF',null,{type:'LineString',coordinates:[[-9.04,38.452],[-9.039,38.4525]]}),
    item('climb','b1','PROBLEM',null,{type:'Point',coordinates:[-9.2,38.2]})];
  const members=borderMembers(items);
  expect(members.map(m=>m.placeId)).not.toContain('gone');expect(members.map(m=>m.placeId)).not.toContain('climb');
  const index=groupBorderIndex(members);
  expect([index.placed('sector'),index.placed('other'),index.placed('empty'),index.placed('area'),index.placed('region')]).toEqual([3,1,0,4,4]);
  expect(inside(index.border('sector'),[-9.0497,38.45])).toBe(true);
  // The sector's own stored point, an unknown position and an archived rock do not pull the border.
  for(const away of [[-9.5,38.9],[-9.03,38.47],[-9.02,38.48]] as [number,number][])expect(inside(index.border('sector'),away)).toBe(false);
  expect(index.border('empty')).toBeUndefined();
  expect(inside(index.border('other'),[-9.0395,38.45225])).toBe(true);
  // The area is the ground of its two sectors and between them, not its stored triangle; the region wraps the area.
  expect(inside(index.border('area'),[-9.045,38.451])).toBe(true);expect(inside(index.border('area'),[-9.02,38.41])).toBe(false);
  expect(inside(index.border('region'),[-9.045,38.451])).toBe(true);expect(inside(index.border('region'),[-9.02,38.41])).toBe(false);
  // On the map: the chosen sector's border is the active one, and a group with nothing placed shows none.
  const places=withGroupExtents(hierarchyPlaces(items),index),eligible=new Set(places.map(p=>p.placeId));
  const context=hierarchyContext(places,'sector',eligible,17),shown=shownGroupBorders(context.footprints,index,Boolean(context.expansion));
  expect(shown.map(b=>[b.placeId,b.kind,b.active])).toEqual([['region','REGION',false],['area','AREA',false],['sector','SECTOR',true],['other','SECTOR',false]]);
  const features=containerFootprintGeoJson([],undefined,shown).features;
  expect(features.every(f=>f.properties!.wash===true&&f.properties!.width===undefined)).toBe(true);
  const tint=(id:string)=>features.find(f=>f.properties!.placeId===id)!.properties!.tint as number;
  // The chosen sector is the stronger one; the others step back while it is open.
  expect(tint('sector')).toBeGreaterThan(tint('other'));expect(tint('area')).toBeLessThan(.19);
  // Browsing by zoom, with nothing chosen, no group is stronger than another of its level.
  const browsing=containerFootprintGeoJson([],undefined,shownGroupBorders(hierarchyContext(places,undefined,eligible,19).footprints,index,false)).features;
  expect(new Set(browsing.filter(f=>f.properties!.kind==='SECTOR').map(f=>f.properties!.tint))).toEqual(new Set([.25]));
});

// Live 2027-01-01: a click on a region moved the camera to where the region's border fits, while the markers measured
// the region by the owner's smaller box, so the chosen region stayed shut (Rockexplorer test/group-borders.test.ts,
// "choosing a group on the map"). Markers, camera and tints read one set of places.
it('measures a group by its members for the markers and the camera, as for the tint',()=>{
  const map=readFileSync(new URL('../src/ExplorerMap.tsx',import.meta.url),'utf8');
  expect(map).toContain('const drawn=hierarchyPlaces(items),places=(borders?withGroupExtents(drawn,borders):drawn)');
  expect(map.match(/explorerFeatures\(shownItems,[^;]*administrative,borderIndex\)/g)).toHaveLength(2);
  expect(map).toContain('const place=places.find(place=>place.placeId===selected.id)??hierarchyPlaces([selected])[0],own=place?placeSelection(place):undefined');
  // A group that is framed and opened by its members needs no pin of its own among them.
  const items=[item('region',null,'REGION',null,{type:'Point',coordinates:[-9.3,38.6]}),item('area','region','AREA',null,null),item('sector','area','SECTOR',null,null),
    item('b1','sector','BOULDER',null,{type:'Point',coordinates:[-9.05,38.45]}),item('b2','sector','BOULDER',null,{type:'Point',coordinates:[-9.0495,38.4502]})];
  const places=withGroupExtents(hierarchyPlaces(items),groupBorderIndex(borderMembers(items)));
  expect(places.filter(p=>(p as {bordered?:boolean}).bordered).map(p=>p.placeId)).toEqual(['region','area','sector']);
});

