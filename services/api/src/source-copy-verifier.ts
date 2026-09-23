import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalJson } from "@topomare/rockdb-contracts";

const Hash=z.string().regex(/^[a-f0-9]{64}$/u);
const Id=z.string().uuid();
const Receipt=z.object({contract:z.literal("topomare.rockdb.source-copy.v1"),
  sourceDocumentId:Id,sha256:Hash,sizeBytes:z.number().int().nonnegative(),
  objectKey:z.string(),verifiedAt:z.string().datetime({offset:true}),receiptSha256:Hash}).strict();
const Citation=z.object({sourceDocumentId:Id}).passthrough();
type Provenance={kind:string;reference:string;citation?:string|undefined};
type SourceReference={sourceDocumentId:string;sha256:string|null};

export class SourceCopyError extends Error{
  constructor(readonly code:"source_copy_required"|"source_copy_unavailable",message:string){super(message);}
}
export interface SourceCopyVerifier {
  verify(provenance:readonly Provenance[]):Promise<void>;
}
export class HttpSourceCopyVerifier implements SourceCopyVerifier{
  constructor(private readonly origin:string,private readonly token:string,private readonly timeoutMs=10_000,
    private readonly fetchImplementation:typeof fetch=fetch){}
  async verify(provenance:readonly Provenance[]):Promise<void>{
    const sources:SourceReference[]=provenance.flatMap((item):SourceReference[]=>{
      if(item.kind!=="SOURCE_DOCUMENT")return [];
      if(item.reference.startsWith("source-document:")){
        const id=Id.safeParse(item.reference.slice("source-document:".length));
        if(!id.success)throw new SourceCopyError("source_copy_required","Source provenance has no valid document binding");
        return [{sourceDocumentId:id.data,sha256:null}];
      }
      if(!item.reference.startsWith("sha256:"))throw new SourceCopyError("source_copy_required","Source provenance has no valid prepared-input hash");
      const hash=Hash.safeParse(item.reference.slice(7));
      let citation:unknown;
      try{citation=JSON.parse(item.citation??"null");}catch{throw new SourceCopyError("source_copy_required","Source citation is invalid");}
      const parsed=Citation.safeParse(citation);
      if(!hash.success||!parsed.success)throw new SourceCopyError("source_copy_required","Source provenance has no matching document and hash");
      return [{sourceDocumentId:parsed.data.sourceDocumentId,sha256:hash.data}];
    });
    if(!sources.length)throw new SourceCopyError("source_copy_required","Proposal lacks a copied source document");
    for(const source of sources){
      let response:Response;
      try{response=await this.fetchImplementation(`${this.origin}/v1/source-copies/${source.sourceDocumentId}/receipt${source.sha256?`?sha256=${source.sha256}`:""}`,{
        method:"GET",redirect:"error",headers:{authorization:`Bearer ${this.token}`,accept:"application/json"},
        signal:AbortSignal.timeout(this.timeoutMs)});
      }catch{throw new SourceCopyError("source_copy_unavailable","RockDB source-copy verification is unavailable");}
      if(response.status===404)throw new SourceCopyError("source_copy_required","Prepared source has not been copied to RockDB");
      if(!response.ok)throw new SourceCopyError("source_copy_unavailable","RockDB source-copy verification failed");
      const body=await response.text();
      if(body.length>4096)throw new SourceCopyError("source_copy_unavailable","RockDB source-copy receipt is too large");
      let parsed:unknown;
      try{parsed=JSON.parse(body);}catch{throw new SourceCopyError("source_copy_unavailable","RockDB source-copy receipt is invalid");}
      const receipt=Receipt.safeParse(parsed);
      if(!receipt.success)throw new SourceCopyError("source_copy_unavailable","RockDB source-copy receipt is invalid");
      const {receiptSha256,...unsigned}=receipt.data;
      if(receipt.data.sourceDocumentId!==source.sourceDocumentId||(source.sha256&&receipt.data.sha256!==source.sha256)||
        receipt.data.objectKey!==`source-copies/objects/${receipt.data.sha256}`||
        receiptSha256!==createHash("sha256").update(canonicalJson(unsigned)).digest("hex"))
        throw new SourceCopyError("source_copy_unavailable","RockDB source-copy receipt does not bind the proposal");
    }
  }
}
