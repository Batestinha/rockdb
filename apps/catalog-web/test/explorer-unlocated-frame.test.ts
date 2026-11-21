import {describe,expect,it} from 'vitest';
import {ancestorFrames,framesItself} from '../src/explorer-hierarchy.js';

type Item=Parameters<typeof ancestorFrames>[0];
const item=(kind:string,over:Partial<Record<string,unknown>>={}):Item=>({id:kind.toLowerCase(),parentId:null,kind,name:kind,geometry:null,extent:null,
  details:{},lifecycle:'DEVELOPMENT_STARTED',...over}) as never;
const point={type:'Point',coordinates:[-8.12,40.69]};
const outline={type:'Polygon',coordinates:[[[-8.13,40.68],[-8.11,40.68],[-8.11,40.70],[-8.13,40.70],[-8.13,40.68]]]};

// Core 2.9.0 "Por localizar" (e7 for the user, 2026-11-21): a record nothing places opens on its nearest LOCATED ancestor's
// real extent, never at world zoom and never with a pin.
describe('framing a record nothing places on the map',()=>{
  it('frames a climb by its rock, as since 2.8.2, and passes routes and pitches through',()=>{
    expect(ancestorFrames(item('BOULDER',{geometry:point}))).toBe(true);
    expect(ancestorFrames(item('CLIFF',{extent:outline}))).toBe(true);
    expect(ancestorFrames(item('BOULDER'))).toBe(false);
    expect(ancestorFrames(item('ROUTE',{geometry:point}))).toBe(false);
    expect(ancestorFrames(item('BOULDER',{geometry:point,lifecycle:'ARCHIVED'}))).toBe(false);
  });
  it('frames by a container outline, opening box or non-sketch point; a sketch or missing point never counts as located',()=>{
    expect(ancestorFrames(item('SECTOR',{extent:outline}))).toBe(true);
    expect(ancestorFrames(item('AREA',{details:{openingBounds:[[-8.2,40.6],[-8.0,40.8]]}}))).toBe(true);
    expect(ancestorFrames(item('AREA',{geometry:point}))).toBe(true);
    expect(ancestorFrames(item('SECTOR',{geometry:point,details:{sketch:true}}))).toBe(false);
    expect(ancestorFrames(item('SECTOR'))).toBe(false);
    expect(ancestorFrames(item('PARKING',{geometry:point}))).toBe(false);
  });
  it('lets a record that frames itself keep its own camera',()=>{
    expect(framesItself(item('BOULDER',{geometry:point}))).toBe(true);
    expect(framesItself(item('SECTOR',{details:{openingBounds:[[-8.2,40.6],[-8.0,40.8]]}}))).toBe(true);
    // Bosque Encantado (11-21): a sector with no point, outline or placed descendant.
    expect(framesItself(item('SECTOR'))).toBe(false);
    expect(framesItself(item('PROBLEM'))).toBe(false);
  });
});
