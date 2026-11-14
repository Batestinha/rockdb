import {describe,it,expect} from 'vitest';
import {LogbookEntryInputSchema,logbookPayload} from '../src/logbook.js';
import {CommunityCursorSchema,CommunityEventSchema} from '../src/community-events.js';
const entry={climbId:'climb',kind:'ASCENT',style:'FLASH',climbedOn:'2026-01-01'};
describe('community rating semantics',()=>{
  it('keeps zero separate from missing and keeps old offline payloads stable',()=>{
    expect(LogbookEntryInputSchema.parse({...entry,stars:0}).stars).toBe(0);
    expect(LogbookEntryInputSchema.parse(entry).stars).toBeNull();
    expect(logbookPayload(LogbookEntryInputSchema.parse(entry))).not.toHaveProperty('countPrivateQualityVote');
  });
  it('requires separate private quality consent and a complete rated ascent',()=>{
    expect(LogbookEntryInputSchema.parse({...entry,visibility:'PRIVATE',stars:0,countPrivateVote:true}).countPrivateQualityVote).toBe(false);
    expect(LogbookEntryInputSchema.parse({...entry,visibility:'PRIVATE',stars:0,countPrivateQualityVote:true}).countPrivateQualityVote).toBe(true);
    for(const extra of [{stars:null},{completion:'PARTIAL'},{visibility:'PUBLIC'}])
      expect(LogbookEntryInputSchema.safeParse({...entry,visibility:'PRIVATE',stars:1,countPrivateQualityVote:true,...extra}).success).toBe(false);
  });
  it('bounds replay cursors and excludes unversioned or private event payloads',()=>{
    for(const value of ['-1','01','9223372036854775808'])expect(CommunityCursorSchema.safeParse(value).success).toBe(false);
    const event={schemaVersion:1,id:'00000000-0000-4000-8000-000000000001',sequence:'1',type:'climb.quality.changed',subjectId:'climb',climbId:'climb',revision:'1',occurredAt:'2026-01-01T00:00:00Z',climbedOn:null};
    expect(CommunityEventSchema.parse(event)).toEqual(event);
    expect(CommunityEventSchema.safeParse({...event,ownerId:'private-voter'}).success).toBe(false);
  });
});
