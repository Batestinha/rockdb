import {describe,it,expect} from 'vitest';
import {ClimbingExplorerItemSchema} from '@topomare/rockexplorer/climbing/explorer';
import {RecordViewV2Schema} from '@topomare/rockexplorer/climbing/record-view';
import {VerificationEntrySchema} from '@topomare/rockexplorer/climbing/unverified';
import {gradeFacts,visibleGradeMark} from './ClimbCommunity.js';
const mark=VerificationEntrySchema.parse({field:'grade',reason:'DOUBTFUL',sourceIds:['source'],since:'2026-12-05T00:00:00Z',note:'Historical sheet differs'});
const item=(details:Record<string,unknown>)=>ClimbingExplorerItemSchema.parse({id:'route',kind:'ROUTE',parentId:'cliff',name:'Route',description:'',source:'ROCKEXPLORER',
sourceId:'source',subjectId:'subject',context:false,geometry:null,extent:null,revision:1,updatedAt:'2026-12-05T00:00:00Z',details,rootIds:[],media:[],
lifecycle:'DEVELOPMENT_ADVANCED',path:[],hasChildren:false,hasProblems:false,provenance:{owner:'ROCKEXPLORER'}});
// A legitimate full owner view after human correction wins over the retained
// browse projection, whose flat details can still carry an older mark.
const corrected=RecordViewV2Schema.parse({contract:'rocksuite.record-view.v2',record:{
  id:'route',kind:'ROUTE',name:'Route',parentId:'cliff',description:'',revision:1,visibility:'PUBLIC',
  stage:'DEVELOPMENT_ADVANCED',generated:false,spatial:{point:null,footprint:null,horizontalUncertaintyMetres:null,precision:'UNKNOWN',evidenceIds:[]},
  grade:{system:'French',value:'6b'},characteristics:[],sources:[{sourceId:'source',subjectId:'subject'}],media:[],establishment:[],
  sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null},
  ancestors:[],media:[],counts:{climbs:0,routes:0,problems:0,pitches:0},credits:[],children:[],access:[],
  capabilities:{editFactsIn:'ROCKDEV',voteIn:'ROCKDB',editStartingGrade:true,editQuality:false},unresolvedSourceFields:[],possibleDuplicates:[]});
describe('source marks through community-grade text',()=>{
 it('shows the exact source grade mark when the shown value is provisional source evidence',()=>{
  expect(visibleGradeMark(gradeFacts(item({gradeValue:'6c',verification:{unverified:[mark]}})))).toEqual(mark);
  expect(visibleGradeMark(gradeFacts(ClimbingExplorerItemSchema.parse({...item({gradeValue:'6b',verification:{unverified:[mark]}}),view:corrected})))).toBeUndefined();
 });
 it('retains an independent consensus source baseline mark but does not invent a mark for a hidden baseline',()=>{
  expect(visibleGradeMark(gradeFacts(item({gradeValue:'6b',gradeSource:'CONSENSUS',officialGradeValue:'6c',verification:{unverified:[mark]}})))).toEqual(mark);
  expect(visibleGradeMark(gradeFacts(item({gradeValue:'6b',gradeSource:'CONSENSUS',verification:{unverified:[mark]}})))).toBeUndefined();
  expect(visibleGradeMark(gradeFacts(item({gradeValue:'6b'})))).toBeUndefined();
 });
});
