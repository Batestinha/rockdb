import pg from 'pg';
import {Readable} from 'node:stream';
import {randomUUID,createHash} from 'node:crypto';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {VIDEO_CHUNK_BYTES} from '@topomare/rockdb-contracts';
import {LogbookService} from '../src/logbook-service.js';
import {ownerFixture,fixtureRecord} from './owner-fixture.js';
import type {CommunityMediaClient,CommunityUploadStatus} from '../src/community-media-client.js';
import type {CatalogAuthorization} from '../src/platform-authorization-provider.js';

const url=process.env.ROCKDB_TEST_DATABASE_URL,suite=url?describe:describe.skip;
const pool=new pg.Pool({connectionString:url}),writer=new pg.Pool({connectionString:url,options:'-c role=rockdb_api_write'});
const auth=(id=randomUUID(),name='Climber '+id.slice(0,4)):CatalogAuthorization=>({actor:{topomareUserId:id,displayName:name,credentialKind:'BROWSER_SESSION',providerDecisionId:randomUUID(),
  providerDecisionSha256:createHash('sha256').update(randomUUID()).digest('hex')},catalogVisibilities:['PUBLIC','MEMBERS'],climbingCredential:'synthetic-human'});
const refresh=(a:CatalogAuthorization):CatalogAuthorization=>({...a,actor:{...a.actor,providerDecisionId:randomUUID(),providerDecisionSha256:createHash('sha256').update(randomUUID()).digest('hex')}});

class FakeMedia implements CommunityMediaClient{
  chunks=new Map<string,number>();completed=new Set<string>();removed:string[]=[];
  async putChunk(id:string){this.chunks.set(id,(this.chunks.get(id)??0)+1);}
  async complete(id:string){this.completed.add(id);}
  async status(id:string):Promise<CommunityUploadStatus>{return this.completed.has(id)?{state:'READY',video:{sha256:createHash('sha256').update(id).digest('hex'),byteSize:1000,width:720,height:1280,durationMs:12000},
    poster:{sha256:createHash('sha256').update('p'+id).digest('hex'),byteSize:100}}:{state:'MISSING'};}
  async abort(){}
  async open(){return {status:200,headers:{},body:Readable.from([])};}
  async remove(sha:string){this.removed.push(sha);}
}
const media=new FakeMedia();
const source=randomUUID(),region=randomUUID(),boulder=randomUUID(),problem=randomUUID(),privateProblem=randomUUID(),snapshot=randomUUID();
const climb=`rockdev:${source}:${problem}`;
const owner=ownerFixture([fixtureRecord(`rockdev:${source}:${boulder}`,'BOULDER'),fixtureRecord(climb,'PROBLEM',`rockdev:${source}:${boulder}`,'7A')]);
const service=new LogbookService(writer,media,undefined,owner.client);
let n=0;const ascent=(grade:string|null,extra:Record<string,unknown>={})=>({entry:{climbId:climb,kind:'ASCENT',style:'FLASH',climbedOn:'2026-10-2'+(n++%9),suggestedGrade:grade,...extra},version:0});

beforeAll(async()=>{
  if(!url)return;
  await owner.cache(pool);
});
afterAll(async()=>{await writer.end();await pool.end();});

suite('personal logbook, entry videos, official beta and community grades',()=>{
  const climbers=Array.from({length:7},()=>auth());
  it('records idempotent offline creates and rejects divergent replays and grades outside the scale',async()=>{
    const a=climbers[0]!,id=randomUUID(),body=ascent('7A+');
    const first=await service.putEntry(id,body,a);
    expect(first).toMatchObject({kind:'ASCENT',climbName:expect.stringContaining('PROBLEM'),climbListed:true,climbGrade:'7A',climbGradeScale:'FONT',mine:true,version:1});
    expect((await service.putEntry(id,body,refresh(a))).version).toBe(1);
    await expect(service.putEntry(id,{...body,entry:{...body.entry,comment:'changed'}},a)).rejects.toMatchObject({statusCode:409});
    await expect(service.putEntry(id,body,climbers[1]!)).rejects.toMatchObject({statusCode:404});
    await expect(service.putEntry(randomUUID(),ascent('V5'),a)).rejects.toMatchObject({statusCode:400});
    await expect(service.putEntry(randomUUID(),{...ascent('7A'),entry:{...ascent('7A').entry,climbId:`rockdev:${source}:${boulder}`}},a)).rejects.toMatchObject({statusCode:400});
    expect((await service.listMine(a,{})).entries.map(e=>e.id)).toEqual([id]);
    expect((await service.listMine(climbers[1]!,{})).entries).toEqual([]);
  });
  it('keeps the guidebook grade below five votes, then the consensus becomes the displayed grade everywhere',async()=>{
    for(const [i,g] of ['7A+','7A+','7A'].entries())await service.putEntry(randomUUID(),ascent(g),climbers[i+1]!);
    let community=await service.climbCommunity(climb,climbers[0]!,false);
    expect(community.grade).toMatchObject({displayed:'7A',source:'OFFICIAL',official:'7A',voteCount:4,distribution:null});
    // A second ascent by the same climber replaces their vote rather than adding one.
    await service.putEntry(randomUUID(),ascent('7B'),climbers[1]!);
    expect((await service.climbCommunity(climb,climbers[0]!,false)).grade.voteCount).toBe(4);
    // Private ascents count only with explicit opt-in.
    await service.putEntry(randomUUID(),ascent('7A+',{visibility:'PRIVATE'}),climbers[4]!);
    expect((await service.climbCommunity(climb,climbers[0]!,false)).grade.voteCount).toBe(4);
    await service.putEntry(randomUUID(),ascent('7A+',{visibility:'PRIVATE',countPrivateVote:true}),climbers[5]!);
    community=await service.climbCommunity(climb,climbers[0]!,false);
    expect(community.grade).toMatchObject({displayed:'7A+',source:'CONSENSUS',official:'7A',voteCount:5,distribution:null});
    // Other climbers never see private entries, even when the vote counts.
    expect(community.ascents.some(e=>e.owner.id===climbers[5]!.actor.topomareUserId)).toBe(false);
    const item=owner.item(climb)!;
    expect(item.details).toMatchObject({gradeValue:'7A+',officialGradeValue:'7A',gradeSource:'CONSENSUS',communityVotes:5});
    const revisions=(await pool.query('SELECT previous_grade,grade,reason FROM community.displayed_grade_revisions WHERE climb_id=$1 ORDER BY id',[climb])).rows;
    expect(revisions).toEqual([]);
    expect(owner.votes).toHaveLength(6);
    expect(owner.votes.every(v=>!('comment' in v)&&!('climbedOn' in v))).toBe(true);
  });
  it('retires manual grade controls while retaining audited vote moderation',async()=>{
    const curator=auth(randomUUID(),'Curator');
    for(const action of ['LOCK','UNLOCK','RESET'])await expect(service.gradeControl(climb,{action,grade:'7A',reason:'Historical override'},curator))
      .rejects.toMatchObject({statusCode:410});
    const troll=await service.putEntry(randomUUID(),ascent('8A'),climbers[6]!);
    await service.ignoreVote(troll.id,{ignored:true,reason:'Obvious sandbag troll'},curator);
    expect(owner.votes.at(-1)).toMatchObject({voterId:climbers[6]!.actor.topomareUserId,operation:'WITHDRAW',grade:null});
    expect((await service.climbCommunity(climb,curator,true)).grade).toMatchObject({source:'CONSENSUS',voteCount:5,locked:null,pending:null,resetOn:null});
    await expect(writer.query('UPDATE community.grade_controls SET reason=$1',['x'])).rejects.toThrow();
    await expect(writer.query('DELETE FROM community.displayed_grade_revisions')).rejects.toThrow();
  });
  it('uploads entry videos, only features consenting videos, and clears official beta when the owner deletes',async()=>{
    const owner=climbers[2]!,curator=auth(randomUUID(),'Curator');
    const entry=await service.putEntry(randomUUID(),ascent('7A+',{visibility:'PUBLIC'}),owner);
    const make=async(featurable:boolean,visibility='MEMBERS')=>{
      const id=randomUUID(),size=VIDEO_CHUNK_BYTES+10;
      const view=await service.createUpload(entry.id,{id,byteSize:size,mimeType:'video/mp4',visibility,featurable},owner);
      expect(view).toMatchObject({state:'UPLOADING',chunkCount:2});
      await expect(service.putChunk(id,0,Buffer.alloc(10),owner)).rejects.toMatchObject({statusCode:400});
      await expect(service.putChunk(id,0,Buffer.alloc(VIDEO_CHUNK_BYTES),climbers[3]!)).rejects.toMatchObject({statusCode:404});
      await service.putChunk(id,0,Buffer.alloc(VIDEO_CHUNK_BYTES),owner);await service.putChunk(id,1,Buffer.alloc(10),owner);
      expect((await service.completeUpload(id,owner)).state).toBe('PROCESSING');
      return id;
    };
    const declined=await make(false),consented=await make(true);
    // Transcoding videos do not block new uploads; only two may be sending at once.
    const sending=[randomUUID(),randomUUID()];
    for(const id of sending)await service.createUpload(entry.id,{id,byteSize:10,mimeType:'video/mp4',visibility:'MEMBERS',featurable:false},owner);
    await expect(service.createUpload(entry.id,{id:randomUUID(),byteSize:10,mimeType:'video/mp4',visibility:'MEMBERS',featurable:false},owner)).rejects.toMatchObject({statusCode:429});
    for(const id of sending)await service.deleteVideo(id,owner);
    await service.syncProcessing();
    expect((await service.getVideo(consented,owner)).state).toBe('READY');
    const viewer=climbers[3]!,community=await service.climbCommunity(climb,viewer,false);
    expect(community.ascents.find(e=>e.id===entry.id)?.videos.map(v=>v.id).sort()).toEqual([declined,consented].sort());
    expect(await service.playable(consented,'video',viewer,false)).toMatchObject({mimeType:'video/mp4'});
    await expect(service.createUpload(entry.id,{id:randomUUID(),byteSize:10,mimeType:'video/mp4',visibility:'PUBLIC',featurable:false},climbers[3]!)).rejects.toMatchObject({statusCode:404});
    await expect(service.selectOfficial(climb,{videoId:declined,reason:null},curator)).rejects.toMatchObject({statusCode:409});
    expect(await service.selectOfficial(climb,{videoId:consented,reason:'Clear footwork'},curator)).toMatchObject({revision:1});
    expect((await service.climbCommunity(climb,viewer,false)).officialBeta).toMatchObject({videoId:consented,selectedBy:'Curator',climber:owner.actor.displayName});
    expect((await service.curationQueue(curator)).officialBeta.find(c=>c.climbId===climb)).toBeUndefined();
    // Withdrawing featuring consent clears the official slot.
    await service.updateVideo(consented,{featurable:false},owner);
    expect((await service.climbCommunity(climb,viewer,false)).officialBeta).toBeNull();
    await service.updateVideo(consented,{featurable:true},owner);
    await service.selectOfficial(climb,{videoId:consented,reason:null},curator);
    await service.report(consented,{reason:'Shows another climber without consent'},viewer);
    expect((await service.curationQueue(curator)).reports.map(r=>r.videoId)).toContain(consented);
    await service.deleteVideo(consented,owner);
    const selections=(await pool.query('SELECT revision,video_id,actor_service FROM community.official_beta_selections WHERE climb_id=$1 ORDER BY revision',[climb])).rows;
    expect(selections.at(-1)).toMatchObject({video_id:null,actor_service:'rockdb.community-beta'});
    await expect(service.playable(consented,'video',viewer,false)).rejects.toMatchObject({statusCode:404});
    expect((await service.curationQueue(curator)).reports.map(r=>r.videoId)).not.toContain(consented);
    // Purge after the quarantine returns hashes no live video references.
    await pool.query(`UPDATE community.entry_videos SET quarantine_after=now()-interval '1 day' WHERE id=$1`,[consented]);
    const result=await service.retention();
    expect(result.unreferencedMedia).toContain(createHash('sha256').update(consented).digest('hex'));
    expect(media.removed).toContain(createHash('sha256').update(consented).digest('hex'));
  });
  it('hides moderated videos from everyone but the owner and curators',async()=>{
    const owner=climbers[3]!,curator=auth(randomUUID(),'Curator');
    const entry=await service.putEntry(randomUUID(),ascent('7A+'),owner),id=randomUUID();
    await service.createUpload(entry.id,{id,byteSize:20,mimeType:'video/quicktime',visibility:'MEMBERS',featurable:true},owner);
    await service.putChunk(id,0,Buffer.alloc(20),owner);await service.completeUpload(id,owner);await service.syncProcessing();
    await service.hideVideo(id,{hidden:true,reason:'Unsafe spotting shown'},curator);
    await expect(service.playable(id,'video',climbers[0]!,false)).rejects.toMatchObject({statusCode:404});
    expect(await service.playable(id,'poster',owner,false)).toMatchObject({mimeType:'image/jpeg'});
    expect(await service.playable(id,'video',curator,true)).toBeTruthy();
    await expect(service.selectOfficial(climb,{videoId:id,reason:null},curator)).rejects.toMatchObject({statusCode:409});
  });
  it('rejects climbs the reader cannot see, deletes entries into quarantine and keeps their votes out',async()=>{
    const a=climbers[0]!;
    await expect(service.putEntry(randomUUID(),{...ascent('6A'),entry:{...ascent('6A').entry,climbId:`rockdev:${source}:${randomUUID()}`}},a)).rejects.toMatchObject({statusCode:404});
    const e=await service.putEntry(randomUUID(),ascent('7B'),a);
    await service.deleteEntry(e.id,a);
    expect((await service.listMine(a,{})).entries.some(x=>x.id===e.id)).toBe(false);
    expect((await pool.query('SELECT quarantine_after>now()+interval \'29 days\' q FROM community.logbook_entries WHERE id=$1',[e.id])).rows[0].q).toBe(true);
    await expect(service.deleteEntry(e.id,a)).rejects.toMatchObject({statusCode:404});
  });
});
