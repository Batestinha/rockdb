import {describe,it,expect} from 'vitest';
import {spreadMarkers} from '../src/guidebook-map-layout.js';
describe('printed map markers',()=>{
 it('leaves separated markers in place',()=>{const points=[{x:0,y:0},{x:50,y:0}];expect(spreadMarkers(points,21)).toEqual(points);});
 it('moves crowded and identical markers apart until they stop touching',()=>{
  const out=spreadMarkers([{x:100,y:100},{x:100,y:100},{x:105,y:102},{x:98,y:110}],21);
  for(let i=0;i<out.length;i++)for(let j=i+1;j<out.length;j++)expect(Math.hypot(out[i]!.x-out[j]!.x,out[i]!.y-out[j]!.y)).toBeGreaterThanOrEqual(20.9);
 });
});
