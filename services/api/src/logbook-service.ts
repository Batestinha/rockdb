import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {PoolClient} from 'pg';
import {
  canonicalJson,logbookPayload,RopedLogSchema,gradeRank,gradeScaleOf,gradeScaleValues,nextConsensusState,GRADE_CONSENSUS_RULES,
  GradeControlSchema,LogbookEntryPutSchema,OfficialBetaSelectSchema,VideoReportSchema,VideoUpdateSchema,VideoUploadCreateSchema,VoteIgnoreSchema,
  VIDEO_CHUNK_BYTES,type CommunityGrade,type ClimbCommunity,type ConsensusState,type GradeScale,type LogbookEntry,type ExplorerItemV1,
} from '@topomare/rockdb-contracts';
import type {DatabasePool} from './database.js';
import type {CatalogAuthorization,CatalogActor} from './platform-authorization-provider.js';
import {recordActorSnapshot} from './actor-snapshot.js';
import {ExplorerService} from './explorer-service.js';
import {ProjectionError} from './rockdev-projection-service.js';
import type {CommunityMediaClient} from './community-media-client.js';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingExplorer} from './climbing-explorer.js';
import {climbingCanonical,climbingKeys,requireClimbingCache} from './climbing-community-cache.js';
import {appendCommunityEvent,lockCommunityEvents,retainCommunityEvents} from './community-events.js';
import {recordQualityOpinion,recomputeQuality,communityQuality} from './community-quality.js';

type Querier=Pick<PoolClient,'query'>;
type Row=Record<string,any>;
type GradeClimb=Pick<ExplorerItemV1,'id'|'kind'|'details'>;
const Uuid=z.string().uuid();
const CLIMB_KINDS=new Set(['PROBLEM','ROUTE','PITCH']);
const ALL_VISIBILITIES=['PUBLIC','MEMBERS','PRIVATE'];
const rank=(v:string)=>({PRIVATE:0,MEMBERS:1,PUBLIC:2} as Record<string,number>)[v]??0;
const day=(v:unknown)=>v instanceof Date?v.toISOString().slice(0,10):String(v).slice(0,10);
const iso=(v:unknown)=>v?new Date(v as string).toISOString():null;

/** Viewer may read another account's entry or video at this visibility. */
const readable=(visibility:string,auth:CatalogAuthorization)=>visibility!=='PRIVATE'&&(auth.catalogVisibilities as string[]).includes(visibility);

// Other identities of a canonical climb (source subjects bound to it). Mirrors
// explorer identity_aliases: only an unambiguous binding links identities.
const aliasesSql=`SELECT 'climbing_ingest:'||(body#>>'{details,sourceBinding,sourceId}')||':'||(body#>>'{details,sourceBinding,sourceSubjectId}') alias,
  min('rockdev:'||source_id||':'||id) canonical_id FROM catalog.rockdev_explorer_nodes
  WHERE body#>>'{details,sourceBinding,schemaVersion}'='1' AND body#>>'{details,sourceBinding,sourceSystem}'='CLIMBING_INGEST'
  GROUP BY 1 HAVING count(*)=1`;

export class LogbookService{
  constructor(readonly pool:DatabasePool,private readonly media?:CommunityMediaClient,private readonly now:()=>Date=()=>new Date(),
    private readonly climbing?:ClimbingClient){}
  private explorer(db:Querier,auth:CatalogAuthorization){return this.climbing?
    new ClimbingExplorer(this.climbing,auth.climbingCredential,db):new ExplorerService(db as DatabasePool);}

  private async audit(client:Querier,actor:CatalogActor,action:string,type:string,id:string,detail:unknown={}){
    await recordActorSnapshot(client as DatabasePool,actor);
    await client.query(`INSERT INTO audit.events(actor_user_id,authorization_decision_id,action,target_type,target_id,detail) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
      [actor.topomareUserId,actor.providerDecisionId,'community.'+action,type,id,JSON.stringify(detail)]);
  }
  private async tx<T>(work:(client:PoolClient)=>Promise<T>):Promise<T>{
    const client=await this.pool.connect();
    try{await client.query('BEGIN');await lockCommunityEvents(client);const result=await work(client);await client.query('COMMIT');return result;}
    catch(e){await client.query('ROLLBACK').catch(()=>undefined);throw e;}finally{client.release();}
  }
  private async climb(client:Querier,id:string,auth:CatalogAuthorization):Promise<ExplorerItemV1>{
    const item=await this.explorer(client,auth).detail(id,auth.catalogVisibilities);
    if(!CLIMB_KINDS.has(item.kind))throw new ProjectionError('Choose a problem or route',400);
    return item;
  }
  /** The canonical identity plus every alias that resolves to it. */
  private async keys(client:Querier,canonical:string){
    if(this.climbing)return climbingKeys(client,canonical);
    const rows=(await client.query(`SELECT alias FROM (${aliasesSql}) a WHERE canonical_id=$1`,[canonical])).rows;
    return [canonical,...rows.map(r=>r.alias as string)];
  }
  private async canonicalOf(client:Querier,id:string){
    if(this.climbing)return await climbingCanonical(client,id)??id;
    return (await client.query(`SELECT coalesce((SELECT canonical_id FROM (${aliasesSql}) a WHERE alias=$1),$1) id`,[id])).rows[0].id as string;
  }

  // ---------- entries ----------
  async putEntry(id:string,raw:unknown,auth:CatalogAuthorization):Promise<LogbookEntry>{
    const entryId=Uuid.parse(id),{entry,version}=LogbookEntryPutSchema.parse(raw),owner=auth.actor.topomareUserId;
    const saved=await this.tx(async client=>{
      const item=await this.climb(client,entry.climbId,auth);
      if(entry.suggestedGrade!==null){const scale=gradeScaleOf(item.details.gradeSystem,item.kind);
        if(!scale||gradeRank(entry.suggestedGrade,scale)===null)throw new ProjectionError('Use a grade from this climb’s scale',400);}
      if(item.kind==='PROBLEM'&&(entry.role!==null||entry.pitches.length||entry.completion==='PARTIAL'))throw new ProjectionError('Roped log details belong to routes or pitches',400);
      if(item.kind==='PITCH'&&entry.pitches.length)throw new ProjectionError('A pitch entry cannot contain other pitches',400);
      if(entry.pitches.length){const structure=item.details.route as {pitchIds?:string[];pitchSequenceComplete?:boolean}|undefined;
        const allowed=new Set(structure?.pitchIds??[]);
        if(entry.pitches.some(p=>!allowed.has(p.pitchId)))throw new ProjectionError('Choose a visible pitch on this route',400);
        if(entry.kind==='ASCENT'&&entry.completion==='COMPLETE'&&(!structure?.pitchSequenceComplete||entry.pitches.length!==allowed.size))
          throw new ProjectionError('A complete route ascent includes every pitch in its sequence',400);}
      const payloadSha=createHash('sha256').update(canonicalJson({...logbookPayload(entry),climbId:item.id})).digest('hex');
      const values=[entryId,owner,entry.climbId,item.id,item.name,(item.path??[]).slice(0,-1).map(p=>p.name),entry.kind,entry.style,entry.climbedOn,entry.attempts,entry.highPoint,
        entry.suggestedGrade,entry.gradeFeel,entry.stars,entry.comment,entry.tags,entry.visibility,entry.countPrivateVote,payloadSha,JSON.stringify({completion:entry.completion,role:entry.role,pitches:entry.pitches}),entry.countPrivateQualityVote];
      const existing=(await client.query('SELECT * FROM community.logbook_entries WHERE id=$1 FOR UPDATE',[entryId])).rows[0];
      let row:Row;
      if(version===0){
        if(existing){
          // Offline replays resend the same create; anything else is a conflict.
          if(existing.owner_id!==owner||existing.deleted_at)throw new ProjectionError('entry_unavailable',404);
          if(existing.version===1&&existing.payload_sha256===payloadSha)return {row:existing,before:null,replay:true};
          throw new ProjectionError('entry_changed',409);
        }
        row=(await client.query(`INSERT INTO community.logbook_entries(id,owner_id,climb_ref,climb_id,climb_name,climb_path,kind,style,climbed_on,attempts,high_point,
          suggested_grade,grade_feel,stars,comment,tags,visibility,count_private_vote,payload_sha256,roped_log,count_private_quality_vote) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21) RETURNING *`,values)).rows[0];
      }else{
        if(!existing||existing.owner_id!==owner||existing.deleted_at)throw new ProjectionError('entry_unavailable',404);
        if(existing.climb_ref!==entry.climbId&&existing.climb_id!==item.id)throw new ProjectionError('An entry cannot move to another climb',400);
        if(existing.version===version&&existing.payload_sha256===payloadSha)return {row:existing,before:existing,replay:true};
        row=(await client.query(`UPDATE community.logbook_entries SET climb_id=$4,climb_name=$5,climb_path=$6,kind=$7,style=$8,climbed_on=$9,attempts=$10,high_point=$11,
          suggested_grade=$12,grade_feel=$13,stars=$14,comment=$15,tags=$16,visibility=$17,count_private_vote=$18,payload_sha256=$19,roped_log=$20::jsonb,count_private_quality_vote=$21,version=version+1,updated_at=clock_timestamp()
          WHERE id=$1 AND owner_id=$2 AND climb_ref=$3 AND version=$22 AND deleted_at IS NULL RETURNING *`,[...values.slice(0,2),existing.climb_ref,...values.slice(3),version])).rows[0];
        if(!row)throw new ProjectionError('entry_changed',409);
        if(rank(entry.visibility)<rank(existing.visibility))
          await client.query(`UPDATE community.entry_videos SET visibility=$2 WHERE entry_id=$1 AND community.visibility_rank(visibility)>community.visibility_rank($2)`,[entryId,entry.visibility]);
      }
      await this.audit(client,auth.actor,version===0?'entry.created':'entry.updated','community.logbook-entry',entryId,{version:row.version,climbId:item.id,kind:entry.kind});
      await recordQualityOpinion(client,row);
      await appendCommunityEvent(client,{type:version===0?'logbook.entry.created':'logbook.entry.updated',subjectId:entryId,climbId:item.id,
        revision:row.version,ownerId:owner,climbedOn:row.climbed_on});
      await this.clearIneligibleOfficial(client,item.id,'entry_changed');
      await this.recompute(client,item.id);
      return {row,before:existing??null,replay:false};
    });
    return (await this.entriesByIds([saved.row.id],auth))[0]!;
  }
  async deleteEntry(id:string,auth:CatalogAuthorization){
    return this.tx(async client=>{
      const row=(await client.query(`UPDATE community.logbook_entries SET deleted_at=clock_timestamp(),quarantine_after=clock_timestamp()+interval '30 days',version=version+1,updated_at=clock_timestamp()
        WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL RETURNING *`,[Uuid.parse(id),auth.actor.topomareUserId])).rows[0];
      if(!row)throw new ProjectionError('entry_unavailable',404);
      await client.query(`UPDATE community.entry_videos SET deleted_at=clock_timestamp(),quarantine_after=clock_timestamp()+interval '30 days' WHERE entry_id=$1 AND deleted_at IS NULL`,[row.id]);
      await this.audit(client,auth.actor,'entry.deleted','community.logbook-entry',row.id,{retentionDays:30});
      const canonical=await this.canonicalOf(client,row.climb_id);
      await recordQualityOpinion(client,row);
      await appendCommunityEvent(client,{type:'logbook.entry.deleted',subjectId:row.id,climbId:canonical,revision:row.version,
        ownerId:row.owner_id,climbedOn:row.climbed_on});
      await this.clearIneligibleOfficial(client,canonical,'owner_deleted');
      await this.recompute(client,canonical);
      return {deleted:true};
    });
  }
  async listMine(auth:CatalogAuthorization,raw:unknown){
    const q=z.object({climbId:z.string().min(1).max(1000).optional(),limit:z.coerce.number().int().min(1).max(1000).default(500)}).strict().parse(raw??{});
    const keys=q.climbId?await this.keys(this.pool,await this.canonicalOf(this.pool,q.climbId)):null;
    const ids=(await this.pool.query(`SELECT id FROM community.logbook_entries WHERE owner_id=$1 AND deleted_at IS NULL
      AND ($2::text[] IS NULL OR climb_id=ANY($2::text[]) OR climb_ref=ANY($2::text[])) ORDER BY climbed_on DESC,created_at DESC LIMIT $3`,[auth.actor.topomareUserId,keys,q.limit])).rows.map(r=>r.id);
    return {entries:await this.entriesByIds(ids,auth)};
  }

  private async entriesByIds(ids:string[],auth:CatalogAuthorization,curator=false):Promise<LogbookEntry[]>{
    if(!ids.length)return [];
    const rows=(await this.pool.query(`SELECT e.*,coalesce((SELECT display_name FROM catalog.actor_snapshots s WHERE s.topomare_user_id=e.owner_id ORDER BY observed_at DESC LIMIT 1),'Climber') owner_name,
      coalesce((SELECT jsonb_agg(to_jsonb(v) ORDER BY v.created_at) FROM community.entry_videos v WHERE v.entry_id=e.id AND v.deleted_at IS NULL),'[]') videos
      FROM community.logbook_entries e WHERE e.id=ANY($1::uuid[]) AND e.deleted_at IS NULL`,[ids])).rows;
    const details=await this.explorer(this.pool,auth).resolveVisibleDetails([...new Set(rows.map(r=>r.climb_id as string))],auth.catalogVisibilities);
    const pitchIds=[...new Set(rows.flatMap(r=>RopedLogSchema.parse(r.roped_log??{}).pitches.map(p=>p.pitchId)))];
    const visiblePitches=new Set<string>();
    for(let start=0;start<pitchIds.length;start+=100){const page=await this.explorer(this.pool,auth).resolveVisibleDetails(pitchIds.slice(start,start+100),auth.catalogVisibilities);for(const [id,detail] of page)if(detail.kind==='PITCH')visiblePitches.add(id);}
    const resolved=new Map([...details].map(([k,v])=>[k,v.canonical]));
    const official=new Set((await this.pool.query(this.climbing?`SELECT DISTINCT ON(core.id) core.id climb_id,s.video_id
      FROM community.climbing_cache core JOIN community.official_beta_selections s ON s.climb_id=core.id OR s.climb_id=ANY(core.aliases)
      WHERE core.id=ANY($1::text[]) ORDER BY core.id,s.created_at DESC,s.revision DESC,s.id DESC`:
      `SELECT DISTINCT ON(climb_id) climb_id,video_id FROM community.official_beta_selections WHERE climb_id=ANY($1::text[]) ORDER BY climb_id,revision DESC`,
      [[...new Set(resolved.values())]])).rows.filter(r=>r.video_id).map(r=>r.video_id as string));
    const order=new Map(ids.map((id,i)=>[id,i]));
    return rows.sort((a,b)=>order.get(a.id)!-order.get(b.id)!).map(r=>{
      const mine=r.owner_id===auth.actor.topomareUserId;
      return {
        id:r.id,climbId:resolved.get(r.climb_id)??r.climb_id,climbRef:r.climb_ref,climbName:r.climb_name,climbPath:r.climb_path,climbListed:resolved.has(r.climb_id),
        climbGrade:details.get(r.climb_id)?.grade??null,
        climbGradeScale:details.has(r.climb_id)?gradeScaleOf(details.get(r.climb_id)!.gradeSystem,details.get(r.climb_id)!.kind):null,
        ...RopedLogSchema.parse({...r.roped_log,pitches:resolved.has(r.climb_id)?RopedLogSchema.parse(r.roped_log??{}).pitches.filter(p=>visiblePitches.has(p.pitchId)):[]}),
        kind:r.kind,style:r.style,climbedOn:day(r.climbed_on),attempts:r.attempts,highPoint:r.high_point,suggestedGrade:r.suggested_grade,
        gradeFeel:r.grade_feel,stars:r.stars,comment:r.comment,tags:r.tags,visibility:r.visibility,countPrivateVote:r.count_private_vote,
        countPrivateQualityVote:r.count_private_quality_vote,
        owner:{id:r.owner_id,displayName:r.owner_name},mine,voteIgnored:r.vote_ignored_at!==null&&(mine||curator),version:r.version,
        createdAt:iso(r.created_at)!,updatedAt:iso(r.updated_at)!,
        videos:(r.videos as Row[]).filter(v=>mine||(v.state==='READY'&&!v.hidden_at&&readable(v.visibility,auth))||(curator&&v.state==='READY')).map(v=>({
          id:v.id,entryId:v.entry_id,state:v.state,visibility:v.visibility,featurable:v.featurable,durationMs:v.duration_ms,width:v.width,height:v.height,
          error:mine?v.error:null,hidden:v.hidden_at!==null,official:official.has(v.id),createdAt:iso(v.created_at)!})),
      };
    });
  }

  // ---------- problem page ----------
  async visibleCommunityClimbs(ids:string[],auth:CatalogAuthorization){
    if(this.climbing)await requireClimbingCache(this.pool);
    return new Set((await this.explorer(this.pool,auth).resolveVisibleDetails(ids,auth.catalogVisibilities)).keys());
  }
  async ownCommunityEntries(ids:string[],auth:CatalogAuthorization){
    const own=(await this.pool.query('SELECT id FROM community.logbook_entries WHERE id=ANY($1::uuid[]) AND owner_id=$2 AND deleted_at IS NULL',
      [ids,auth.actor.topomareUserId])).rows.map(r=>r.id as string);
    return this.entriesByIds(own,auth);
  }
  async getOwnEntry(id:string,auth:CatalogAuthorization){
    const [entry]=await this.ownCommunityEntries([Uuid.parse(id)],auth);
    if(!entry)throw new ProjectionError('entry_unavailable',404);
    return entry;
  }
  async communityState(climbId:string,auth:CatalogAuthorization){
    const item=await this.climb(this.pool,climbId,auth);
    const characteristics=Array.isArray(item.details.characteristics)?item.details.characteristics as {key:string;value:unknown}[]:[];
    return {schemaVersion:1 as const,climbId:item.id,ownerRevision:String(item.revision),grade:await this.grade(item.id,item),quality:await communityQuality(this.pool,item.id),
      authoredQuality:characteristics.find(c=>c.key==='QUALITY')??null,provenance:item.provenance};
  }
  async climbCommunity(climbId:string,auth:CatalogAuthorization,canCurate:boolean):Promise<ClimbCommunity>{
    const item=await this.climb(this.pool,climbId,auth),keys=await this.keys(this.pool,item.id),me=auth.actor.topomareUserId;
    const visible=(await this.pool.query(`SELECT id,kind FROM community.logbook_entries WHERE climb_id=ANY($1::text[]) AND deleted_at IS NULL
      AND (owner_id=$2 OR (visibility<>'PRIVATE' AND visibility=ANY($3::text[]))) ORDER BY climbed_on DESC,created_at DESC LIMIT 1000`,[keys,me,auth.catalogVisibilities])).rows;
    const entries=await this.entriesByIds(visible.map(r=>r.id),auth,canCurate);
    const count=(await this.pool.query(`SELECT count(DISTINCT owner_id)::int n FROM community.logbook_entries WHERE climb_id=ANY($1::text[]) AND kind='ASCENT' AND coalesce(roped_log->>'completion','COMPLETE')='COMPLETE' AND deleted_at IS NULL
      AND (owner_id=$2 OR (visibility<>'PRIVATE' AND visibility=ANY($3::text[])))`,[keys,me,auth.catalogVisibilities])).rows[0].n;
    return {climbId:item.id,grade:await this.grade(item.id,item),quality:await communityQuality(this.pool,item.id),officialBeta:await this.officialBeta(item.id,auth),
      ascents:entries.filter(e=>e.kind==='ASCENT'),attempts:entries.filter(e=>e.kind!=='ASCENT'&&(e.mine||e.videos.length>0||e.comment.length>0)),
      ascentCount:count,canCurate};
  }
  private async officialBeta(climbId:string,auth:CatalogAuthorization){
    const keys=await this.keys(this.pool,climbId);
    const row=(await this.pool.query(`SELECT s.*,v.entry_id,v.visibility,e.kind entry_kind,e.owner_id,
      coalesce((SELECT display_name FROM catalog.actor_snapshots a WHERE a.topomare_user_id=e.owner_id ORDER BY observed_at DESC LIMIT 1),'Climber') climber,
      coalesce((SELECT display_name FROM catalog.actor_snapshots a WHERE a.topomare_user_id=s.selected_by ORDER BY observed_at DESC LIMIT 1),'RockDB') selector
      FROM community.official_beta_selections s LEFT JOIN community.entry_videos v ON v.id=s.video_id LEFT JOIN community.logbook_entries e ON e.id=v.entry_id
      WHERE s.climb_id=ANY($1::text[]) ORDER BY s.created_at DESC,s.revision DESC,s.id DESC LIMIT 1`,[keys])).rows[0];
    if(!row?.video_id||!readable(row.visibility,auth))return null;
    return {revision:row.revision,videoId:row.video_id,entryId:row.entry_id,entryKind:row.entry_kind,climber:row.climber,selectedBy:row.selector,selectedAt:iso(row.created_at)!,reason:row.reason};
  }
  async grade(climbId:string,item?:ExplorerItemV1):Promise<CommunityGrade>{
    const keys=await this.keys(this.pool,climbId);
    const g=(await this.pool.query('SELECT * FROM community.displayed_grades WHERE climb_id=$1',[climbId])).rows[0];
    const lock=(await this.pool.query(`SELECT c.*,coalesce((SELECT display_name FROM catalog.actor_snapshots a WHERE a.topomare_user_id=c.actor_id ORDER BY observed_at DESC LIMIT 1),'RockDB') actor
      FROM community.grade_controls c WHERE climb_id=ANY($1::text[]) AND action IN('LOCK','UNLOCK') ORDER BY created_at DESC,id DESC LIMIT 1`,[keys])).rows[0];
    const reset=(await this.pool.query(`SELECT max(effective_on) d FROM community.grade_controls WHERE climb_id=ANY($1::text[]) AND action='RESET'`,[keys])).rows[0]?.d;
    const official=item?officialGrade(item):g?.official_grade??null;
    const enough=(g?.vote_count??0)>=GRADE_CONSENSUS_RULES.minimumVotes;
    return {
      scale:g?.scale??(item?gradeScaleOf(item.details.gradeSystem,item.kind):null),displayed:g?.grade??official,source:g?.source??(official?'OFFICIAL':'NONE'),official,
      voteCount:g?.vote_count??0,distribution:enough?g.distribution:null,feel:enough?g.feel:null,tags:enough?g.tags:{},
      pending:g?.pending_grade?{grade:g.pending_grade,since:iso(g.pending_since)!,votesNeeded:Math.max(0,GRADE_CONSENSUS_RULES.stabilityVotes-(g.vote_count-g.pending_votes)),
        availableOn:new Date(new Date(g.pending_since).getTime()+GRADE_CONSENSUS_RULES.stabilityDays*86_400_000).toISOString()}:null,
      locked:lock?.action==='LOCK'?{grade:lock.grade,by:lock.actor,reason:lock.reason,at:iso(lock.created_at)!}:null,
      resetOn:reset?day(reset):null,updatedAt:iso(g?.updated_at),
    };
  }

  // ---------- consensus ----------
  /** Recompute one canonical climb's displayed grade. Caller owns the transaction. */
  async recompute(client:Querier,climbId:string){
    await lockCommunityEvents(client);
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7331))',[climbId]);
    let item:GradeClimb|null=null;
    if(this.climbing){
      await requireClimbingCache(client);const canonical=await this.canonicalOf(client,climbId);
      const row=(await client.query('SELECT * FROM community.climbing_cache WHERE id=$1 AND available',[canonical])).rows[0];
      if(row&&CLIMB_KINDS.has(row.kind))item={id:row.id,kind:row.kind,details:{gradeValue:row.grade?.value??null,gradeSystem:row.grade?.system??null}};
    }else try{item=await new ExplorerService(client as DatabasePool).detail(climbId,ALL_VISIBILITIES);}catch(e){if(!(e instanceof ProjectionError))throw e;}
    const previousRow=(await client.query('SELECT * FROM community.displayed_grades WHERE climb_id=$1 FOR UPDATE',[climbId])).rows[0];
    if(!item||item.id!==climbId){ // Withdrawn or now known under another identity: keep history, stop displaying.
      await recomputeQuality(client,climbId,[],false);
      if(previousRow&&previousRow.source!=='NONE'){
        const changed=await client.query(`UPDATE community.displayed_grades SET grade=NULL,source='NONE',pending_grade=NULL,pending_since=NULL,pending_votes=NULL,
          updated_at=clock_timestamp(),summary_revision=summary_revision+1 WHERE climb_id=$1 RETURNING summary_revision::text`,[climbId]);
        await appendCommunityEvent(client,{type:'climb.grade.changed',subjectId:climbId,climbId,revision:changed.rows[0].summary_revision});
      }
      if(item&&item.id!==climbId)await this.recompute(client,item.id);
      return;
    }
    const scale=gradeScaleOf(item.details.gradeSystem,item.kind),official=officialGrade(item),officialRank=scale&&official?gradeRank(official,scale):null;
    const keys=await this.keys(client,climbId);
    await recomputeQuality(client,climbId,keys);
    const reset=(await client.query(`SELECT max(effective_on) d FROM community.grade_controls WHERE climb_id=ANY($1::text[]) AND action='RESET'`,[keys])).rows[0]?.d??null;
    const control=(await client.query(`SELECT action,grade FROM community.grade_controls WHERE climb_id=ANY($1::text[]) AND action IN('LOCK','UNLOCK') ORDER BY created_at DESC,id DESC LIMIT 1`,[keys])).rows[0];
    // One vote per climber: their most recent eligible ascent.
    const votes=(await client.query(`SELECT DISTINCT ON(owner_id) owner_id,suggested_grade,grade_feel,tags FROM community.logbook_entries
      WHERE climb_id=ANY($1::text[]) AND kind='ASCENT' AND coalesce(roped_log->>'completion','COMPLETE')='COMPLETE' AND deleted_at IS NULL AND vote_ignored_at IS NULL
        AND (visibility<>'PRIVATE' OR count_private_vote) AND ($2::date IS NULL OR climbed_on>=$2::date)
      ORDER BY owner_id,climbed_on DESC,updated_at DESC`,[keys,reset])).rows;
    const ranks:number[]=[],distribution:Record<string,number>={},feel:Record<string,number>={},tags:Record<string,number>={};
    for(const v of votes){
      const r=scale&&v.suggested_grade?gradeRank(v.suggested_grade,scale):null;
      if(r!==null){ranks.push(r);const key=gradeScaleValues(scale!)[r]!;distribution[key]=(distribution[key]??0)+1;}
      if(v.grade_feel)feel[v.grade_feel]=(feel[v.grade_feel]??0)+1;
      for(const t of v.tags as string[])tags[t]=(tags[t]??0)+1;
    }
    const values=scale?gradeScaleValues(scale):[];
    const toRank=(g:string|null|undefined)=>scale&&g?gradeRank(g,scale):null;
    const previous:ConsensusState={displayedRank:toRank(previousRow?.grade),source:previousRow?.source??'NONE',pendingRank:toRank(previousRow?.pending_grade),
      pendingSince:previousRow?.pending_since?new Date(previousRow.pending_since):null,pendingVotes:previousRow?.pending_votes??null};
    const next=nextConsensusState({votes:ranks,officialRank,locked:control?.action==='LOCK',lockedRank:toRank(control?.grade),previous,now:this.now()});
    const grade=next.source==='OFFICIAL'?official:next.source==='LOCKED'?(control?.grade??official):next.displayedRank===null?null:values[next.displayedRank]??null;
    const changed=await client.query(`INSERT INTO community.displayed_grades(climb_id,scale,grade,source,official_grade,vote_count,distribution,feel,tags,pending_grade,pending_since,pending_votes,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,clock_timestamp()) ON CONFLICT(climb_id) DO UPDATE SET scale=EXCLUDED.scale,grade=EXCLUDED.grade,source=EXCLUDED.source,
      official_grade=EXCLUDED.official_grade,vote_count=EXCLUDED.vote_count,distribution=EXCLUDED.distribution,feel=EXCLUDED.feel,tags=EXCLUDED.tags,
      pending_grade=EXCLUDED.pending_grade,pending_since=EXCLUDED.pending_since,pending_votes=EXCLUDED.pending_votes,updated_at=clock_timestamp(),summary_revision=displayed_grades.summary_revision+1
      WHERE (displayed_grades.scale,displayed_grades.grade,displayed_grades.source,displayed_grades.official_grade,displayed_grades.vote_count,
        displayed_grades.distribution,displayed_grades.feel,displayed_grades.tags,displayed_grades.pending_grade,displayed_grades.pending_since,displayed_grades.pending_votes)
      IS DISTINCT FROM (EXCLUDED.scale,EXCLUDED.grade,EXCLUDED.source,EXCLUDED.official_grade,EXCLUDED.vote_count,EXCLUDED.distribution,
        EXCLUDED.feel,EXCLUDED.tags,EXCLUDED.pending_grade,EXCLUDED.pending_since,EXCLUDED.pending_votes) RETURNING summary_revision::text`,
      [climbId,scale,grade,next.source,official,votes.filter(v=>v.suggested_grade||v.grade_feel).length,distribution,feel,tags,
        next.pendingRank===null?null:values[next.pendingRank],next.pendingSince,next.pendingVotes]);
    if(changed.rowCount&&(previousRow||ranks.length||Object.keys(feel).length||Object.keys(tags).length||control))
      await appendCommunityEvent(client,{type:'climb.grade.changed',subjectId:climbId,climbId,revision:changed.rows[0].summary_revision});
    const before=previousRow?.grade??official??null,beforeSource=previousRow?.source??(official?'OFFICIAL':'NONE');
    if(before!==grade||beforeSource!==next.source){
      const reason=next.source==='LOCKED'?'LOCK':beforeSource==='LOCKED'?'UNLOCK':next.source==='CONSENSUS'?'CONSENSUS':previousRow&&previousRow.official_grade!==official?'OFFICIAL_CHANGED':reset?'RESET':'FALLBACK';
      await client.query(`INSERT INTO community.displayed_grade_revisions(climb_id,previous_grade,grade,source,vote_count,reason) VALUES($1,$2,$3,$4,$5,$6)`,
        [climbId,before,grade,next.source,ranks.length,reason]);
    }
  }
  /** Stability timers, rebinding and withdrawn climbs. Bounded per run. */
  async recomputeDue(){
    if(this.climbing){
      await requireClimbingCache(this.pool);
      const queued=(await this.pool.query('SELECT id FROM community.climbing_recompute_queue ORDER BY id LIMIT 100')).rows;
      for(const {id} of queued)await this.tx(async c=>{await this.recompute(c,id);await c.query('DELETE FROM community.climbing_recompute_queue WHERE id=$1',[id]);});
    }
    const due=(await this.pool.query(`SELECT climb_id FROM community.displayed_grades WHERE pending_grade IS NOT NULL
      UNION SELECT DISTINCT e.climb_id FROM community.logbook_entries e WHERE e.deleted_at IS NULL AND e.kind='ASCENT'
        AND NOT EXISTS(SELECT 1 FROM community.displayed_grades g WHERE g.climb_id=e.climb_id)
      ${this.climbing?'':"UNION SELECT g.climb_id FROM community.displayed_grades g WHERE g.updated_at<clock_timestamp()-interval '1 day'"} LIMIT 500`)).rows;
    for(const {climb_id} of due)await this.tx(async c=>this.recompute(c,await this.canonicalOf(c,climb_id)));
    return due.length;
  }

  // ---------- videos ----------
  async createUpload(entryId:string,raw:unknown,auth:CatalogAuthorization){
    const body=VideoUploadCreateSchema.parse(raw),owner=auth.actor.topomareUserId;
    return this.tx(async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7332))',[owner]);
      const entry=(await client.query('SELECT * FROM community.logbook_entries WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL',[Uuid.parse(entryId),owner])).rows[0];
      if(!entry)throw new ProjectionError('entry_unavailable',404);
      const existing=(await client.query('SELECT * FROM community.entry_videos WHERE id=$1',[body.id])).rows[0];
      if(existing){if(existing.owner_id!==owner||existing.entry_id!==entry.id||existing.declared_bytes!=body.byteSize)throw new ProjectionError('video_changed',409);return uploadView(existing);}
      if(rank(body.visibility)>rank(entry.visibility))throw new ProjectionError('A video cannot be more visible than its logbook entry',400);
      // Sending is limited to two at once; transcoding videos only count toward a wider bound.
      const usage=(await client.query(`SELECT count(*) FILTER(WHERE state='UPLOADING')::int pending,count(*) FILTER(WHERE state='PROCESSING')::int processing,count(*) FILTER(WHERE entry_id=$2)::int on_entry,
        coalesce(sum(coalesce(video_bytes,declared_bytes)) FILTER(WHERE state<>'FAILED'),0)::bigint bytes FROM community.entry_videos WHERE owner_id=$1 AND deleted_at IS NULL`,[owner,entry.id])).rows[0];
      if(usage.pending>=2)throw new ProjectionError('Finish your current uploads first',429);
      if(usage.processing>=6)throw new ProjectionError('Wait for your videos to finish processing',429);
      if(usage.on_entry>=6)throw new ProjectionError('An entry holds at most six videos',400);
      if(Number(usage.bytes)+body.byteSize>8*1024**3)throw new ProjectionError('Video storage is full: delete older videos first',413);
      const row=(await client.query(`INSERT INTO community.entry_videos(id,entry_id,owner_id,visibility,featurable,state,declared_bytes,declared_mime) VALUES($1,$2,$3,$4,$5,'UPLOADING',$6,$7) RETURNING *`,
        [body.id,entry.id,owner,body.visibility,body.featurable,body.byteSize,body.mimeType])).rows[0];
      await this.audit(client,auth.actor,'video.upload_started','community.entry-video',row.id,{entryId:entry.id,byteSize:body.byteSize,featurable:body.featurable});
      return uploadView(row);
    });
  }
  private async ownVideo(client:Querier,id:string,auth:CatalogAuthorization,lock=false){
    const row=(await client.query(`SELECT * FROM community.entry_videos WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL${lock?' FOR UPDATE':''}`,[Uuid.parse(id),auth.actor.topomareUserId])).rows[0];
    if(!row)throw new ProjectionError('video_unavailable',404);return row;
  }
  async putChunk(id:string,index:number,bytes:Buffer,auth:CatalogAuthorization){
    const row=await this.ownVideo(this.pool,id,auth),count=Math.ceil(Number(row.declared_bytes)/VIDEO_CHUNK_BYTES);
    if(row.state!=='UPLOADING')throw new ProjectionError('upload_closed',409);
    if(!Number.isInteger(index)||index<0||index>=count)throw new ProjectionError('chunk_out_of_range',400);
    const expected=index<count-1?VIDEO_CHUNK_BYTES:Number(row.declared_bytes)-VIDEO_CHUNK_BYTES*(count-1);
    if(!Buffer.isBuffer(bytes)||bytes.length!==expected)throw new ProjectionError('chunk_size_mismatch',400);
    await this.requireMedia().putChunk(row.id,index,bytes);
    return {received:index,chunkCount:count};
  }
  async completeUpload(id:string,auth:CatalogAuthorization){
    return this.tx(async client=>{
      const row=await this.ownVideo(client,id,auth,true);
      if(row.state!=='UPLOADING')return uploadView(row);
      await this.requireMedia().complete(row.id,{chunkCount:Math.ceil(Number(row.declared_bytes)/VIDEO_CHUNK_BYTES),byteSize:Number(row.declared_bytes)});
      const next=(await client.query(`UPDATE community.entry_videos SET state='PROCESSING' WHERE id=$1 RETURNING *`,[row.id])).rows[0];
      await this.audit(client,auth.actor,'video.uploaded','community.entry-video',row.id,{byteSize:Number(row.declared_bytes)});
      return uploadView(next);
    });
  }
  async getVideo(id:string,auth:CatalogAuthorization){return uploadView(await this.ownVideo(this.pool,id,auth));}
  async updateVideo(id:string,raw:unknown,auth:CatalogAuthorization){
    const body=VideoUpdateSchema.parse(raw);
    return this.tx(async client=>{
      const row=await this.ownVideo(client,id,auth,true);
      const next=(await client.query(`UPDATE community.entry_videos SET visibility=coalesce($2,visibility),featurable=coalesce($3,featurable) WHERE id=$1 RETURNING *`,[row.id,body.visibility??null,body.featurable??null])).rows[0];
      await this.audit(client,auth.actor,'video.updated','community.entry-video',row.id,body);
      const entry=(await client.query('SELECT climb_id FROM community.logbook_entries WHERE id=$1',[row.entry_id])).rows[0];
      await this.clearIneligibleOfficial(client,await this.canonicalOf(client,entry.climb_id),'consent_or_visibility_changed');
      return uploadView(next);
    });
  }
  async deleteVideo(id:string,auth:CatalogAuthorization){
    return this.tx(async client=>{
      const row=await this.ownVideo(client,id,auth,true);
      await client.query(`UPDATE community.entry_videos SET deleted_at=clock_timestamp(),quarantine_after=clock_timestamp()+interval '30 days' WHERE id=$1`,[row.id]);
      await client.query(`UPDATE community.video_reports SET resolved_at=clock_timestamp(),resolution='REMOVED_BY_OWNER' WHERE video_id=$1 AND resolved_at IS NULL`,[row.id]);
      await this.audit(client,auth.actor,'video.deleted','community.entry-video',row.id,{retentionDays:30});
      const entry=(await client.query('SELECT climb_id FROM community.logbook_entries WHERE id=$1',[row.entry_id])).rows[0];
      await this.clearIneligibleOfficial(client,await this.canonicalOf(client,entry.climb_id),'owner_deleted');
      if(row.state==='UPLOADING'||row.state==='PROCESSING')await this.media?.abort(row.id).catch(()=>undefined);
      return {deleted:true};
    });
  }
  /** Authorize playback. Returns the hash; bytes stream from the media service. */
  async playable(id:string,part:'video'|'poster',auth:CatalogAuthorization,curator:boolean){
    const row=(await this.pool.query(`SELECT v.*,e.climb_id FROM community.entry_videos v JOIN community.logbook_entries e ON e.id=v.entry_id
      WHERE v.id=$1 AND v.deleted_at IS NULL AND e.deleted_at IS NULL AND v.state='READY'`,[Uuid.parse(id)])).rows[0];
    const mine=row?.owner_id===auth.actor.topomareUserId;
    if(!row||!(mine||curator||(readable(row.visibility,auth)&&!row.hidden_at)))throw new ProjectionError('video_unavailable',404);
    if(!mine&&!(await this.climbVisible(row.climb_id,auth)))throw new ProjectionError('video_unavailable',404);
    return part==='video'?{sha256:row.video_sha256 as string,mimeType:'video/mp4'}:{sha256:row.poster_sha256 as string,mimeType:'image/jpeg'};
  }
  // Players issue many range requests; the climb's visibility is rechecked at most every five minutes.
  private visibleClimbs=new Map<string,number>();
  private async climbVisible(climbId:string,auth:CatalogAuthorization){
    if(this.climbing)return (await this.explorer(this.pool,auth).resolveVisible([climbId],auth.catalogVisibilities)).has(climbId);
    const key=climbId+'|'+[...auth.catalogVisibilities].sort().join(','),until=this.visibleClimbs.get(key);
    if(until&&until>Date.now())return true;
    const ok=(await new ExplorerService(this.pool).resolveVisible([climbId],auth.catalogVisibilities)).has(climbId);
    if(ok){if(this.visibleClimbs.size>5000)this.visibleClimbs.clear();this.visibleClimbs.set(key,Date.now()+300_000);}
    return ok;
  }
  async stream(sha256:string,range?:string){return this.requireMedia().open(sha256,range);}
  async report(id:string,raw:unknown,auth:CatalogAuthorization){
    const {reason}=VideoReportSchema.parse(raw);await this.playable(id,'video',auth,false);
    return this.tx(async client=>{
      await client.query(`INSERT INTO community.video_reports(id,video_id,reporter_id,reason) VALUES($1,$2,$3,$4) ON CONFLICT(video_id,reporter_id) DO NOTHING`,[randomUUID(),id,auth.actor.topomareUserId,reason]);
      await this.audit(client,auth.actor,'video.reported','community.entry-video',id,{});
      return {reported:true};
    });
  }
  /** Background: follow media processing; abandon stale uploads. */
  async syncProcessing(){
    if(!this.media)return 0;
    const rows=(await this.pool.query(`SELECT * FROM community.entry_videos WHERE deleted_at IS NULL AND (state='PROCESSING' OR (state='UPLOADING' AND created_at<clock_timestamp()-interval '24 hours'))
      ORDER BY updated_at LIMIT 50`)).rows;
    for(const row of rows){
      if(row.state==='UPLOADING'){await this.media.abort(row.id).catch(()=>undefined);
        await this.pool.query(`UPDATE community.entry_videos SET state='FAILED',error='Upload was not finished within 24 hours' WHERE id=$1 AND state='UPLOADING'`,[row.id]);continue;}
      const status=await this.media.status(row.id);
      if(status.state==='READY')await this.pool.query(`UPDATE community.entry_videos SET state='READY',video_sha256=$2,video_bytes=$3,width=$4,height=$5,duration_ms=$6,poster_sha256=$7,poster_bytes=$8,ready_at=clock_timestamp()
        WHERE id=$1 AND state='PROCESSING'`,[row.id,status.video.sha256,status.video.byteSize,status.video.width,status.video.height,status.video.durationMs,status.poster.sha256,status.poster.byteSize]);
      else if(status.state==='FAILED'||status.state==='MISSING')await this.pool.query(`UPDATE community.entry_videos SET state='FAILED',error=$2 WHERE id=$1 AND state='PROCESSING'`,[row.id,status.state==='FAILED'?status.error:'The uploaded file was lost; upload it again']);
    }
    return rows.length;
  }
  async retention(){
    await this.tx(retainCommunityEvents);
    const result=(await this.pool.query('SELECT community.reconcile_retention() r')).rows[0].r as {entries:number;unreferencedMedia:string[]};
    // Quarantine has elapsed and the audit event is recorded; a failed delete is retried by media reconciliation.
    for(const sha of result.unreferencedMedia)await this.media?.remove(sha).catch(()=>undefined);
    return result;
  }

  // ---------- curation ----------
  private async clearIneligibleOfficial(client:Querier,climbId:string,reason:string){
    const keys=await this.keys(client,climbId);
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7333))',[climbId]);
    const current=(await client.query(`SELECT s.*,v.id vid,v.deleted_at,v.hidden_at,v.featurable,v.visibility,v.state,e.deleted_at entry_deleted
      FROM community.official_beta_selections s LEFT JOIN community.entry_videos v ON v.id=s.video_id LEFT JOIN community.logbook_entries e ON e.id=v.entry_id
      WHERE s.climb_id=ANY($1::text[]) ORDER BY s.created_at DESC,s.revision DESC,s.id DESC LIMIT 1`,[keys])).rows[0];
    if(!current?.video_id)return;
    const eligible=!current.deleted_at&&!current.entry_deleted&&!current.hidden_at&&current.featurable&&current.visibility!=='PRIVATE'&&current.state==='READY';
    if(eligible)return;
    const revision=Number((await client.query('SELECT coalesce(max(revision),0)+1 revision FROM community.official_beta_selections WHERE climb_id=ANY($1::text[])',[keys])).rows[0].revision);
    await client.query(`INSERT INTO community.official_beta_selections(id,climb_id,video_id,revision,supersedes,actor_service,reason) VALUES($1,$2,NULL,$3,$4,'rockdb.community-beta',$5)`,
      [randomUUID(),climbId,revision,current.id,'Cleared automatically: '+reason]);
    await client.query(`INSERT INTO audit.events(actor_service,action,target_type,target_id,detail) VALUES('rockdb.community-beta','community.official_beta.cleared','community.climb',$1,$2::jsonb)`,
      [climbId,JSON.stringify({videoId:current.video_id,reason})]);
  }
  async selectOfficial(climbId:string,raw:unknown,auth:CatalogAuthorization){
    const body=OfficialBetaSelectSchema.parse(raw);
    return this.tx(async client=>{
      const item=await this.climb(client,climbId,auth);
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7333))',[item.id]);
      if(body.videoId){
        const keys=await this.keys(client,item.id);
        const v=(await client.query(`SELECT v.* FROM community.entry_videos v JOIN community.logbook_entries e ON e.id=v.entry_id WHERE v.id=$1 AND e.climb_id=ANY($2::text[])
          AND v.deleted_at IS NULL AND e.deleted_at IS NULL`,[body.videoId,keys])).rows[0];
        if(!v)throw new ProjectionError('video_unavailable',404);
        if(v.state!=='READY'||v.hidden_at)throw new ProjectionError('Only processed, visible videos can be official beta',409);
        if(!v.featurable)throw new ProjectionError('The climber has not allowed this video to be featured',409);
        if(v.visibility==='PRIVATE')throw new ProjectionError('Private videos cannot be official beta',409);
      }
      const keys=await this.keys(client,item.id);
      const last=(await client.query('SELECT id,revision,video_id FROM community.official_beta_selections WHERE climb_id=ANY($1::text[]) ORDER BY created_at DESC,revision DESC,id DESC LIMIT 1',[keys])).rows[0];
      if((last?.video_id??null)===body.videoId)return {revision:last?.revision??0,videoId:body.videoId};
      const revision=Number((await client.query('SELECT coalesce(max(revision),0)+1 revision FROM community.official_beta_selections WHERE climb_id=ANY($1::text[])',[keys])).rows[0].revision);
      await recordActorSnapshot(client as unknown as DatabasePool,auth.actor);
      await client.query(`INSERT INTO community.official_beta_selections(id,climb_id,video_id,revision,supersedes,selected_by,reason) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [randomUUID(),item.id,body.videoId,revision,last?.id??null,auth.actor.topomareUserId,body.reason]);
      await this.audit(client,auth.actor,body.videoId?'official_beta.selected':'official_beta.cleared','community.climb',item.id,{revision,videoId:body.videoId,reason:body.reason});
      return {revision,videoId:body.videoId};
    });
  }
  async hideVideo(id:string,raw:unknown,auth:CatalogAuthorization){
    const body=z.object({hidden:z.boolean(),reason:z.string().trim().min(3).max(500)}).strict().parse(raw);
    return this.tx(async client=>{
      const v=(await client.query('SELECT v.*,e.climb_id FROM community.entry_videos v JOIN community.logbook_entries e ON e.id=v.entry_id WHERE v.id=$1 AND v.deleted_at IS NULL FOR UPDATE OF v',[Uuid.parse(id)])).rows[0];
      if(!v)throw new ProjectionError('video_unavailable',404);
      await client.query(`UPDATE community.entry_videos SET hidden_at=CASE WHEN $2 THEN clock_timestamp() END,hidden_by=CASE WHEN $2 THEN $3::uuid END,hidden_reason=CASE WHEN $2 THEN $4 END WHERE id=$1`,
        [v.id,body.hidden,auth.actor.topomareUserId,body.reason]);
      await client.query(`UPDATE community.video_reports SET resolved_at=clock_timestamp(),resolved_by=$2,resolution=CASE WHEN $3 THEN 'HIDDEN' ELSE 'DISMISSED' END WHERE video_id=$1 AND resolved_at IS NULL`,[v.id,auth.actor.topomareUserId,body.hidden]);
      await this.audit(client,auth.actor,body.hidden?'video.hidden':'video.restored','community.entry-video',v.id,{reason:body.reason});
      await this.clearIneligibleOfficial(client,await this.canonicalOf(client,v.climb_id),'hidden_by_moderator');
      return {hidden:body.hidden};
    });
  }
  async ignoreVote(entryId:string,raw:unknown,auth:CatalogAuthorization){
    const body=VoteIgnoreSchema.parse(raw);
    return this.tx(async client=>{
      const e=(await client.query(`UPDATE community.logbook_entries SET vote_ignored_at=CASE WHEN $2 THEN clock_timestamp() END,vote_ignored_by=CASE WHEN $2 THEN $3::uuid END,
        vote_ignored_reason=CASE WHEN $2 THEN $4 END WHERE id=$1 AND deleted_at IS NULL AND kind='ASCENT' RETURNING climb_id`,[Uuid.parse(entryId),body.ignored,auth.actor.topomareUserId,body.reason])).rows[0];
      if(!e)throw new ProjectionError('entry_unavailable',404);
      await this.audit(client,auth.actor,body.ignored?'vote.ignored':'vote.restored','community.logbook-entry',entryId,{reason:body.reason});
      await this.recompute(client,await this.canonicalOf(client,e.climb_id));
      return {ignored:body.ignored};
    });
  }
  async gradeControl(climbId:string,raw:unknown,auth:CatalogAuthorization){
    const body=GradeControlSchema.parse(raw);
    return this.tx(async client=>{
      const item=await this.climb(client,climbId,auth);
      if(body.action==='LOCK'&&body.grade!==null){const scale=gradeScaleOf(item.details.gradeSystem,item.kind);
        if(!scale||gradeRank(body.grade,scale)===null)throw new ProjectionError('Use a grade from this climb’s scale',400);}
      await recordActorSnapshot(client as unknown as DatabasePool,auth.actor);
      await client.query(`INSERT INTO community.grade_controls(id,climb_id,action,grade,effective_on,actor_id,reason) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [randomUUID(),item.id,body.action,body.action==='LOCK'?body.grade:null,body.action==='RESET'?body.effectiveOn:null,auth.actor.topomareUserId,body.reason]);
      await this.audit(client,auth.actor,'grade.'+body.action.toLowerCase(),'community.climb',item.id,body);
      await this.recompute(client,item.id);
      return {ok:true};
    });
  }
  async curationQueue(auth:CatalogAuthorization){
    let allowed:string[]|null=null;
    if(this.climbing){
      const explorer=new ClimbingExplorer(this.climbing,auth.climbingCredential,this.pool),keys=new Set<string>();let revision:string|undefined;
      for(let offset=0;;offset+=1000){
        const page=await explorer.page({kind:'PROBLEM',mode:'FLAT',offset,limit:1000});
        if(revision!==undefined&&revision!==page.revision)throw new ProjectionError('climbing_changed_during_read',409);
        revision=page.revision;
        for(const item of page.items)for(const id of [item.id,...(Array.isArray(item.provenance.aliases)?item.provenance.aliases:[])])if(typeof id==='string')keys.add(id);
        if(offset+page.items.length>=page.total)break;
        if(offset>=50000||!page.items.length||keys.size>250000)throw new ProjectionError('community_scope_too_large',413);
      }
      allowed=[...keys];
    }
    const candidates=(await this.pool.query(`WITH current AS (SELECT DISTINCT ON(climb_id) climb_id,video_id FROM community.official_beta_selections ORDER BY climb_id,revision DESC)
      SELECT e.climb_id,max(e.climb_name) climb_name,max(array_to_string(e.climb_path,' › ')) path,count(v.id)::int videos,max(v.ready_at) latest,
        bool_or(c.video_id IS NOT NULL) has_official
      FROM community.entry_videos v JOIN community.logbook_entries e ON e.id=v.entry_id LEFT JOIN current c ON c.climb_id=e.climb_id
      WHERE v.state='READY' AND v.deleted_at IS NULL AND e.deleted_at IS NULL AND v.hidden_at IS NULL AND v.featurable AND v.visibility<>'PRIVATE'
        AND ($1::text[] IS NULL OR e.climb_id=ANY($1::text[]))
        AND (c.video_id IS NULL OR v.ready_at>(SELECT created_at FROM community.official_beta_selections s WHERE s.climb_id=e.climb_id ORDER BY revision DESC LIMIT 1))
      GROUP BY e.climb_id ORDER BY bool_or(c.video_id IS NOT NULL),max(v.ready_at) DESC LIMIT 200`,[allowed])).rows;
    const reports=(await this.pool.query(`SELECT r.video_id,count(*)::int reports,min(r.created_at) first_at,max(e.climb_id) climb_id,max(e.climb_name) climb_name,array_agg(r.reason ORDER BY r.created_at) reasons
      FROM community.video_reports r JOIN community.entry_videos v ON v.id=r.video_id JOIN community.logbook_entries e ON e.id=v.entry_id
      WHERE r.resolved_at IS NULL AND v.deleted_at IS NULL AND ($1::text[] IS NULL OR e.climb_id=ANY($1::text[]))
      GROUP BY r.video_id ORDER BY min(r.created_at) LIMIT 200`,[allowed])).rows;
    const pending=(await this.pool.query(`SELECT g.climb_id,g.grade,g.pending_grade,g.pending_since,g.vote_count,(SELECT max(climb_name) FROM community.logbook_entries e WHERE e.climb_id=g.climb_id) climb_name
      FROM community.displayed_grades g WHERE (g.pending_grade IS NOT NULL OR (g.source='CONSENSUS' AND g.official_grade IS NOT NULL AND g.grade<>g.official_grade))
        AND ($1::text[] IS NULL OR g.climb_id=ANY($1::text[])) ORDER BY g.updated_at DESC LIMIT 200`,[allowed])).rows;
    return {
      officialBeta:candidates.map(r=>({climbId:r.climb_id,climbName:r.climb_name,path:r.path,videos:r.videos,latestAt:iso(r.latest),hasOfficial:r.has_official})),
      reports:reports.map(r=>({videoId:r.video_id,reports:r.reports,firstAt:iso(r.first_at),climbId:r.climb_id,climbName:r.climb_name,reasons:r.reasons})),
      grades:pending.map(r=>({climbId:r.climb_id,climbName:r.climb_name,displayed:r.grade,pending:r.pending_grade,pendingSince:iso(r.pending_since),voteCount:r.vote_count})),
    };
  }
  private requireMedia(){if(!this.media)throw new ProjectionError('community_media_unavailable',503);return this.media;}
}

function officialGrade(item:GradeClimb):string|null{
  const d=item.details as Record<string,unknown>;
  const v=d.officialGradeValue??d.gradeValue??d.grade;
  return typeof v==='string'&&v.trim()?v.trim():null;
}
function uploadView(row:Row){
  return {id:row.id as string,entryId:row.entry_id as string,state:row.state as string,visibility:row.visibility as string,featurable:row.featurable as boolean,
    byteSize:Number(row.declared_bytes),chunkBytes:VIDEO_CHUNK_BYTES,chunkCount:Math.ceil(Number(row.declared_bytes)/VIDEO_CHUNK_BYTES),
    durationMs:row.duration_ms??null,width:row.width??null,height:row.height??null,error:row.error??null};
}

export function startLogbookWork(service:LogbookService,onError:(e:unknown)=>void){
  let pending:Promise<unknown>|undefined,ticks=0;
  const timer=setInterval(()=>{if(pending)return;ticks++;
    pending=(async()=>{await service.syncProcessing();if(ticks%10===1)await service.recomputeDue();if(ticks%720===1)await service.retention();})()
      .catch(onError).finally(()=>{pending=undefined;});},15_000);
  timer.unref();
  return async()=>{clearInterval(timer);await pending;};
}
export type GradeScaleName=GradeScale;
