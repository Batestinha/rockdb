import {describe,expect,it} from 'vitest';
import {consensusMedian,nextConsensusState,gradeRank,gradeScaleOf,LogbookEntryInputSchema,type ConsensusState} from '../src/index.js';

const none:ConsensusState={displayedRank:null,source:'NONE',pendingRank:null,pendingSince:null,pendingVotes:null};
const day=86_400_000;
describe('community grade consensus',()=>{
  it('takes the median and breaks even splits toward the official grade',()=>{
    expect(consensusMedian([10,11,12],null)).toBe(11);
    expect(consensusMedian([10,10,12,12],11)).toBe(10);
    expect(consensusMedian([10,10,12,12],12)).toBe(12);
    expect(consensusMedian([10,12],null)).toBe(10);
    expect(consensusMedian([],5)).toBeNull();
  });
  it('keeps the official grade below five votes and adopts the consensus on the fifth',()=>{
    const now=new Date('2026-11-01T00:00:00Z');
    expect(nextConsensusState({votes:[12,12,12,12],officialRank:10,locked:false,previous:none,now})).toMatchObject({displayedRank:10,source:'OFFICIAL'});
    expect(nextConsensusState({votes:[12,12,12,12,10],officialRank:10,locked:false,previous:none,now})).toMatchObject({displayedRank:12,source:'CONSENSUS'});
    expect(nextConsensusState({votes:[1,2,3],officialRank:null,locked:false,previous:none,now})).toMatchObject({displayedRank:null,source:'NONE'});
  });
  it('changes a consensus only after two more votes and seven days',()=>{
    const t0=new Date('2026-11-01T00:00:00Z');
    let s:ConsensusState={displayedRank:12,source:'CONSENSUS',pendingRank:null,pendingSince:null,pendingVotes:null};
    s=nextConsensusState({votes:[13,13,13,12,12,13],officialRank:10,locked:false,previous:s,now:t0});
    expect(s).toMatchObject({displayedRank:12,pendingRank:13,pendingVotes:6});
    s=nextConsensusState({votes:[13,13,13,12,12,13,13,13],officialRank:10,locked:false,previous:s,now:new Date(t0.getTime()+day)});
    expect(s.displayedRank).toBe(12);
    s=nextConsensusState({votes:[13,13,13,12,12,13,13],officialRank:10,locked:false,previous:s,now:new Date(t0.getTime()+8*day)});
    expect(s.displayedRank).toBe(12);
    s=nextConsensusState({votes:[13,13,13,12,12,13,13,13],officialRank:10,locked:false,previous:s,now:new Date(t0.getTime()+8*day)});
    expect(s).toMatchObject({displayedRank:13,source:'CONSENSUS',pendingRank:null});
  });
  it('drops a pending change when the median returns',()=>{
    const s=nextConsensusState({votes:[12,12,12,12,12],officialRank:10,locked:false,now:new Date(),
      previous:{displayedRank:12,source:'CONSENSUS',pendingRank:13,pendingSince:new Date(0),pendingVotes:5}});
    expect(s).toMatchObject({displayedRank:12,pendingRank:null});
  });
  it('locks override votes',()=>{
    expect(nextConsensusState({votes:[20,20,20,20,20],officialRank:10,locked:true,lockedRank:11,previous:none,now:new Date()})).toMatchObject({displayedRank:11,source:'LOCKED'});
    expect(nextConsensusState({votes:[20,20,20,20,20],officialRank:10,locked:true,previous:none,now:new Date()})).toMatchObject({displayedRank:10,source:'LOCKED'});
  });
});
describe('grade scales and entries',()=>{
  it('orders Font and French grades',()=>{
    expect(gradeScaleOf(undefined,'PROBLEM')).toBe('FONT');expect(gradeScaleOf('French','ROUTE')).toBe('FRENCH');expect(gradeScaleOf('UIAA','ROUTE')).toBeNull();
    expect(gradeRank('7A+','FONT')!).toBeGreaterThan(gradeRank('7A','FONT')!);
    expect(gradeRank('6b+','FRENCH')!).toBeGreaterThan(gradeRank('6b','FRENCH')!);
    expect(gradeRank('V5','FONT')).toBeNull();
  });
  it('only ascents carry grade votes and attempts carry high points',()=>{
    const base={climbId:'rockdev:a:b',climbedOn:'2026-10-30'};
    expect(LogbookEntryInputSchema.safeParse({...base,kind:'ASCENT'}).success).toBe(false);
    expect(LogbookEntryInputSchema.parse({...base,kind:'ASCENT',style:'FLASH',suggestedGrade:'7A',tags:['REACHY','REACHY']})).toMatchObject({visibility:'MEMBERS',tags:['REACHY']});
    expect(LogbookEntryInputSchema.safeParse({...base,kind:'ATTEMPT',suggestedGrade:'7A'}).success).toBe(false);
    expect(LogbookEntryInputSchema.safeParse({...base,kind:'ASCENT',style:'SEND',highPoint:'crux'}).success).toBe(false);
    expect(LogbookEntryInputSchema.safeParse({...base,kind:'ATTEMPT',highPoint:'crux',attempts:4}).success).toBe(true);
    expect(LogbookEntryInputSchema.safeParse({...base,climbedOn:'2099-01-01',kind:'ATTEMPT'}).success).toBe(false);
  });
});
