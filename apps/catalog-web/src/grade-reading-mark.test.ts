import {describe,it,expect} from 'vitest';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {gradeFacts,visibleGradeMark} from './ClimbCommunity.js';
const mark={field:'grade',reason:'DOUBTFUL',sourceIds:['source'],since:'2026-12-05T00:00:00Z',note:'Historical sheet differs'};
const item=(details:Record<string,unknown>):ExplorerItemV1=>({id:'route',kind:'ROUTE',parentId:'cliff',name:'Route',description:'',source:'ROCKEXPLORER',
sourceId:'source',subjectId:'subject',context:false,geometry:null,extent:null,revision:1,updatedAt:'2026-12-05T00:00:00Z',details,rootIds:[],media:[],provenance:{owner:'ROCKEXPLORER'}});
describe('source marks through community-grade text',()=>{
 it('shows the exact source grade mark when the shown value is provisional source evidence',()=>{
  expect(visibleGradeMark(gradeFacts(item({gradeValue:'6c',verification:{unverified:[mark]}})))).toEqual(mark);
  const corrected={record:{grade:{system:'French',value:'6b'}}} as unknown as NonNullable<ExplorerItemV1['view']>;
  expect(visibleGradeMark(gradeFacts({...item({gradeValue:'6b',verification:{unverified:[mark]}}),view:corrected}))).toBeUndefined();
 });
 it('retains an independent consensus source baseline mark but does not invent a mark for a hidden baseline',()=>{
  expect(visibleGradeMark(gradeFacts(item({gradeValue:'6b',gradeSource:'CONSENSUS',officialGradeValue:'6c',verification:{unverified:[mark]}})))).toEqual(mark);
  expect(visibleGradeMark(gradeFacts(item({gradeValue:'6b',gradeSource:'CONSENSUS',verification:{unverified:[mark]}})))).toBeUndefined();
  expect(visibleGradeMark(gradeFacts(item({gradeValue:'6b'})))).toBeUndefined();
 });
});
