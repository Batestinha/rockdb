import type {PoolClient} from 'pg';
import {COMMUNITY_QUALITY_RULES,type CommunityQuality} from '@topomare/rockdb-contracts';
import {appendCommunityEvent} from './community-events.js';
type Db=Pick<PoolClient,'query'>;
type Row=Record<string,any>;

export async function recordQualityOpinion(db:Db,row:Row){
  // An unrated new repeat is not an instruction to clear a prior opinion.
  const current=(await db.query('SELECT 1 FROM community.quality_opinions WHERE entry_id=$1',[row.id])).rowCount;
  if(!current&&(row.kind!=='ASCENT'||row.stars===null||row.roped_log?.completion==='PARTIAL'))return;
  const withdrawn=Boolean(row.deleted_at||row.kind!=='ASCENT'||row.roped_log?.completion==='PARTIAL'||row.stars===null);
  await db.query(`INSERT INTO community.quality_opinions(entry_id,owner_id,climb_id,climbed_on,stars,visibility,private_consent,withdrawn)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(entry_id) DO UPDATE SET climb_id=excluded.climb_id,climbed_on=excluded.climbed_on,
      stars=excluded.stars,visibility=excluded.visibility,private_consent=excluded.private_consent,withdrawn=excluded.withdrawn,
      changed_at=CASE WHEN NOT excluded.withdrawn AND excluded.stars IS NOT NULL AND
        (quality_opinions.stars IS DISTINCT FROM excluded.stars OR quality_opinions.withdrawn)
        THEN clock_timestamp() ELSE quality_opinions.changed_at END
    WHERE (quality_opinions.climb_id,quality_opinions.climbed_on,quality_opinions.stars,quality_opinions.visibility,quality_opinions.private_consent,quality_opinions.withdrawn)
      IS DISTINCT FROM (excluded.climb_id,excluded.climbed_on,excluded.stars,excluded.visibility,excluded.private_consent,excluded.withdrawn)`,
    [row.id,row.owner_id,row.climb_id,row.climbed_on,withdrawn?null:row.stars,row.visibility,row.count_private_quality_vote,withdrawn]);
}
export async function recomputeQuality(db:Db,climbId:string,keys:string[],available=true){
  // Choose the current opinion BEFORE checking consent/withdrawal. Otherwise an
  // old public rating would silently reappear when a newer one is withdrawn.
  const rows=available?(await db.query(`WITH current AS (
    SELECT DISTINCT ON(owner_id) * FROM community.quality_opinions WHERE climb_id=ANY($1::text[])
    ORDER BY owner_id,climbed_on DESC,changed_at DESC,entry_id DESC)
    SELECT stars,count(*)::int n FROM current WHERE NOT withdrawn AND stars IS NOT NULL AND (visibility<>'PRIVATE' OR private_consent)
    GROUP BY stars`,[keys])).rows:[];
  const distribution:Record<string,number>={'0':0,'1':0,'2':0,'3':0};let sum=0,voteCount=0;
  for(const row of rows){distribution[String(row.stars)]=row.n;sum+=row.stars*row.n;voteCount+=row.n;}
  if(!voteCount&&!(await db.query('SELECT 1 FROM community.quality_summaries WHERE climb_id=$1',[climbId])).rowCount)return;
  const result=await db.query(`INSERT INTO community.quality_summaries(climb_id,vote_count,distribution,mean) VALUES($1,$2,$3,$4)
    ON CONFLICT(climb_id) DO UPDATE SET vote_count=excluded.vote_count,distribution=excluded.distribution,mean=excluded.mean,
      revision=quality_summaries.revision+1,updated_at=clock_timestamp()
    WHERE (quality_summaries.vote_count,quality_summaries.distribution,quality_summaries.mean)
      IS DISTINCT FROM (excluded.vote_count,excluded.distribution,excluded.mean) RETURNING revision::text`,
    [climbId,voteCount,JSON.stringify(distribution),voteCount?sum/voteCount:null]);
  if(result.rowCount)await appendCommunityEvent(db,{type:'climb.quality.changed',subjectId:climbId,climbId,revision:result.rows[0].revision});
}
export async function communityQuality(db:Db,climbId:string):Promise<CommunityQuality>{
  const row=(await db.query('SELECT * FROM community.quality_summaries WHERE climb_id=$1',[climbId])).rows[0];
  const count=row?.vote_count??0,enough=count>=COMMUNITY_QUALITY_RULES.minimumVotes;
  return {scale:3,voteCount:count,mean:enough?row.mean:null,distribution:enough?row.distribution:null,
    status:!count?'UNRATED':enough?'RATED':'INSUFFICIENT_VOTES',revision:String(row?.revision??0),
    updatedAt:row?new Date(row.updated_at).toISOString():null,calculationVersion:1};
}
