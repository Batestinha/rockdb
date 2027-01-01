import {describe,it,expect} from 'vitest';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {catalogAccess} from '../src/catalog-access.js';
const source='10000000-0000-4000-8000-000000000001',key=(id:string)=>`rockdev:${source}:${id}`;
const item=(id:string,kind:string,details:Record<string,unknown>)=>({id:key(id),source:'ROCKDEV',sourceId:source,subjectId:id,kind,name:id,description:'Description',parentId:null,rootIds:[key('root')],details,provenance:{},
 geometry:kind==='PARKING'?{type:'Point',coordinates:[-9,38]}:{type:'LineString',coordinates:[[-9,38],[-9.01,38.01]]}} as ExplorerItemV1);
describe('catalog access ownership adapter',()=>{
 const parking=item('parking','PARKING',{places:[]}),direct=item('direct','PARKING',{places:['s2']}),unrelated=item('unrelated','PARKING',{places:['s3']}),
 path=item('path','APPROACH',{sectors:['s1','s2'],parkingId:'parking',preferred:true}),records=[parking,direct,unrelated,path];
 it('uses approach endpoints and direct sector links, never shared publication roots',()=>{
  expect(catalogAccess(records,{id:key('s1'),kind:'SECTOR'}).parkings.map(p=>p.id)).toEqual([key('parking')]);
  expect(catalogAccess(records,{id:key('s2'),kind:'SECTOR'}).parkings.map(p=>p.id)).toEqual([key('parking'),key('direct')]);
  expect(catalogAccess(records,{id:key('s3'),kind:'SECTOR'}).lines).toEqual([]);
 });
 it('clears everything at country/container/boulder level and when the panel closes',()=>{
  for(const selection of [null,{id:key('root'),kind:'REGION'},{id:key('s1'),kind:'BOULDER'}])expect(catalogAccess(records,selection)).toEqual({parkings:[],lines:[]});
 });
 it('passes a walk that stops short of its sector to the shared map (core 2.5.1)',()=>{
  const short=item('short','APPROACH',{sectors:['s1'],parkingId:'parking',endsShortMetres:170.4}),plain=item('plain','APPROACH',{sectors:['s1'],parkingId:'parking'});
  const lines=catalogAccess([parking,short,plain],{id:key('s1'),kind:'SECTOR'}).lines;
  expect(lines.find(line=>line.id===key('short'))?.endsShortMetres).toBe(170.4);
  expect(lines.find(line=>line.id===key('plain'))).not.toHaveProperty('endsShortMetres');
 });
 it('gives each walk its start parking\'s name, for "Aproximação desde <parking>" (core 2.8.2)',()=>{
  const unnamed={...item('unnamed','APPROACH',{sectors:['s1'],parkingId:'parking'}),name:'Approach'},lost=item('lost','APPROACH',{sectors:['s1'],parkingId:'gone'});
  const lines=catalogAccess([parking,unnamed,lost],{id:key('s1'),kind:'SECTOR'}).lines;
  expect(lines.find(line=>line.id===key('unnamed'))?.parkingName).toBe('parking');
  expect(lines.find(line=>line.id===key('lost'))).not.toHaveProperty('parkingName');
 });
 it('keeps restricted endpoints selectable without suggesting a start or a preferred walk',()=>{
  const restricted={...path,name:'Approach',details:{...path.details,parkingStartBlocked:true}};
  const access=catalogAccess([parking,restricted],{id:key('parking'),kind:'PARKING'});
  expect(access.parkings.map(p=>p.id)).toEqual([key('parking')]);
  expect(access.lines[0]?.parkingId).toBe(key('parking'));
  expect(access.lines[0]?.preferred).toBe(false);
  expect(access.lines[0]).not.toHaveProperty('parkingName');
 });
 it('passes an unverified approach or parking name to the shared map (core 2.6.1)',()=>{
  const marked=item('marked','APPROACH',{sectors:['s1'],parkingId:'parking',unverifiedName:true}),named={...parking,details:{...parking.details,unverifiedName:true}};
  const access=catalogAccess([named,marked],{id:key('s1'),kind:'SECTOR'});
  expect(access.lines.find(line=>line.id===key('marked'))?.unverifiedName).toBe(true);
  expect(access.parkings.find(p=>p.id===key('parking'))?.unverifiedName).toBe(true);
  expect(catalogAccess([parking,path],{id:key('s1'),kind:'SECTOR'}).lines[0]).not.toHaveProperty('unverifiedName');
 });
 it('retains connector ranges for the shared renderer without changing sector ownership',()=>{
  const connected=item('connected','APPROACH',{sectors:['s1'],parkingId:'parking',connectorRanges:[[0,1]]});
  expect(catalogAccess([parking,connected],{id:key('s1'),kind:'SECTOR'}).lines[0]?.connectorRanges).toEqual([[0,1]]);
  connected.details.connectorRanges=[[0,99]];
  expect(catalogAccess([parking,connected],{id:key('s1'),kind:'SECTOR'}).lines[0]?.connectorRanges).toEqual([]);
 });
 it('uses core parking references directly and keeps each complete approach with one sector',()=>{
  const parking={...item('parking','PARKING',{places:['s1','s2']}),id:'parking',provenance:{owner:'ROCKEXPLORER'}},
   approach={...item('approach','APPROACH',{sectors:['s1'],parkingId:'parking'}),id:'approach',parentId:'s1',provenance:{owner:'ROCKEXPLORER'}};
  expect(catalogAccess([parking,approach],{id:'s1',kind:'SECTOR'}).lines[0]?.parkingId).toBe('parking');
  const other=catalogAccess([parking,approach],{id:'s2',kind:'SECTOR'});
  expect(other.parkings.map(p=>p.id)).toEqual(['parking']);expect(other.lines).toEqual([]);
 });
});
