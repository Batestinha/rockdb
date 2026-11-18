import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {CommunityVoteEventV1Schema,voteGradeRank,type GradeScale} from '@topomare/rockexplorer/climbing/ratings';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';

/** One current eligible vote per person and field. No logbook content crosses
 * the boundary; null clears the person's field after withdrawal/consent changes. */
export async function enqueueOwnerVotes(db:Pick<PoolClient,'query'>,climbId:string,aliases:readonly string[],scale:GradeScale){
  const rows=(await db.query(`SELECT DISTINCT ON(owner_id) owner_id,
    (SELECT suggested_grade FROM community.logbook_entries g WHERE g.owner_id=e.owner_id AND g.climb_id=ANY($1::text[])
      AND g.kind='ASCENT' AND coalesce(g.roped_log->>'completion','COMPLETE')='COMPLETE' AND g.deleted_at IS NULL
      AND g.vote_ignored_at IS NULL AND (g.visibility<>'PRIVATE' OR g.count_private_vote) AND g.suggested_grade IS NOT NULL
      ORDER BY g.climbed_on DESC,g.updated_at DESC,g.id DESC LIMIT 1) grade,
    (SELECT stars FROM community.logbook_entries q WHERE q.owner_id=e.owner_id AND q.climb_id=ANY($1::text[])
      AND q.kind='ASCENT' AND coalesce(q.roped_log->>'completion','COMPLETE')='COMPLETE' AND q.deleted_at IS NULL
      AND q.vote_ignored_at IS NULL AND (q.visibility<>'PRIVATE' OR q.count_private_vote) AND q.stars IS NOT NULL
      ORDER BY q.climbed_on DESC,q.updated_at DESC,q.id DESC LIMIT 1) quality
    FROM community.logbook_entries e WHERE climb_id=ANY($1::text[]) ORDER BY owner_id`,[aliases])).rows;
  const previous=(await db.query('SELECT voter_id,content FROM community.owner_votes WHERE climb_id=$1',[climbId])).rows;
  const old=new Map(previous.map(row=>[row.voter_id,row.content]));
  const current=new Map(rows.map(row=>[row.owner_id,{grade:row.grade!==null&&voteGradeRank(row.grade,scale)!==null?row.grade:null,
    quality:row.quality===null?null:Number(row.quality),scale,identityKeys:[...aliases].sort()}]));
  for(const voterId of new Set([...old.keys(),...current.keys()])){
    const content=current.get(voterId)??{grade:null,quality:null,scale,identityKeys:[...aliases].sort()};
    if(canonicalValue(content)===canonicalValue(old.get(voterId)))continue;
    if(!old.has(voterId)&&content.grade===null&&content.quality===null)continue;
    const revision=Number((await db.query(`INSERT INTO community.owner_votes(climb_id,voter_id,content) VALUES($1,$2,$3)
      ON CONFLICT(climb_id,voter_id) DO UPDATE SET content=excluded.content,revision=nextval('community.owner_vote_revision') RETURNING revision`,
      [climbId,voterId,JSON.stringify(content)])).rows[0].revision);
    const eligible=content.grade!==null||content.quality!==null;
    const {identityKeys:_,...values}=content;
    const payload=CommunityVoteEventV1Schema.parse({contract:'rocksuite.community-vote.v1',eventId:randomUUID(),climbId,voterId,revision,
      operation:eligible?'UPSERT':'WITHDRAW',eligibleCompletedAscent:eligible,consented:eligible,...values});
    await db.query('INSERT INTO community.owner_vote_outbox(event_id,revision,payload) VALUES($1,$2,$3)',[payload.eventId,revision,JSON.stringify(payload)]);
  }
}
/** Delivery is idempotent and acknowledgement-bound. The owner transaction
 * commits before this receipt; interruption leaves exactly the same event queued. */
export async function deliverOwnerVotes(db:Pick<PoolClient,'query'>,client:Pick<ClimbingClient,'communityVote'>){
  const events=(await db.query('SELECT event_id,payload FROM community.owner_vote_outbox WHERE delivered_at IS NULL ORDER BY revision LIMIT 50')).rows;
  for(const row of events){
    const receipt=await client.communityVote(row.payload);
    if(receipt.eventId!==row.event_id)throw Error('Owner vote receipt mismatch');
    await db.query('UPDATE community.owner_vote_outbox SET delivered_at=clock_timestamp() WHERE event_id=$1 AND delivered_at IS NULL',[row.event_id]);
  }
  return events.length===50;
}
