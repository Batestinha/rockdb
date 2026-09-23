import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerSourceCopyRoutes } from "../src/source-copy-routes.js";
import { GatewayHttpError } from "../src/http-error.js";

const hash=(value:Buffer)=>createHash("sha256").update(value).digest("hex");
describe("prepared source transfer",()=>{
  it("resumes verified chunks and exposes only a completed immutable receipt",async()=>{
    const root=await mkdtemp(join(tmpdir(),"rockdb-source-copy-"));
    const uploadToken="source-copy-token-at-least-thirty-two-bytes";
    const apiToken="catalog-copy-token-at-least-thirty-two-bytes";
    const app=Fastify({bodyLimit:2_097_152});
    app.addContentTypeParser("application/octet-stream",{parseAs:"buffer",bodyLimit:1_048_576},(_request,body,done)=>done(null,body));
    app.setErrorHandler((error,_request,reply)=>reply.code(error instanceof GatewayHttpError?error.statusCode:500)
      .send({error:error instanceof GatewayHttpError?error.code:"unexpected"}));
    await registerSourceCopyRoutes(app,{dataRoot:root,catalogCopyToken:apiToken,sourceCopyToken:uploadToken});
    const id=randomUUID(),bytes=Buffer.from("prepared parser input ".repeat(100));
    const endpoint=`/v1/source-copies/${id}`,manifest={sourceDocumentId:id,sha256:hash(bytes),sizeBytes:bytes.length};
    const post=()=>app.inject({method:"POST",url:endpoint,headers:{authorization:`Bearer ${uploadToken}`},payload:manifest});
    const receipt=()=>app.inject({method:"GET",url:`${endpoint}/receipt?sha256=${manifest.sha256}`,headers:{authorization:`Bearer ${apiToken}`}});
    try{
      expect((await post()).json()).toMatchObject({offset:0,complete:false});
      expect((await receipt()).statusCode).toBe(404);
      expect((await app.inject({method:"POST",url:endpoint,payload:manifest})).statusCode).toBe(401);
      const first=bytes.subarray(0,1024),second=bytes.subarray(1024);
      for(const [offset,chunk] of [[0,first],[first.length,second]] as const){
        const response=await app.inject({method:"PUT",url:`${endpoint}/chunks/${offset}`,
          headers:{authorization:`Bearer ${uploadToken}`,"content-type":"application/octet-stream","x-chunk-sha256":hash(chunk)},
          payload:chunk});
        expect(response.statusCode).toBe(200);
      }
      expect((await post()).json()).toMatchObject({offset:bytes.length,complete:false});
      const completed=await app.inject({method:"POST",url:`${endpoint}/complete`,headers:{authorization:`Bearer ${uploadToken}`}});
      expect(completed.statusCode).toBe(200);
      expect(completed.json()).toMatchObject({sourceDocumentId:id,sha256:manifest.sha256,sizeBytes:bytes.length});
      expect((await receipt()).json()).toEqual(completed.json());
      expect((await post()).json()).toMatchObject({offset:bytes.length,complete:true});
    }finally{await app.close();await rm(root,{recursive:true,force:true});}
  });
  it("rejects an existing content-addressed object with different bytes",async()=>{
    const root=await mkdtemp(join(tmpdir(),"rockdb-source-copy-conflict-"));
    const token="source-copy-token-at-least-thirty-two-bytes";
    const app=Fastify({bodyLimit:2_097_152});
    app.addContentTypeParser("application/octet-stream",{parseAs:"buffer",bodyLimit:1_048_576},(_request,body,done)=>done(null,body));
    app.setErrorHandler((error,_request,reply)=>reply.code(error instanceof GatewayHttpError?error.statusCode:500)
      .send({error:error instanceof GatewayHttpError?error.code:"unexpected"}));
    await registerSourceCopyRoutes(app,{dataRoot:root,catalogCopyToken:"different-catalog-copy-token-at-least-32",sourceCopyToken:token});
    const id=randomUUID(),bytes=Buffer.from("correct prepared input"),sha256=hash(bytes),endpoint=`/v1/source-copies/${id}`;
    try{
      expect((await app.inject({method:"POST",url:endpoint,headers:{authorization:`Bearer ${token}`},
        payload:{sourceDocumentId:id,sha256,sizeBytes:bytes.length}})).statusCode).toBe(200);
      expect((await app.inject({method:"PUT",url:`${endpoint}/chunks/0`,headers:{authorization:`Bearer ${token}`,
        "content-type":"application/octet-stream","x-chunk-sha256":sha256},payload:bytes})).statusCode).toBe(200);
      const objectDir=join(root,"source-copies","objects");await mkdir(objectDir,{recursive:true});
      await writeFile(join(objectDir,sha256),Buffer.alloc(bytes.length,0));
      expect((await app.inject({method:"POST",url:`${endpoint}/complete`,headers:{authorization:`Bearer ${token}`}})).json())
        .toMatchObject({error:"source_copy_object_conflict"});
    }finally{await app.close();await rm(root,{recursive:true,force:true});}
  });
});
