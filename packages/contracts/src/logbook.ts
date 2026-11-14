import {z} from 'zod';
import {CommunityQualitySchema} from './community-events.js';
import {FRENCH_ROUTE_GRADES,frenchRouteRank} from '@topomare/rockexplorer/climbing/route-grades';
import {ExplorerIdSchema} from './explorer.js';
import {FONT_GRADES,fontGradeRank} from './collections.js';

/**
 * Personal logbook, beta videos and community grades.
 *
 * Logbook entries are account-owned RockDB data keyed by the opaque Platform
 * user ID. They never change catalog facts: the guidebook grade stays recorded
 * as delivered, and the displayed grade is a separate RockDB-derived value that
 * always carries its source.
 */

export const LOGBOOK_ENTRY_KINDS=['ASCENT','ATTEMPT','BETA_DEMO'] as const;
export const ASCENT_STYLES=['ONSIGHT','FLASH','REDPOINT','PINKPOINT','REPEAT','TOPROPE','SEND'] as const;
export const GRADE_FEELS=['SOFT','FAIR','HARD'] as const;
export const CLIMB_TAGS=['HEIGHT_DEPENDENT','REACHY','CONDITION_DEPENDENT','BETA_DEPENDENT'] as const;
export const LOGBOOK_VISIBILITIES=['PRIVATE','MEMBERS','PUBLIC'] as const;
export const VIDEO_STATES=['UPLOADING','PROCESSING','READY','FAILED'] as const;

/** French sport/route scale, ordered. Boulders use FONT_GRADES. */
export const FRENCH_GRADES=FRENCH_ROUTE_GRADES;
export type GradeScale='FONT'|'FRENCH';

export function gradeScaleOf(system:unknown,kind?:string):GradeScale|null{
  const s=typeof system==='string'?system.trim().toUpperCase():'';
  if(!s)return kind===undefined||kind==='PROBLEM'||kind==='BOULDER_PROBLEM'?'FONT':kind==='ROUTE'||kind==='PITCH'?'FRENCH':null;
  if(['FONT','FONTAINEBLEAU','FB'].includes(s))return 'FONT';
  if(['FRENCH','FR','SPORT_FRENCH','FRENCH_SPORT'].includes(s))return 'FRENCH';
  return null;
}
export function gradeScaleValues(scale:GradeScale):readonly string[]{return scale==='FONT'?FONT_GRADES:FRENCH_GRADES;}
export function gradeRank(value:unknown,scale:GradeScale):number|null{
  if(typeof value!=='string')return null;
  if(scale==='FONT')return fontGradeRank(value);
  return frenchRouteRank(value.trim().toLowerCase().replace(/^f\s*/u,''))??null;
}

const Uuid=z.string().uuid();
const IsoDate=z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).refine(v=>!Number.isNaN(Date.parse(v+'T00:00:00Z')),'Use a calendar date');

export const ROPED_ROLES=['LEAD','FOLLOW','ALTERNATING'] as const;
export const RopedLogSchema=z.object({completion:z.enum(['COMPLETE','PARTIAL']).default('COMPLETE'),
  role:z.enum(ROPED_ROLES).nullable().default(null),
  pitches:z.array(z.object({pitchId:ExplorerIdSchema,role:z.enum(['LEAD','FOLLOW']),completed:z.boolean(),
    style:z.enum(ASCENT_STYLES).nullable().default(null)}).strict()).max(100).default([]),
}).strict().refine(v=>new Set(v.pitches.map(p=>p.pitchId)).size===v.pitches.length,'Log each pitch once');
export type RopedLog=z.infer<typeof RopedLogSchema>;
/** Legacy defaults do not change the hash of a queued pre-upgrade create. */
export function logbookPayload(input:LogbookEntryInput){
  const {completion,role,pitches,countPrivateQualityVote,...legacy}=input;
  return {...legacy,...(countPrivateQualityVote?{countPrivateQualityVote}:{}),...(completion==='PARTIAL'?{completion}:{}),...(role?{role}:{}),...(pitches.length?{pitches}:{})};
}

/** Client-generated IDs make offline replays idempotent. */
export const LogbookEntryInputSchema=z.object({
  climbId:ExplorerIdSchema,
  completion:z.enum(['COMPLETE','PARTIAL']).default('COMPLETE'),role:z.enum(ROPED_ROLES).nullable().default(null),
  pitches:RopedLogSchema.innerType().shape.pitches,
  kind:z.enum(LOGBOOK_ENTRY_KINDS),
  style:z.enum(ASCENT_STYLES).nullable().default(null),
  climbedOn:IsoDate,
  attempts:z.number().int().min(1).max(999).nullable().default(null),
  highPoint:z.string().trim().max(200).nullable().default(null),
  suggestedGrade:z.string().trim().min(1).max(20).nullable().default(null),
  gradeFeel:z.enum(GRADE_FEELS).nullable().default(null),
  stars:z.number().int().min(0).max(3).nullable().default(null),
  comment:z.string().trim().max(2000).default(''),
  tags:z.array(z.enum(CLIMB_TAGS)).max(CLIMB_TAGS.length).default([]).transform(t=>[...new Set(t)].sort()),
  visibility:z.enum(LOGBOOK_VISIBILITIES).default('MEMBERS'),
  /** Opt-in: a PRIVATE ascent may still count, anonymously, in the grade vote. */
  countPrivateVote:z.boolean().default(false),
  countPrivateQualityVote:z.boolean().default(false),
}).strict().superRefine((e,c)=>{
  if(new Set(e.pitches.map(p=>p.pitchId)).size!==e.pitches.length)c.addIssue({code:'custom',path:['pitches'],message:'Log each pitch once'});
  if(e.completion==='PARTIAL'&&(e.suggestedGrade!==null||e.gradeFeel!==null||e.countPrivateVote))c.addIssue({code:'custom',message:'Only a complete ascent can vote on the whole climb'});
  if(e.countPrivateQualityVote&&(e.kind!=='ASCENT'||e.completion!=='COMPLETE'||e.visibility!=='PRIVATE'||e.stars===null))
    c.addIssue({code:'custom',path:['countPrivateQualityVote'],message:'Private quality participation needs a rated, complete private ascent'});
  if(e.completion==='COMPLETE'&&e.kind==='ASCENT'&&e.pitches.some(p=>!p.completed))c.addIssue({code:'custom',message:'A complete ascent includes every logged pitch'});
  if(e.kind==='ASCENT'&&!e.style)c.addIssue({code:'custom',path:['style'],message:'Choose how you climbed it'});
  if(e.kind!=='ASCENT'){
    for(const k of ['style','suggestedGrade','gradeFeel','stars'] as const)if(e[k]!==null)c.addIssue({code:'custom',path:[k],message:'Only ascents carry a style, grade vote or stars'});
  }
  if(e.kind!=='ATTEMPT'&&e.highPoint)c.addIssue({code:'custom',path:['highPoint'],message:'Only attempts record a high point'});
  if(Date.parse(e.climbedOn+'T00:00:00Z')>Date.now()+36*3600_000)c.addIssue({code:'custom',path:['climbedOn'],message:'Date is in the future'});
});
export type LogbookEntryInput=z.infer<typeof LogbookEntryInputSchema>;

export const LogbookEntryPutSchema=z.object({
  entry:LogbookEntryInputSchema,
  /** 0 creates; otherwise the version being replaced. */
  version:z.number().int().min(0),
}).strict();

export const EntryVideoSummarySchema=z.object({
  id:Uuid,entryId:Uuid,state:z.enum(VIDEO_STATES),visibility:z.enum(LOGBOOK_VISIBILITIES),featurable:z.boolean(),
  durationMs:z.number().int().nullable(),width:z.number().int().nullable(),height:z.number().int().nullable(),
  error:z.string().nullable(),hidden:z.boolean(),official:z.boolean(),createdAt:z.string(),
});
export type EntryVideoSummary=z.infer<typeof EntryVideoSummarySchema>;

export const LogbookEntrySchema=z.object({
  id:Uuid,climbId:ExplorerIdSchema,climbRef:ExplorerIdSchema,climbName:z.string(),climbPath:z.array(z.string()),
  /** False when the climb is withdrawn or no longer visible to the reader. */
  climbListed:z.boolean(),
  /** The climb's displayed grade and scale, for the logbook pyramid; null when not listed. */
  climbGrade:z.string().nullable().default(null),climbGradeScale:z.enum(['FONT','FRENCH']).nullable().default(null),
  kind:z.enum(LOGBOOK_ENTRY_KINDS),style:z.enum(ASCENT_STYLES).nullable(),climbedOn:z.string(),
  completion:z.enum(['COMPLETE','PARTIAL']).default('COMPLETE'),role:z.enum(ROPED_ROLES).nullable().default(null),
  pitches:RopedLogSchema.innerType().shape.pitches,
  attempts:z.number().int().nullable(),highPoint:z.string().nullable(),suggestedGrade:z.string().nullable(),
  gradeFeel:z.enum(GRADE_FEELS).nullable(),stars:z.number().int().nullable(),comment:z.string(),
  tags:z.array(z.enum(CLIMB_TAGS)),visibility:z.enum(LOGBOOK_VISIBILITIES),countPrivateVote:z.boolean(),
  countPrivateQualityVote:z.boolean().default(false),
  owner:z.object({id:Uuid,displayName:z.string()}),mine:z.boolean(),
  voteIgnored:z.boolean(),version:z.number().int().positive(),createdAt:z.string(),updatedAt:z.string(),
  videos:z.array(EntryVideoSummarySchema),
});
export type LogbookEntry=z.infer<typeof LogbookEntrySchema>;

export const VideoUploadCreateSchema=z.object({
  id:Uuid,
  byteSize:z.number().int().min(1).max(1024**3),
  mimeType:z.string().regex(/^video\/[a-z0-9.+-]{1,60}$/u),
  visibility:z.enum(LOGBOOK_VISIBILITIES),
  featurable:z.boolean().default(false),
}).strict();
export const VIDEO_CHUNK_BYTES=8*1024*1024;
export const VIDEO_MAX_DURATION_SECONDS=180;
export const VideoUpdateSchema=z.object({visibility:z.enum(LOGBOOK_VISIBILITIES).optional(),featurable:z.boolean().optional()}).strict();
export const VideoReportSchema=z.object({reason:z.string().trim().min(3).max(500)}).strict();

export const OfficialBetaSchema=z.object({
  revision:z.number().int().positive(),videoId:Uuid,entryId:Uuid,entryKind:z.enum(LOGBOOK_ENTRY_KINDS),
  climber:z.string(),selectedBy:z.string(),selectedAt:z.string(),reason:z.string().nullable(),
});
export const OfficialBetaSelectSchema=z.object({videoId:Uuid.nullable(),reason:z.string().trim().max(500).nullable().default(null)}).strict();

export const GRADE_CONSENSUS_RULES={minimumVotes:5,stabilityVotes:2,stabilityDays:7} as const;

export const CommunityGradeSchema=z.object({
  scale:z.enum(['FONT','FRENCH']).nullable(),
  /** The grade every view shows. */
  displayed:z.string().nullable(),
  source:z.enum(['CONSENSUS','OFFICIAL','LOCKED','NONE']),
  official:z.string().nullable(),
  voteCount:z.number().int().nonnegative(),
  /** Withheld below the minimum vote count so a vote cannot be attributed. */
  distribution:z.record(z.number().int()).nullable(),
  feel:z.record(z.number().int()).nullable(),
  tags:z.record(z.number().int()),
  pending:z.object({grade:z.string(),since:z.string(),votesNeeded:z.number().int(),availableOn:z.string()}).nullable(),
  locked:z.object({grade:z.string().nullable(),by:z.string(),reason:z.string(),at:z.string()}).nullable(),
  resetOn:z.string().nullable(),
  updatedAt:z.string().nullable(),
});
export type CommunityGrade=z.infer<typeof CommunityGradeSchema>;

export const GradeControlSchema=z.discriminatedUnion('action',[
  z.object({action:z.literal('LOCK'),grade:z.string().trim().min(1).max(20).nullable(),reason:z.string().trim().min(3).max(500)}).strict(),
  z.object({action:z.literal('UNLOCK'),reason:z.string().trim().min(3).max(500)}).strict(),
  z.object({action:z.literal('RESET'),effectiveOn:IsoDate,reason:z.string().trim().min(3).max(500)}).strict(),
]);
export const VoteIgnoreSchema=z.object({ignored:z.boolean(),reason:z.string().trim().min(3).max(500)}).strict();

export const ClimbCommunitySchema=z.object({
  climbId:ExplorerIdSchema,grade:CommunityGradeSchema,officialBeta:OfficialBetaSchema.nullable(),
  quality:CommunityQualitySchema,
  ascents:z.array(LogbookEntrySchema),attempts:z.array(LogbookEntrySchema),
  ascentCount:z.number().int().nonnegative(),canCurate:z.boolean(),
});
export type ClimbCommunity=z.infer<typeof ClimbCommunitySchema>;

export interface GradeVote{rank:number;feel:typeof GRADE_FEELS[number]|null}
export interface ConsensusState{displayedRank:number|null;source:'CONSENSUS'|'OFFICIAL'|'LOCKED'|'NONE';pendingRank:number|null;pendingSince:Date|null;pendingVotes:number|null}

/**
 * Median with ties resolved toward the official grade. An even split between
 * two grades therefore never moves the grade away from the guidebook.
 */
export function consensusMedian(ranks:number[],officialRank:number|null):number|null{
  if(!ranks.length)return null;
  const sorted=[...ranks].sort((a,b)=>a-b),mid=sorted.length>>1;
  if(sorted.length%2)return sorted[mid]!;
  const low=sorted[mid-1]!,high=sorted[mid]!;
  if(low===high)return low;
  if(officialRank===null)return low;
  return Math.abs(high-officialRank)<Math.abs(low-officialRank)?high:low;
}

/**
 * The displayed-grade state machine. Pure, so the API, tests and the offline
 * client agree. Stability prevents a grade from flipping on each new vote.
 */
export function nextConsensusState(input:{votes:number[];officialRank:number|null;lockedRank?:number|null|undefined;locked:boolean;
  previous:ConsensusState;now:Date;rules?:typeof GRADE_CONSENSUS_RULES}):ConsensusState{
  const rules=input.rules??GRADE_CONSENSUS_RULES,{previous,now}=input;
  if(input.locked)return {displayedRank:input.lockedRank??input.officialRank??null,source:'LOCKED',pendingRank:null,pendingSince:null,pendingVotes:null};
  const fallback:ConsensusState={displayedRank:input.officialRank,source:input.officialRank===null?'NONE':'OFFICIAL',pendingRank:null,pendingSince:null,pendingVotes:null};
  if(input.votes.length<rules.minimumVotes)return fallback;
  const median=consensusMedian(input.votes,input.officialRank)!;
  // First crossing of the threshold adopts the consensus immediately.
  if(previous.source!=='CONSENSUS'||previous.displayedRank===null)return {displayedRank:median,source:'CONSENSUS',pendingRank:null,pendingSince:null,pendingVotes:null};
  if(median===previous.displayedRank)return {...previous,pendingRank:null,pendingSince:null,pendingVotes:null};
  if(previous.pendingRank!==median||!previous.pendingSince||previous.pendingVotes===null)
    return {...previous,pendingRank:median,pendingSince:now,pendingVotes:input.votes.length};
  const heldVotes=input.votes.length-previous.pendingVotes>=rules.stabilityVotes;
  const heldDays=now.getTime()-previous.pendingSince.getTime()>=rules.stabilityDays*86_400_000;
  if(heldVotes&&heldDays)return {displayedRank:median,source:'CONSENSUS',pendingRank:null,pendingSince:null,pendingVotes:null};
  return previous;
}
