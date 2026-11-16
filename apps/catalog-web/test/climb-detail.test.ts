import {describe,expect,it} from 'vitest';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {climbLineDetails} from '../src/ClimbDetail.js';
import {geographicSelectionGeometry,hierarchyPlaces} from '../src/explorer-hierarchy.js';

describe('climb cards are separate from geographic places',()=>{
 it('keeps line evidence while moving geographic source context out of the climb presentation without changing records',()=>{
  const details={schemaVersion:1,ownership:'ROCK',rockId:'rock',routeId:null,sectorId:'sector',areaId:'area',regionId:'region',
   locationHint:{description:'A region description is not a route position',evidenceIds:['source']},
   omissions:['location','sector','name','photograph','line'].map(element=>({element,reason:'Source did not record this',
    sourceDocumentId:'11111111-1111-4111-8111-111111111111',sourceSha256:'a'.repeat(64),assessmentId:'22222222-2222-4222-8222-222222222222',evidenceSha256:'b'.repeat(64)})),
   drawings:[{photoId:'photo',photoSha256:'a'.repeat(64),points:[{x:.2,y:.9},{x:.4,y:.1}]}]};
  const before=structuredClone(details),shown=climbLineDetails(details);
  expect(shown).not.toHaveProperty('locationHint');
  expect(shown?.omissions.map(o=>o.element)).toEqual(['name','photograph','line']);
  expect(shown?.drawings).toEqual(details.drawings);expect(details).toEqual(before);
 });
 it.each(['PROBLEM','ROUTE','PITCH'])('%s never becomes a geographic marker merely because source data carries coordinates',kind=>{
  const item={id:'climb',name:'Line',kind,parentId:'rock',lifecycle:'DEVELOPMENT_ADVANCED',details:{},geometry:{type:'Point',coordinates:[-9,38]},extent:null} as ExplorerItemV1;
  expect(geographicSelectionGeometry(item)).toBeUndefined();expect(hierarchyPlaces([item])).toEqual([]);
 });
 it('keeps the cliff position available on the physical place',()=>{
  const item={id:'rock',name:'Cliff',kind:'CLIFF',parentId:'sector',lifecycle:'DEVELOPMENT_ADVANCED',details:{},geometry:{type:'Point',coordinates:[-9,38]},extent:null} as ExplorerItemV1;
  expect(geographicSelectionGeometry(item)).toEqual(item.geometry);expect(hierarchyPlaces([item])).toHaveLength(1);
 });
});
