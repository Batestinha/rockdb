import {describe,it,expect} from 'vitest';
import {LogbookEntryInputSchema,logbookPayload,gradeRank} from '../src/logbook.js';
describe('roped logbook semantics',()=>{
 const base={climbId:'route',kind:'ASCENT',style:'REDPOINT',climbedOn:'2026-11-01'};
 it('keeps old offline operation hashes stable',()=>{
  const parsed=LogbookEntryInputSchema.parse(base),{completion,role,pitches,countPrivateQualityVote,...legacy}=parsed;
  expect(logbookPayload(parsed)).toEqual(legacy);
 });
 it('keeps partial outings out of grade votes and complete ascent claims',()=>{
  expect(LogbookEntryInputSchema.parse({...base,completion:'PARTIAL',role:'ALTERNATING',pitches:[{pitchId:'p1',role:'LEAD',completed:true}]})).toMatchObject({completion:'PARTIAL',role:'ALTERNATING'});
  for(const vote of [{suggestedGrade:'6b'},{gradeFeel:'HARD'},{countPrivateVote:true}])expect(LogbookEntryInputSchema.safeParse({...base,completion:'PARTIAL',...vote}).success).toBe(false);
  expect(LogbookEntryInputSchema.safeParse({...base,pitches:[{pitchId:'p1',role:'FOLLOW',completed:false}]}).success).toBe(false);
  expect(LogbookEntryInputSchema.safeParse({...base,pitches:[{pitchId:'p1',role:'LEAD',completed:true},{pitchId:'p1',role:'FOLLOW',completed:true}]}).success).toBe(false);
 });
 it('uses the lower bound without changing the displayed French range',()=>{
  expect(gradeRank('6b/6c','FRENCH')).toBe(gradeRank('6b','FRENCH'));
  expect(gradeRank('6b/6c','FRENCH')).toBeLessThan(gradeRank('6b+','FRENCH')!);
 });
});
