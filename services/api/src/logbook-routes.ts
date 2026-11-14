import {z} from 'zod';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {VIDEO_CHUNK_BYTES} from '@topomare/rockdb-contracts';
import type {CatalogAuthorization} from './platform-authorization-provider.js';
import {PlatformAuthorizationError} from './platform-authorization-provider.js';
import {LogbookService} from './logbook-service.js';
import {CommunityEventsService} from './community-events.js';

/** Community permission: official beta, moderation and grade controls. */
export const COMMUNITY_CURATE_PERMISSION='catalog.community.curate';

type Authorize=(request:FastifyRequest,permissionKey:string)=>Promise<CatalogAuthorization>;
const id=(r:FastifyRequest)=>z.object({id:z.string().uuid()}).passthrough().parse(r.params).id;
const ClimbQuery=z.object({id:z.string().min(1).max(1000)}).strict();

export function registerLogbookRoutes(server:FastifyInstance,service:LogbookService,authorize:Authorize){
  const events=new CommunityEventsService(service.pool,service);
  const view=async(r:FastifyRequest,p:FastifyReply)=>{p.header('cache-control','private, no-store');return authorize(r,'catalog.view');};
  const curate=async(r:FastifyRequest,p:FastifyReply)=>{p.header('cache-control','private, no-store');return authorize(r,COMMUNITY_CURATE_PERMISSION);};
  /** Curator status only changes presentation; a denial is not an error here. */
  const mayCurate=async(r:FastifyRequest)=>{try{await authorize(r,COMMUNITY_CURATE_PERMISSION);return true;}
    catch(e){if(e instanceof PlatformAuthorizationError&&e.code==='denied')return false;throw e;}};

  // Personal logbook
  server.get('/v1/logbook/entries',async(r,p)=>service.listMine(await view(r,p),r.query));
  server.get('/v1/logbook/entries/:id',async(r,p)=>service.getOwnEntry(id(r),await view(r,p)));
  server.put('/v1/logbook/entries/:id',async(r,p)=>service.putEntry(id(r),r.body,await view(r,p)));
  server.delete('/v1/logbook/entries/:id',async(r,p)=>service.deleteEntry(id(r),await view(r,p)));

  // Videos attached to an entry
  server.post('/v1/logbook/entries/:id/videos',async(r,p)=>{const a=await view(r,p);p.code(201);return service.createUpload(id(r),r.body,a);});
  server.get('/v1/logbook/videos/:id',async(r,p)=>service.getVideo(id(r),await view(r,p)));
  server.patch('/v1/logbook/videos/:id',async(r,p)=>service.updateVideo(id(r),r.body,await view(r,p)));
  server.delete('/v1/logbook/videos/:id',async(r,p)=>service.deleteVideo(id(r),await view(r,p)));
  server.register(async scoped=>{
    // Raw chunk bytes; each request stays below the edge's request-body limit.
    scoped.addContentTypeParser('application/octet-stream',{parseAs:'buffer',bodyLimit:VIDEO_CHUNK_BYTES},(_r,body,done)=>done(null,body));
    scoped.put('/v1/logbook/videos/:id/chunks/:index',{bodyLimit:VIDEO_CHUNK_BYTES},async(r,p)=>{
      const a=await view(r,p),index=z.coerce.number().int().min(0).max(1000).parse((r.params as {index:string}).index);
      return service.putChunk(id(r),index,r.body as Buffer,a);
    });
  });
  server.post('/v1/logbook/videos/:id/complete',async(r,p)=>service.completeUpload(id(r),await view(r,p)));
  const play=(part:'video'|'poster')=>async(r:FastifyRequest,p:FastifyReply)=>{
    const a=await authorize(r,'catalog.view');
    // Curators may review hidden or reported videos; others only see what is visible to them.
    const target=await service.playable(id(r),part,a,false).catch(async e=>{
      if((e as {statusCode?:number}).statusCode===404&&await mayCurate(r))return service.playable(id(r),part,a,true);throw e;});
    const range=typeof r.headers.range==='string'&&/^bytes=\d*-\d*$/u.test(r.headers.range)?r.headers.range:undefined;
    const media=await service.stream(target.sha256,range);
    p.code(media.status).header('cache-control','private, max-age=86400, immutable').header('content-type',target.mimeType).header('accept-ranges','bytes');
    for(const name of ['content-length','content-range'])if(media.headers[name])p.header(name,media.headers[name]);
    return p.send(media.body);
  };
  server.get('/v1/logbook/videos/:id/stream',play('video'));
  server.get('/v1/logbook/videos/:id/poster',play('poster'));
  server.post('/v1/logbook/videos/:id/reports',async(r,p)=>service.report(id(r),r.body,await view(r,p)));

  // Problem page: ascents, attempts, official beta and community grade
  server.get('/v1/community/climb',async(r,p)=>{const a=await view(r,p);return service.climbCommunity(ClimbQuery.parse(r.query).id,a,await mayCurate(r));});
  server.get('/v1/community/state',async(r,p)=>service.communityState(ClimbQuery.parse(r.query).id,await view(r,p)));
  server.get('/v1/community/snapshot',async(r,p)=>events.snapshot(r.query,await view(r,p)));
  server.get('/v1/community/changes',async(r,p)=>events.changes(r.query,await view(r,p)));
  const consumer=(r:FastifyRequest)=>z.object({name:z.string()}).parse(r.params).name;
  server.post('/v1/community/consumers/:name',async(r,p)=>events.bootstrap(consumer(r),r.body,await view(r,p)));
  server.put('/v1/community/consumers/:name',async(r,p)=>events.acknowledge(consumer(r),r.body,await view(r,p)));

  // Curators
  server.get('/v1/community/curation',async(r,p)=>service.curationQueue(await curate(r,p)));
  server.post('/v1/community/official-beta',async(r,p)=>{const a=await curate(r,p),body=z.object({climbId:z.string().min(1).max(1000)}).passthrough().parse(r.body);
    const {climbId,...rest}=body;return service.selectOfficial(climbId,rest,a);});
  server.post('/v1/community/grade-controls',async(r,p)=>{const a=await curate(r,p),body=z.object({climbId:z.string().min(1).max(1000)}).passthrough().parse(r.body);
    const {climbId,...rest}=body;return service.gradeControl(climbId,rest,a);});
  server.post('/v1/community/videos/:id/moderation',async(r,p)=>service.hideVideo(id(r),r.body,await curate(r,p)));
  server.post('/v1/community/entries/:id/vote',async(r,p)=>service.ignoreVote(id(r),r.body,await curate(r,p)));
}
