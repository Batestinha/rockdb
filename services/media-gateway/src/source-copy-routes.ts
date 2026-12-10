import { createHash, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, link, mkdir, open, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { canonicalJson } from "@topomare/rockdb-contracts";
import { GatewayHttpError } from "./http-error.js";
import type { MediaGatewayConfig } from "./config.js";

const Id=z.string().uuid();
const Hash=z.string().regex(/^[a-f0-9]{64}$/u);
const Params=z.object({documentId:Id}).strict();
const ChunkParams=Params.extend({offset:z.coerce.number().int().nonnegative()});
const Manifest=z.object({sourceDocumentId:Id,sha256:Hash,sizeBytes:z.number().int().nonnegative().max(10_000_000_000)}).strict();
type ManifestValue=z.infer<typeof Manifest>;
const MAX_CHUNK=1_048_576;

function requireToken(request:FastifyRequest,token:string){
  const authorization=request.headers.authorization;
  if(typeof authorization!=="string"||!authorization.startsWith("Bearer "))
    throw new GatewayHttpError(401,"source_copy_authentication_required");
  const supplied=Buffer.from(authorization.slice(7)),expected=Buffer.from(token);
  if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))
    throw new GatewayHttpError(401,"source_copy_authentication_required");
}
const digest=(value:Buffer|string)=>createHash("sha256").update(value).digest("hex");
async function fileDigest(path:string):Promise<string>{
  const hash=createHash("sha256");
  for await(const chunk of createReadStream(path))hash.update(chunk);
  return hash.digest("hex");
}

export async function registerSourceCopyRoutes(server:FastifyInstance,config:Pick<MediaGatewayConfig,
  "dataRoot"|"catalogCopyToken"|"sourceCopyToken">){
  if(!config.sourceCopyToken)return;
  const root=join(config.dataRoot,"source-copies");
  const pending=join(root,"pending"),objects=join(root,"objects"),receipts=join(root,"receipts");
  await Promise.all([pending,objects,receipts].map(directory=>mkdir(directory,{recursive:true,mode:0o700})));
  const inFlight=new Set<string>();
  async function exclusive<T>(id:string,fn:()=>Promise<T>):Promise<T>{
    if(inFlight.has(id))throw new GatewayHttpError(409,"source_copy_busy");
    inFlight.add(id);try{return await fn();}finally{inFlight.delete(id);}
  }
  const manifestPath=(id:string)=>join(pending,`${id}.json`);
  const partialPath=(id:string)=>join(pending,`${id}.part`);
  const receiptPath=(id:string)=>join(receipts,`${id}.json`);
  const readManifest=async(id:string):Promise<ManifestValue|null>=>{
    try{return Manifest.parse(JSON.parse(await readFile(manifestPath(id),"utf8")));}
    catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return null;throw error;}
  };
  const readReceipt=async(id:string):Promise<Record<string,unknown>|null>=>{
    try{return JSON.parse(await readFile(receiptPath(id),"utf8")) as Record<string,unknown>;}
    catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return null;throw error;}
  };
  const progress=async(id:string,manifest:ManifestValue)=>{
    const receipt=await readReceipt(id);
    if(receipt)return {offset:manifest.sizeBytes,complete:true,receipt};
    const size=await stat(partialPath(id)).then(value=>value.size).catch(error=>{
      if((error as NodeJS.ErrnoException).code==="ENOENT")return 0;throw error;
    });
    // A crash can occur after the verified object is linked but before its
    // receipt is committed. Let the next completion verify that object again.
    if(size===0){
      const published=await stat(join(objects,manifest.sha256)).catch(()=>null);
      if(published?.isFile()&&published.size===manifest.sizeBytes)
        return {offset:manifest.sizeBytes,complete:false,receipt:null};
    }
    if(size>manifest.sizeBytes)throw new GatewayHttpError(409,"source_copy_invalid_offset");
    return {offset:size,complete:false,receipt:null};
  };
  server.post("/v1/source-copies/:documentId",
    {onRequest:async request=>requireToken(request,config.sourceCopyToken!)},async request=>{
      const {documentId}=Params.parse(request.params),input=Manifest.parse(request.body);
      if(input.sourceDocumentId!==documentId)throw new GatewayHttpError(409,"source_copy_identity_mismatch");
      return exclusive(documentId,async()=>{
        const prior=await readManifest(documentId);
        if(prior&&canonicalJson(prior)!==canonicalJson(input))throw new GatewayHttpError(409,"source_copy_manifest_conflict");
        if(!prior)await writeFile(manifestPath(documentId),canonicalJson(input),{flag:"wx",mode:0o600});
        return progress(documentId,input);
      });
    });
  server.put("/v1/source-copies/:documentId/chunks/:offset",
    {onRequest:async request=>requireToken(request,config.sourceCopyToken!)},async request=>{
      const {documentId,offset}=ChunkParams.parse(request.params);
      const chunk=request.body;
      if(!Buffer.isBuffer(chunk)||chunk.length<1||chunk.length>MAX_CHUNK)
        throw new GatewayHttpError(400,"source_copy_invalid_chunk");
      const expected=Hash.parse(request.headers["x-chunk-sha256"]);
      if(digest(chunk)!==expected)throw new GatewayHttpError(409,"source_copy_chunk_hash_mismatch");
      return exclusive(documentId,async()=>{
        const manifest=await readManifest(documentId);
        if(!manifest)throw new GatewayHttpError(404,"source_copy_not_started");
        if(await readReceipt(documentId))throw new GatewayHttpError(409,"source_copy_already_complete");
        const current=(await progress(documentId,manifest)).offset;
        if(current!==offset||current+chunk.length>manifest.sizeBytes)
          throw new GatewayHttpError(409,"source_copy_invalid_offset");
        const handle=await open(partialPath(documentId),"a",0o600);
        try{await handle.writeFile(chunk);await handle.sync();}finally{await handle.close();}
        return progress(documentId,manifest);
      });
    });
  server.post("/v1/source-copies/:documentId/complete",
    {onRequest:async request=>requireToken(request,config.sourceCopyToken!)},async request=>{
      const {documentId}=Params.parse(request.params);
      return exclusive(documentId,async()=>{
        const manifest=await readManifest(documentId);
        if(!manifest)throw new GatewayHttpError(404,"source_copy_not_started");
        const prior=await readReceipt(documentId);
        if(prior)return prior;
        const current=await progress(documentId,manifest);
        if(current.offset!==manifest.sizeBytes)throw new GatewayHttpError(409,"source_copy_incomplete");
        const objectPath=join(objects,manifest.sha256);
        const partial=await stat(partialPath(documentId)).catch(()=>null);
        const candidatePath=partial?partialPath(documentId):objectPath;
        if(await fileDigest(candidatePath)!==manifest.sha256){
          if(partial)await unlink(partialPath(documentId));
          throw new GatewayHttpError(409,"source_copy_hash_mismatch");
        }
        if(partial){
          try{await link(partialPath(documentId),objectPath);}
          catch(error){
            if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;
            const existing=await stat(objectPath);
            if(!existing.isFile()||existing.size!==manifest.sizeBytes||
              await fileDigest(objectPath)!==manifest.sha256)
              throw new GatewayHttpError(409,"source_copy_object_conflict");
          }
          await unlink(partialPath(documentId));
        }
        await chmod(objectPath,0o400);
        const body={contract:"topomare.rockdb.source-copy.v1",sourceDocumentId:documentId,
          sha256:manifest.sha256,sizeBytes:manifest.sizeBytes,objectKey:`source-copies/objects/${manifest.sha256}`,
          verifiedAt:new Date().toISOString()};
        const receipt={...body,receiptSha256:digest(canonicalJson(body))};
        await writeFile(receiptPath(documentId),canonicalJson(receipt),{flag:"wx",mode:0o600});
        return receipt;
      });
    });
  const verified=async(documentId:string,sha256?:string)=>{
      const receipt=await readReceipt(documentId);
      if(!receipt||(sha256&&receipt.sha256!==sha256))throw new GatewayHttpError(404,"source_copy_receipt_not_found");
      const {receiptSha256,...body}=receipt;
      if(receiptSha256!==digest(canonicalJson(body)))throw new GatewayHttpError(409,"source_copy_receipt_invalid");
      const object=await stat(join(objects,String(receipt.sha256))).catch(()=>null);
      if(!object||!object.isFile()||object.size!==receipt.sizeBytes)
        throw new GatewayHttpError(409,"source_copy_object_missing");
      return receipt;
  };
  const catalogRead={onRequest:async(request:FastifyRequest)=>requireToken(request,config.catalogCopyToken)};
  server.get("/v1/source-copies/:documentId/receipt",catalogRead,async request=>{
      const {documentId}=Params.parse(request.params);
      return verified(documentId,z.object({sha256:Hash.optional()}).strict().parse(request.query).sha256);
  });
  server.get("/v1/source-copies/:documentId/content",catalogRead,async(request,reply)=>{
      const {documentId}=Params.parse(request.params),{sha256}=z.object({sha256:Hash}).strict().parse(request.query);
      const receipt=await verified(documentId,sha256),size=Number(receipt.sizeBytes),path=join(objects,sha256);
      const prefix=Buffer.alloc(8),file=await open(path,"r");
      try{await file.read(prefix,0,prefix.length,0);}finally{await file.close();}
      const pdf=prefix.subarray(0,5).toString()==="%PDF-",jpeg=prefix[0]===255&&prefix[1]===216&&prefix[2]===255;
      const png=prefix.equals(Buffer.from([137,80,78,71,13,10,26,10]));
      const previewType=pdf?"application/pdf":jpeg?"image/jpeg":png?"image/png":undefined;
      reply.header("cache-control","private, no-store").header("x-content-type-options","nosniff")
        .header("accept-ranges","bytes").header("x-content-sha256",sha256)
        .header("content-disposition",previewType?"inline":`attachment; filename="guide-${sha256.slice(0,12)}"`)
        .type(previewType??"application/octet-stream");
      let start=0,end=size-1;
      if(request.headers.range!==undefined){
        const m=/^bytes=(\d{0,16})-(\d{0,16})$/u.exec(request.headers.range);
        if(m&&(m[1]||m[2])){
          start=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]));
          end=m[1]&&m[2]?Math.min(size-1,Number(m[2])):size-1;
        }else start=size;
        if(start>=size||end<start)return reply.code(416).header("content-range","bytes */"+size).send();
        reply.code(206).header("content-range",`bytes ${start}-${end}/${size}`);
      }
      reply.header("content-length",String(size===0?0:end-start+1));
      return size?reply.send(createReadStream(path,{start,end})):reply.send(Buffer.alloc(0));
    });
}
