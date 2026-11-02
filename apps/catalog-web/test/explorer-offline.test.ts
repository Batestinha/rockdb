import {describe,expect,it} from 'vitest';
import {geometryBounds,planTiles} from '@topomare/rockexplorer/map/primitives';
import {downloadBounds,displayedMinimumZoom} from '../src/offline-coverage.js';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
describe('offline coverage',()=>{
  it('downloads trail tiles only where their layers are displayed, preserving coarse basemap coverage',()=>{
    const bounds:[number,number,number,number]=[-9.1,38.43,-9.08,38.45];
    for(const source of [{id:'portugal-outdoor-detail',role:'OUTDOOR_DETAIL',minzoom:0,expected:10},{id:'portugal-trails',role:'TRAIL_OVERLAY',minzoom:0,expected:10},{id:'authority-routes-icnf',role:'AUTHORITY_ROUTES',minzoom:6,expected:10}]){
      const tiles=planTiles(bounds,displayedMinimumZoom(source),12);expect(tiles.length).toBeGreaterThan(0);expect(Math.min(...tiles.map(t=>t.z))).toBe(source.expected);
    }
    expect(planTiles(bounds,displayedMinimumZoom({id:'portugal-vector',role:'BASEMAP',minzoom:0}),12).some(t=>t.z===0)).toBe(true);
  });
  it('bounds the full access geometry and never invents an unlocated position',()=>{expect(geometryBounds(null)).toBeNull();expect(geometryBounds({type:'LineString',coordinates:[[-8,40],[-9,41]]})).toEqual([-9,40,-8,41]);});
  it('builds deterministic bounded tiles and rejects oversized downloads',()=>{expect(planTiles([-8.01,39.99,-8,40],14,14)).toEqual(planTiles([-8.01,39.99,-8,40],14,14));expect(()=>planTiles([-180,-80,180,80],1,20,100)).toThrow('smaller area');expect(planTiles([170,10,-170,20],1,2).length).toBeGreaterThan(0);expect(()=>planTiles([181,10,-20,20],1,2)).toThrow('Invalid');});
  it('covers descendants and access without expanding to a distant ancestor label',()=>{
    const item=(id:string,parentId:string|null,kind:string,x:number,y:number)=>({id,parentId,kind,geometry:{type:'Point',coordinates:[x,y]},extent:null} as ExplorerItemV1);
    const area=item('area','region','AREA',-8,40),child=item('child','area','BOULDER',-8.1,40.1),parking=item('parking',null,'PARKING',-8.2,40.2),region=item('region',null,'REGION',-9,41);
    expect(downloadBounds([region,area,child,parking],area,[])).toEqual([-8.2,40,-8,40.2]);
    expect(downloadBounds([parking],null,[-8.1,39.9,-8,40])).toEqual([-8.2,39.9,-8,40.2]);
  });
});
