import {describe,expect,it} from 'vitest';
import {geometryBounds,planTiles} from '@topomare/maps-2d';
import {downloadBounds} from '../src/offline-coverage.js';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
describe('offline coverage',()=>{
  it('bounds the full access geometry and never invents an unlocated position',()=>{expect(geometryBounds(null)).toBeNull();expect(geometryBounds({type:'LineString',coordinates:[[-8,40],[-9,41]]})).toEqual([-9,40,-8,41]);});
  it('builds deterministic bounded tiles and rejects oversized downloads',()=>{expect(planTiles([-8.01,39.99,-8,40],14,14)).toEqual(planTiles([-8.01,39.99,-8,40],14,14));expect(()=>planTiles([-180,-80,180,80],1,20,100)).toThrow('smaller area');expect(()=>planTiles([20,10,-20,20],1,2)).toThrow('Invalid');});
  it('covers descendants and access without expanding to a distant ancestor label',()=>{
    const item=(id:string,parentId:string|null,kind:string,x:number,y:number)=>({id,parentId,kind,geometry:{type:'Point',coordinates:[x,y]},extent:null} as ExplorerItemV1);
    const area=item('area','region','AREA',-8,40),child=item('child','area','BOULDER',-8.1,40.1),parking=item('parking',null,'PARKING',-8.2,40.2),region=item('region',null,'REGION',-9,41);
    expect(downloadBounds([region,area,child,parking],area,[])).toEqual([-8.2,40,-8,40.2]);
    expect(downloadBounds([parking],null,[-8.1,39.9,-8,40])).toEqual([-8.2,39.9,-8,40.2]);
  });
});
