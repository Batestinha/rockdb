import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {GeographyProfileSchema,geographyContains,splitGeographicBounds} from '../src/geography.js';
const area={type:'MultiPolygon' as const,coordinates:[[[[10,10],[20,10],[20,20],[10,20],[10,10]],[[12,12],[14,12],[14,14],[12,14],[12,12]]]]};
describe('versioned geography profiles',()=>{
 it('includes boundaries, excludes holes and rejects invalid points',()=>{
  expect(geographyContains(area,[10,10])).toBe(true);expect(geographyContains(area,[11,11])).toBe(true);
  expect(geographyContains(area,[13,13])).toBe(false);expect(geographyContains(area,[12,13])).toBe(true);
  expect(geographyContains(area,[-170,15])).toBe(false);expect(geographyContains('WORLD',[180,90])).toBe(true);
  expect(geographyContains('WORLD',[181,0])).toBe(false);expect(geographyContains('WORLD',[0,NaN])).toBe(false);
 });
 it('handles dateline polygons without including Greenwich',()=>{
  const dateline={type:'MultiPolygon' as const,coordinates:[[[[170,-10],[-170,-10],[-170,10],[170,10],[170,-10]]]]};
  for(const lng of [175,-175,180,-180])expect(geographyContains(dateline,[lng,0])).toBe(true);
  expect(geographyContains(dateline,[0,0])).toBe(false);
  expect(splitGeographicBounds([170,-10,-170,10])).toEqual([[170,-10,180,10],[-180,-10,-170,10]]);
 });
 it('uses Portugal or an unrelated workspace solely from configuration',()=>{
  const load=(name:string)=>GeographyProfileSchema.parse(JSON.parse(readFileSync(new URL('../../../ops/geography/'+name+'.json',import.meta.url),'utf8')));
  const portugal=load('portugal'),spain=load('fixture-spain');
  expect(geographyContains(portugal.workingArea,[-9.14,38.72])).toBe(true);
  expect(geographyContains(portugal.workingArea,[-3.5,39.5])).toBe(false);
  expect(geographyContains(spain.workingArea,[-3.5,39.5])).toBe(true);
  expect(geographyContains(spain.workingArea,[-9.14,38.72])).toBe(false);
  expect(()=>GeographyProfileSchema.parse({...spain,maps:[{file:'../secret'}]})).toThrow();
 });
});
