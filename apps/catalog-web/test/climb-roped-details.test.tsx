import {renderToStaticMarkup} from 'react-dom/server';
import {describe,expect,it} from 'vitest';
import {emptyRopedClimb,emptyRouteStructure} from '@topomare/rockexplorer/climbing/roped-model';
import {ClimbRopedDetails} from '../src/ClimbRopedDetails.js';

describe('route line details',()=>{
 it('keeps protection and equipment without inventing an incomplete pitch collection',()=>{
  const html=renderToStaticMarkup(<ClimbRopedDetails item={{id:'line',kind:'ROUTE',name:'Source route',details:{
   roped:{...emptyRopedClimb(),protectionStyle:'TRAD',gearNotes:'Synthetic source gear'},route:emptyRouteStructure()}}}/>);
  expect(html).toContain('Synthetic source gear');expect(html).toContain('Traditional');
  expect(html).not.toContain('Pitches');expect(html).not.toContain('Pitch sequence incomplete');
 });
 it('keeps an explicit pitch sequence available as climb information',()=>{
  const html=renderToStaticMarkup(<ClimbRopedDetails item={{id:'line',kind:'ROUTE',name:'Route',details:{
   route:{...emptyRouteStructure(),pitchIds:['first','second'],statedPitchCount:2,pitchSequenceComplete:true}}}}
   related={[{id:'first',kind:'PITCH',name:'First pitch',details:{}},{id:'second',kind:'PITCH',name:'Second pitch',details:{}}]} onSelect={()=>{}}/>);
  expect(html).toContain('First pitch');expect(html).toContain('Second pitch');expect(html).toContain('Pitches');
 });
});
