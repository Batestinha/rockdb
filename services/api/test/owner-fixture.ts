import {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {newHumanRecord,resolveRecordState} from '@topomare/rockexplorer/climbing/record-state';
import {completePhysicalHierarchy} from '@topomare/rockexplorer/climbing/automatic-hierarchy';
import {aggregateVotes,CommunityVoteEventV1Schema,ConsensusHistoryEventV1Schema,type CommunityVoteEventV1} from '@topomare/rockexplorer/climbing/ratings';
import type {Pool} from 'pg';

/** Synthetic owner transport using the released owner rules. PostgreSQL still
 * exercises the real private logbook, alias cache, outbox and delivery paths. */
export function ownerFixture(records:ClimbingRecord[],aliases=new Map<string,string>()){
  const states=new Map(records.map(r=>[r.id,newHumanRecord(ClimbingRecordSchema.parse(r))]));
  for(const [id,state] of completePhysicalHierarchy(states,(kind,parts)=>kind+':'+parts.join(':')))states.set(id,state);
  const votes:CommunityVoteEventV1[]=[],hidden=new Set<string>(),receipts=new Map<string,unknown>();
  const index=()=>new ClimbingExplorerIndex([...states.values()].map(s=>({record:s.record,createdByHuman:s.createdByHuman,
    updatedAt:'2026-11-17T00:00:00Z'})),aliases,'fixture');
  const canonical=(id:string)=>aliases.get(id)??id;
  const historical=new Set<string>();
  const item=(id:string)=>{
    const row=hidden.has(canonical(id))?null:index().item(id);
    if(row&&historical.has(row.id))row.details.routeHistory={status:'DESTROYED',reason:'Fixture',guide:'Source'};
    return row??null;
  };
  const client=new ClimbingClient('https://owner.fixture','x'.repeat(43),async(raw,options)=>{
    const path=new URL(String(raw)),json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
    if(path.pathname.endsWith('/community-votes')){
      const rawEvent=JSON.parse(String(options?.body)),event=rawEvent.contract==='rocksuite.community-vote.v1'?
        CommunityVoteEventV1Schema.parse(rawEvent):ConsensusHistoryEventV1Schema.parse(rawEvent);
      const prior=receipts.get(event.eventId);if(prior)return json(prior);
      const id=canonical(event.climbId),state=states.get(id);
      if(!state)return json({error:'climbing_unavailable'},404);
      if(event.contract==='rocksuite.community-vote.v1'){
        votes.push({...event,climbId:id});
        state.ratingAuthority=aggregateVotes(votes.filter(v=>v.climbId===id),state.record.kind==='PROBLEM'?'FONT':'FRENCH',state.ratingAuthority);
      }else state.ratingAuthority={...state.ratingAuthority,grade:state.ratingAuthority?.grade??null,quality:state.ratingAuthority?.quality??null,
        gradeEverEstablished:Boolean(state.ratingAuthority?.gradeEverEstablished||event.gradeEverEstablished),
        qualityEverEstablished:Boolean(state.ratingAuthority?.qualityEverEstablished||event.qualityEverEstablished)};
      state.record=resolveRecordState(state);
      const receipt={contract:'rocksuite.community-vote-receipt.v1',eventId:event.eventId,climbId:id,revision:state.record.revision,replayed:false};
      receipts.set(event.eventId,receipt);return json(receipt);
    }
    if(!new Headers(options?.headers).get('x-topomare-climbing-credential'))return json({error:'credential_required'},401);
    if(path.pathname.endsWith('/explorer'))return json(index().page(Object.fromEntries(path.searchParams)));
    if(path.pathname.endsWith('/resolve'))return json({revision:'fixture',items:JSON.parse(path.searchParams.get('ids')!).map((id:string)=>({id,record:item(id)}))});
    if(path.pathname.endsWith('/evidence')){
      const id=decodeURIComponent(path.pathname.split('/').at(-2)!),r=item(id);
      return r?json({id:r.id,revision:r.revision,facts:[]}):json({error:'climbing_unavailable'},404);
    }
    const r=item(path.searchParams.get('id')!);return r?json(r):json({error:'climbing_unavailable'},404);
  });
  async function cache(pool:Pool){
    for(const state of states.values()){
      const r=state.record;
      await pool.query(`INSERT INTO community.climbing_cache(id,revision,available,aliases,kind,grade) VALUES($1,$2,true,$3,$4,$5)
        ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,available=true,aliases=excluded.aliases,kind=excluded.kind,grade=excluded.grade`,
        [r.id,r.revision,[r.id,...[...aliases].filter(([,target])=>target===r.id).map(([alias])=>alias)],r.kind,JSON.stringify(r.grade)]);
    }
    await pool.query('UPDATE community.climbing_cache_state SET ready=true,refreshed_at=clock_timestamp() WHERE singleton');
  }
  return {client,states,votes,hidden,historical,item,cache};
}

export const fixtureRecord=(id:string,kind:ClimbingRecord['kind'],parentId:string|null=null,grade:string|null=null)=>ClimbingRecordSchema.parse({
  id,revision:1,kind,parentId,name:kind+' '+id.slice(-8),description:'',visibility:'PUBLIC',stage:'DEVELOPMENT_ADVANCED',generated:false,
  spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
  sources:[],characteristics:[],media:[],establishment:[],grade:grade?{system:kind==='PROBLEM'?'Font':'French',value:grade}:null,
  sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
