import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {MediaChangesSchema,MediaSnapshotProofSchema,MediaSnapshotRequestSchema,type MediaSnapshotContent} from '@topomare/rockexplorer/climbing/media';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import type {DatabasePool} from './database.js';
import {deliveryServiceAuthenticated} from './approved-fact-delivery.js';

/** The original guide maps of an area or sector (user, 2026-11-10). Rockingest delivers each place's
 * complete set; RockDB passes the newest set of each place on to the climbing owner as its CATALOG
 * media provider. The cropped figure is shown, with its full printed page one click away. */
const Sha=z.string().regex(/^[a-f0-9]{64}$/u);
const Fraction=z.number().finite().min(0).max(1);
const MAX_IMAGE_BYTES=32*1024*1024;
// Rendering rounds a crop's fractions; allow that much past the page edge, never more.
const EDGE=1e-9;
const Image=z.object({imageSha256:Sha,mimeType:z.literal('image/jpeg'),width:z.number().int().min(1).max(20000),
  height:z.number().int().min(1).max(20000),imageBase64:z.string().min(1).max(Math.ceil(MAX_IMAGE_BYTES/3)*4)}).strict();
const Crop=z.tuple([Fraction,Fraction,Fraction,Fraction]).refine(([x,y,w,h])=>w>0&&h>0&&x+w<=1+EDGE&&y+h<=1+EDGE,'A crop must lie on its page');
export const SourceMapSchema=z.object({
  schemaVersion:z.literal(1),contract:z.literal('rockingest.source-map.v1'),
  sourceId:z.string().uuid(),sourceDocumentId:z.string().uuid(),
  sourceSubjectId:z.string().regex(/^[^\s\x00-\x1f\x7f]{1,200}$/u),subjectKind:z.enum(['AREA','SECTOR']),
  revision:z.number().int().min(1).max(2_147_483_647),
  maps:z.array(z.object({mapId:z.string().regex(/^[^\s\x00-\x1f\x7f]{1,200}$/u),page:z.number().int().min(1).max(100_000),
    citation:z.string().min(1).max(2000),crop:Crop.nullable(),markers:z.number().int().min(0).max(100_000),
    full:Image,cropped:Image.nullable()}).strict()).max(3),
}).strict().superRefine((value,context)=>{
  if(new Set(value.maps.map(map=>map.mapId)).size!==value.maps.length)context.addIssue({code:'custom',message:'Each map needs its own mapId'});
  if(value.maps.some(map=>(map.crop===null)!==(map.cropped===null)))context.addIssue({code:'custom',message:'A crop comes with its cropped image, and only then'});
});
export type SourceMapDelivery=z.infer<typeof SourceMapSchema>;

type StoredImage={sha256:string;mimeType:'image/jpeg';width:number;height:number;byteSize:number;assetId:string};
type StoredMap={mapId:string;page:number;citation:string;crop:[number,number,number,number]|null;markers:number;full:StoredImage;cropped:StoredImage|null};
type DeliveredRow={sequence:string;request_sha256:string};

export class SourceMapConflictError extends Error{readonly code='source_map_conflict';readonly statusCode=409;}

/** The owner's alias for a place from a source; it resolves the alias to its own record. */
export const sourceMapPlaceKey=(sourceId:string,subjectId:string)=>`${sourceId}:${subjectId}`;
/** One media identity per place, map, role and image: a new render is a new asset, and a page
 * shared by two places is a separate asset of each. */
export function sourceMapAssetId(placeKey:string,mapId:string,role:'FIGURE'|'PAGE',sha256:string){
  const h=createHash('sha256').update(canonicalValue(['rockdb.source-map.v1',placeKey,mapId,role,sha256])).digest('hex');
  return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;
}
const isJpeg=(bytes:Buffer)=>bytes.length>3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff;

/** The media references of one stored set, as the owner accepts them (schema 14): per map a PAGE
 * reference and, when it was cropped, a FIGURE one; ordered as delivered. Content only, so two
 * reads of the same set give the same bytes. */
export function sourceMapSnapshotContent(row:{place_key:string;revision:string;delivery_revision:number;source_id:string;source_document_id:string;maps:StoredMap[]}):MediaSnapshotContent{
  const media=row.maps.flatMap((map,order)=>{
    const reference=(image:StoredImage,role:'FIGURE'|'PAGE')=>({id:image.assetId,kind:'SOURCE_MAP',assetId:image.assetId,revision:row.delivery_revision,
      problemIds:[],provider:'CATALOG',versionId:null,sha256:image.sha256,byteSize:image.byteSize,mimeType:image.mimeType,status:'READY',
      attribution:map.citation,source:{sourceId:row.source_id,sourceDocumentId:row.source_document_id,mapId:map.mapId,page:map.page,role,
        crop:role==='FIGURE'?map.crop:null,order}});
    return [reference(map.full,'PAGE'),...(map.cropped?[reference(map.cropped,'FIGURE')]:[])];
  }).sort((a,b)=>a.id.localeCompare(b.id));
  // Until the shared schema names SOURCE_MAP, its type is widened here; the route parses the
  // proof with the shared schema, so nothing the owner would refuse leaves RockDB.
  return {provider:'CATALOG',placeId:row.place_key,revision:row.revision,assetIds:media.map(item=>item.id),media:media as unknown as MediaSnapshotContent['media']};
}

export class SourceMapService{
  constructor(private readonly write:DatabasePool,private readonly read:DatabasePool){}
  /** One place's complete set. The same revision again is a replay; a lower one, or the same one with
   * other content, is refused. Images are stored once by digest. */
  async receive(raw:unknown){
    const delivery=SourceMapSchema.parse(raw),placeKey=sourceMapPlaceKey(delivery.sourceId,delivery.sourceSubjectId);
    const images=new Map<string,{bytes:Buffer;width:number;height:number}>();
    const stored:StoredMap[]=delivery.maps.map(map=>{
      const keep=(image:z.infer<typeof Image>,role:'FIGURE'|'PAGE'):StoredImage=>{
        const bytes=Buffer.from(image.imageBase64,'base64');
        if(bytes.length<1||bytes.length>MAX_IMAGE_BYTES||!isJpeg(bytes)||createHash('sha256').update(bytes).digest('hex')!==image.imageSha256)
          throw new SourceMapConflictError('A map image does not match its digest');
        images.set(image.imageSha256,{bytes,width:image.width,height:image.height});
        return {sha256:image.imageSha256,mimeType:image.mimeType,width:image.width,height:image.height,byteSize:bytes.length,
          assetId:sourceMapAssetId(placeKey,map.mapId,role,image.imageSha256)};
      };
      return {mapId:map.mapId,page:map.page,citation:map.citation,crop:map.crop,markers:map.markers,full:keep(map.full,'PAGE'),
        cropped:map.cropped?keep(map.cropped,'FIGURE'):null};
    });
    const declared={...delivery,maps:delivery.maps.map(({full,cropped,...map})=>({...map,
      full:{...full,imageBase64:undefined},cropped:cropped?{...cropped,imageBase64:undefined}:null}))};
    const requestSha256=createHash('sha256').update(canonicalValue(JSON.parse(JSON.stringify(declared)))).digest('hex');
    const client=await this.write.connect();let result:{sequence:number;replayed:boolean};
    try{
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['catalog:source-map:'+delivery.sourceDocumentId+':'+delivery.sourceSubjectId]);
      const same=(await client.query<DeliveredRow>(`SELECT sequence::text,request_sha256 FROM catalog.source_map_deliveries
        WHERE source_document_id=$1 AND source_subject_id=$2 AND revision=$3`,[delivery.sourceDocumentId,delivery.sourceSubjectId,delivery.revision])).rows[0];
      if(same){
        await client.query('ROLLBACK');
        if(same.request_sha256!==requestSha256)throw new SourceMapConflictError('This revision of the place was already delivered with other maps');
        return {sequence:Number(same.sequence),replayed:true};
      }
      const latest=(await client.query<{revision:number}>(`SELECT max(revision) revision FROM catalog.source_map_deliveries
        WHERE source_document_id=$1 AND source_subject_id=$2`,[delivery.sourceDocumentId,delivery.sourceSubjectId])).rows[0]?.revision;
      if(latest!==null&&latest!==undefined&&latest>delivery.revision){
        await client.query('ROLLBACK');throw new SourceMapConflictError('A later revision of this place was already delivered');
      }
      for(const [sha,image] of images)await client.query(`INSERT INTO catalog.source_map_images(sha256,mime_type,width,height,bytes)
        VALUES($1,'image/jpeg',$2,$3,$4) ON CONFLICT(sha256) DO NOTHING`,[sha,image.width,image.height,image.bytes]);
      const inserted=(await client.query<{sequence:string}>(`INSERT INTO catalog.source_map_deliveries
        (source_id,source_document_id,source_subject_id,subject_kind,revision,maps,request_sha256) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7) RETURNING sequence::text`,
      [delivery.sourceId,delivery.sourceDocumentId,delivery.sourceSubjectId,delivery.subjectKind,delivery.revision,JSON.stringify(stored),requestSha256])).rows[0]!;
      await client.query('COMMIT');result={sequence:Number(inserted.sequence),replayed:false};
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
    // Offered at once when the owner already knows the place; otherwise the next change read does it.
    await this.announce().catch(()=>undefined);
    return result;
  }
  /** Offers the owner each place's newest set once the owner knows the place (its alias is in the
   * owner cache). Writes only what changed: a place already offered at its newest set is left as is. */
  async announce(){
    const client=await this.write.connect();
    try{
      await client.query('BEGIN');
      // One writer at a time, so revisions become visible in the order they were taken.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('catalog:source-map-media',0))");
      const offered=await client.query(`WITH newest AS (
          SELECT DISTINCT ON (source_id,source_subject_id) source_id::text||':'||source_subject_id place_key,sequence
          FROM catalog.source_map_deliveries ORDER BY source_id,source_subject_id,sequence DESC),
        due AS (SELECT newest.* FROM newest WHERE NOT EXISTS(SELECT 1 FROM catalog.source_map_media_places offered
            WHERE offered.place_key=newest.place_key AND offered.delivery_sequence>=newest.sequence)
          AND EXISTS(SELECT 1 FROM community.climbing_cache owner WHERE owner.id=newest.place_key OR owner.aliases@>ARRAY[newest.place_key])
          ORDER BY newest.sequence)
        INSERT INTO catalog.source_map_media_places(place_key,delivery_sequence,revision)
        SELECT place_key,sequence,nextval('catalog.source_map_media_revision') FROM due
        ON CONFLICT(place_key) DO UPDATE SET delivery_sequence=excluded.delivery_sequence,revision=excluded.revision`);
      await client.query('COMMIT');return offered.rowCount??0;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }
  async changes(after:string,limit:number){
    await this.announce();
    const rows=(await this.write.query<{sequence:string;place_key:string}>(`SELECT revision::text sequence,place_key FROM catalog.source_map_media_places
      WHERE revision>$1::bigint ORDER BY revision LIMIT $2`,[after,limit+1])).rows;
    const entries=rows.slice(0,limit).map(row=>({sequence:row.sequence,placeId:row.place_key}));
    return MediaChangesSchema.parse({entries,through:entries.at(-1)?.sequence??after,hasMore:rows.length>limit});
  }
  async snapshot(requestId:string,placeId:string,now=Date.now()){
    const client=await this.read.connect();
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const row=(await client.query<{place_key:string;revision:string;delivery_revision:number;source_id:string;source_document_id:string;maps:StoredMap[]}>(
        `SELECT offered.place_key,offered.revision::text revision,delivery.revision delivery_revision,delivery.source_id::text source_id,
          delivery.source_document_id::text source_document_id,delivery.maps FROM catalog.source_map_media_places offered
        JOIN catalog.source_map_deliveries delivery ON delivery.sequence=offered.delivery_sequence WHERE offered.place_key=$1`,[placeId])).rows[0];
      await client.query('COMMIT');
      if(!row)return undefined;
      const proof={requestId,content:sourceMapSnapshotContent(row),issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+60_000).toISOString()};
      return MediaSnapshotProofSchema.parse({...proof,proofSha256:createHash('sha256').update(canonicalValue(proof)).digest('hex')});
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }
}

/** The bytes of one map image a delivery named under this media identity, or undefined. */
export async function readSourceMapImage(pool:DatabasePool,assetId:string,sha256:string){
  const row=(await pool.query<{bytes:Buffer;mime_type:string}>(`SELECT image.bytes,image.mime_type FROM catalog.source_map_images image
    WHERE image.sha256=$2 AND EXISTS(SELECT 1 FROM catalog.source_map_deliveries delivery,jsonb_array_elements(delivery.maps) map
      WHERE (map->'full'->>'assetId'=$1 AND map->'full'->>'sha256'=$2) OR (map->'cropped'->>'assetId'=$1 AND map->'cropped'->>'sha256'=$2))`,[assetId,sha256])).rows[0];
  if(!row||createHash('sha256').update(row.bytes).digest('hex')!==sha256)return undefined;
  return {bytes:row.bytes,type:row.mime_type};
}

/** RockDB as the owner's CATALOG media provider, on the route family the owner calls for every
 * provider. Machine-only: its own bearer token, never a browser cookie. */
export function registerSourceMapProvider(server:FastifyInstance,service:SourceMapService,pool:DatabasePool,token:string){
  const base='/v1/providers/rockdb-explorer';let active=0;
  const authenticate=async(request:FastifyRequest,reply:FastifyReply)=>{
    if(request.headers.cookie||!deliveryServiceAuthenticated(request.headers.authorization,token))
      return reply.code(401).header('cache-control','no-store').send({error:'provider_authentication_required'});
  };
  const options={onRequest:authenticate};
  server.get(base+'/climbing-media-changes',options,async(request,reply)=>{
    const query=z.object({after:z.string().regex(/^\d{1,19}$/u),limit:z.coerce.number().int().min(1).max(100).default(20)}).strict().parse(request.query);
    return reply.header('cache-control','no-store').send(await service.changes(query.after,query.limit));
  });
  server.post(base+'/climbing-media-snapshot',options,async(request,reply)=>{
    const body=MediaSnapshotRequestSchema.parse(request.body),proof=await service.snapshot(body.requestId,body.placeId);
    if(!proof)return reply.code(404).header('cache-control','no-store').send({error:'media_unavailable'});
    return reply.header('cache-control','no-store').send(proof);
  });
  server.get(base+'/media/climbing/:assetId/:versionId/:sha256',options,async(request,reply)=>{
    const p=z.object({assetId:z.string().uuid(),versionId:z.literal('photo'),sha256:Sha}).strict().parse(request.params);
    if(active>=2)return reply.header('retry-after','1').code(429).send({error:'media_busy'});
    active++;
    try{
      const image=await readSourceMapImage(pool,p.assetId,p.sha256);
      if(!image)return reply.code(404).header('cache-control','no-store').send({error:'media_unavailable'});
      return reply.header('cache-control','no-store').header('x-content-sha256',p.sha256).header('content-length',image.bytes.length).type(image.type).send(image.bytes);
    }finally{active--;}
  });
}
