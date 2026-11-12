import {describe,it,expect} from 'vitest';
import {ClimbingExplorerIndex,matchesClimbingFilters} from '@topomare/rockexplorer/climbing/explorer';
import {emptyFacility} from '@topomare/rockexplorer/climbing/facility';
import {facilityCreationRecord} from '@topomare/rockexplorer/climbing/facility-command';
import {ExplorerQueryV1Schema,ExplorerPageV1Schema} from '@topomare/rockdb-contracts';
import {hierarchyPlaces} from '../src/explorer-hierarchy.js';
import {placeArtwork} from '@topomare/rockexplorer/map/place-artwork';

describe('public gym viewer and saved map',()=>{
 it('retains board metadata and shares online filters and icons in a saved snapshot',()=>{
  const record={...facilityCreationRecord('trama','Trama Plural'),visibility:'PUBLIC' as const,
   spatial:{point:{type:'Point' as const,coordinates:[-9.131015,38.7394837] as [number,number]},footprint:null,precision:'APPROXIMATE' as const,horizontalUncertaintyMetres:30,evidenceIds:[]},
   facility:{...emptyFacility(),status:'OPEN' as const,access:'PUBLIC' as const,bouldering:true,lead:false,topRope:false,autoBelay:false,boards:['KILTER','TENSION_2'] as Array<'KILTER'|'TENSION_2'>}};
  const index=new ClimbingExplorerIndex([{record,updatedAt:'2026-11-12T00:00:00Z'}],new Map(),'one');
  const query=ExplorerQueryV1Schema.parse({kind:'CLIMBING_FACILITY',facilityBoard:'TENSION_2',facilityClimbing:'BOARDS'});
  const page=ExplorerPageV1Schema.parse({...index.page(query),contract:'rockdb.explorer-page.v1'});
  expect(page.items).toHaveLength(1);
  const saved=JSON.parse(JSON.stringify(page.items));
  expect(saved.filter((item:typeof page.items[number])=>matchesClimbingFilters(item,query))).toHaveLength(1);
  expect(saved.filter((item:typeof page.items[number])=>matchesClimbingFilters(item,{facilityClimbing:'ROPED'}))).toHaveLength(0);
  const place=hierarchyPlaces(saved)[0]!;expect(place.placeId).toBe('trama');expect(place.facility).toEqual(record.facility);
  expect(placeArtwork(place)).toBe('GYM_BOULDERING');
 });
});
