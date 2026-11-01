import {z} from 'zod';
import {apiRequest} from '@topomare/rockdb-web-ui';
import {ClimbCommunitySchema,LogbookEntrySchema,LOGBOOK_VISIBILITIES,VIDEO_STATES,type LogbookEntry,type LogbookEntryInput} from '@topomare/rockdb-contracts';
import {catalogRequest,CatalogRequestError} from './catalog-request.js';
import {t} from './i18n.js';

/** RockDB logbook, entry video and community API. Every call goes through catalogRequest (CSRF, size and time bounds). */
type Visibility=typeof LOGBOOK_VISIBILITIES[number];
const json=(method:string,body?:unknown):RequestInit=>({method,...(body!==undefined?{headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});

export const UploadViewSchema=z.object({id:z.string().uuid(),entryId:z.string().uuid(),state:z.enum(VIDEO_STATES),visibility:z.enum(LOGBOOK_VISIBILITIES),featurable:z.boolean(),
  byteSize:z.number().int(),chunkBytes:z.number().int().positive(),chunkCount:z.number().int().nonnegative(),durationMs:z.number().int().nullable(),
  width:z.number().int().nullable(),height:z.number().int().nullable(),error:z.string().nullable()}).passthrough();
export type UploadView=z.infer<typeof UploadViewSchema>;

export const CurationQueueSchema=z.object({
  officialBeta:z.array(z.object({climbId:z.string(),climbName:z.string().nullable(),path:z.string().nullable(),videos:z.number(),latestAt:z.string().nullable(),hasOfficial:z.boolean()})),
  reports:z.array(z.object({videoId:z.string().uuid(),reports:z.number(),firstAt:z.string().nullable(),climbId:z.string().nullable(),climbName:z.string().nullable(),reasons:z.array(z.string())})),
  grades:z.array(z.object({climbId:z.string(),climbName:z.string().nullable(),displayed:z.string().nullable(),pending:z.string().nullable(),pendingSince:z.string().nullable(),voteCount:z.number()})),
});
export type CurationQueue=z.infer<typeof CurationQueueSchema>;

export const videoStreamUrl=(id:string)=>`/api/v1/logbook/videos/${encodeURIComponent(id)}/stream`;
export const videoPosterUrl=(id:string)=>`/api/v1/logbook/videos/${encodeURIComponent(id)}/poster`;

export const logbookApi={
  async listMine(climbId?:string,signal?:AbortSignal){
    const q=new URLSearchParams(climbId?{climbId}:{});
    return z.object({entries:z.array(LogbookEntrySchema)}).parse(await catalogRequest('/v1/logbook/entries'+(climbId?'?'+q:''),signal?{signal}:{})).entries;
  },
  async putEntry(id:string,entry:LogbookEntryInput,version:number){return LogbookEntrySchema.parse(await catalogRequest(`/v1/logbook/entries/${id}`,json('PUT',{entry,version})));},
  async deleteEntry(id:string){await catalogRequest(`/v1/logbook/entries/${id}`,json('DELETE'));},
  async community(climbId:string,signal?:AbortSignal){return ClimbCommunitySchema.parse(await catalogRequest('/v1/community/climb?'+new URLSearchParams({id:climbId}),signal?{signal}:{}));},
  async createUpload(entryId:string,body:{id:string;byteSize:number;mimeType:string;visibility:Visibility;featurable:boolean}){
    return UploadViewSchema.parse(await catalogRequest(`/v1/logbook/entries/${entryId}/videos`,json('POST',body)));
  },
  /** Chunks are large, so they get their own deadline instead of the 30 s JSON deadline. */
  async putChunk(videoId:string,index:number,bytes:Blob,signal?:AbortSignal){
    const deadline=AbortSignal.timeout(5*60_000),combined=signal?AbortSignal.any([signal,deadline]):deadline;
    const response=await apiRequest(`/v1/logbook/videos/${videoId}/chunks/${index}`,{method:'PUT',headers:{'content-type':'application/octet-stream'},body:bytes,signal:combined,cache:'no-store',redirect:'error'});
    if(!response.ok){const body=await response.json().catch(()=>null) as {message?:unknown;error?:unknown}|null;
      const message=typeof body?.message==='string'?body.message:typeof body?.error==='string'?body.error:`RockDB request failed (${response.status})`;
      throw new CatalogRequestError(message,response.status);}
    await response.body?.cancel().catch(()=>undefined);
  },
  async completeUpload(videoId:string){return UploadViewSchema.parse(await catalogRequest(`/v1/logbook/videos/${videoId}/complete`,json('POST')));},
  async getVideo(videoId:string,signal?:AbortSignal){return UploadViewSchema.parse(await catalogRequest(`/v1/logbook/videos/${videoId}`,signal?{signal}:{}));},
  async updateVideo(videoId:string,body:{visibility?:Visibility;featurable?:boolean}){return UploadViewSchema.parse(await catalogRequest(`/v1/logbook/videos/${videoId}`,json('PATCH',body)));},
  async deleteVideo(videoId:string){await catalogRequest(`/v1/logbook/videos/${videoId}`,json('DELETE'));},
  async reportVideo(videoId:string,reason:string){await catalogRequest(`/v1/logbook/videos/${videoId}/reports`,json('POST',{reason}));},
  async curation(signal?:AbortSignal){return CurationQueueSchema.parse(await catalogRequest('/v1/community/curation',signal?{signal}:{}));},
  async selectOfficial(climbId:string,videoId:string|null,reason:string|null){await catalogRequest('/v1/community/official-beta',json('POST',{climbId,videoId,reason}));},
  async gradeControl(climbId:string,control:{action:'LOCK';grade:string|null;reason:string}|{action:'UNLOCK';reason:string}|{action:'RESET';effectiveOn:string;reason:string}){
    await catalogRequest('/v1/community/grade-controls',json('POST',{climbId,...control}));
  },
  async moderateVideo(videoId:string,hidden:boolean,reason:string){await catalogRequest(`/v1/community/videos/${videoId}/moderation`,json('POST',{hidden,reason}));},
  async ignoreVote(entryId:string,ignored:boolean,reason:string){await catalogRequest(`/v1/community/entries/${entryId}/vote`,json('POST',{ignored,reason}));},
};
export type LogbookApi=typeof logbookApi;

/** Known API codes become readable copy; other server messages keep their exact text. */
export function logbookErrorMessage(error:unknown):string{
  const message=error instanceof Error?error.message:String(error);
  const known:Record<string,string>={
    entry_changed:'This entry was changed on another device. Reload it and try again.',
    entry_unavailable:'This logbook entry is no longer available.',
    video_unavailable:'This video is no longer available.',
    video_changed:'This upload no longer matches the chosen file. Choose the file again.',
    upload_closed:'This upload has already finished.',
    chunk_size_mismatch:'Part of the upload was corrupted. Try the upload again.',
    community_media_unavailable:'Video storage is temporarily unavailable. Try again later.',
  };
  return known[message]?t(known[message]):message;
}
export type {LogbookEntry};
