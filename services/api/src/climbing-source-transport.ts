import {ApproachEvidenceRequestSchema} from '@topomare/rockexplorer/climbing/approach-evidence';
/** Preserve the producer's approved envelope and the owner's receipt. The
 * viewer's historical delivery URL remains a transport during the cutover. */
export class ClimbingSourceTransport{
  constructor(private readonly origin:string,private readonly tokens:{rockingest:string;rockdev:string}){}
  async deliver(producer:'rockingest'|'rockdev',path:string,body:unknown):Promise<{status:number;body:unknown}>{
    const allowed=producer==='rockdev'?['/v1/catalog/reviewed-deliveries']:
      ['/v1/climbing/climb-deliveries','/v1/climbing/climb-delivery-pages','/v1/climbing/climb-delivery-commit','/v1/climbing/facility-deliveries'];
    if(!allowed.includes(path))throw Error('Unsupported climbing delivery');
    // A sealed batch can take longer than 30 seconds to project into the owner.
    // Keep the producer's two-minute delivery budget through this transport.
    return this.exchange(await fetch(new URL(path,this.origin),{method:'POST',redirect:'error',signal:AbortSignal.timeout(120000),
      headers:{authorization:'Bearer '+this.tokens[producer],'content-type':'application/json'},body:JSON.stringify(body)}));
  }
  async climbReceipt(id:string,hash:string):Promise<{status:number;body:unknown}>{
    if(!/^[a-f0-9-]{36}$/u.test(id)||!/^[a-f0-9]{64}$/u.test(hash))throw Error('Invalid climb receipt identity');
    return this.exchange(await fetch(new URL('/v1/climbing/climb-deliveries/'+id+'/receipt?payloadSha256='+hash,this.origin),
      {headers:{authorization:'Bearer '+this.tokens.rockingest},redirect:'error',signal:AbortSignal.timeout(30000)}));
  }
  /** Rockingest-fed climbing facilities (rocksuite.facility-contribution.v1): the receipt and the producer snapshot. */
  async facilityReceipt(id:string,hash:string):Promise<{status:number;body:unknown}>{
    if(!/^[a-f0-9-]{36}$/u.test(id)||!/^[a-f0-9]{64}$/u.test(hash))throw Error('Invalid facility receipt identity');
    return this.exchange(await fetch(new URL('/v1/climbing/facility-deliveries/'+id+'/receipt?payloadSha256='+hash,this.origin),
      {headers:{authorization:'Bearer '+this.tokens.rockingest},redirect:'error',signal:AbortSignal.timeout(30000)}));
  }
  async facilitySnapshot():Promise<{status:number;body:unknown}>{
    return this.exchange(await fetch(new URL('/v1/climbing/facility-snapshot',this.origin),
      {headers:{authorization:'Bearer '+this.tokens.rockingest},redirect:'error',signal:AbortSignal.timeout(30000)}));
  }
  /** Conditional (Rockexplorer 2.7.0): the producer's If-None-Match goes to the owner, and the owner's 304 or body
   * comes back with its ETag, unchanged. The body passes as the owner's bytes; nothing here parses or re-encodes it. */
  async assemblySnapshot(sourceId:string,ifNoneMatch?:string):Promise<{status:number;body?:unknown;raw?:Buffer;etag?:string}>{
    if(!/^[a-f0-9-]{36}$/u.test(sourceId))throw Error('Invalid source id');
    if(ifNoneMatch!==undefined&&(ifNoneMatch.length>1024||!/^[\x20-\x7e]*$/u.test(ifNoneMatch)))throw Error('Invalid snapshot validator');
    const response=await fetch(new URL('/v1/climbing/sources/'+sourceId+'/assembly-snapshot',this.origin),
      {headers:{authorization:'Bearer '+this.tokens.rockingest,...(ifNoneMatch?{'if-none-match':ifNoneMatch}:{})},redirect:'error',signal:AbortSignal.timeout(30000)});
    const etag=response.headers.get('etag')??undefined;
    if(response.status===304){await response.body?.cancel();return {status:304,...(etag?{etag}:{})};}
    return {status:response.status,raw:await this.bytes(response),...(etag?{etag}:{})};
  }
  async approachEvidence(sourceId:string,raw:unknown):Promise<{status:number;body:unknown}>{
    if(!/^[a-f0-9-]{36}$/u.test(sourceId))throw Error('Invalid source id');
    // Approach evidence v2 asks for one trace or one route between two known endpoints.
    const body=ApproachEvidenceRequestSchema.parse(raw);
    return this.exchange(await fetch(new URL('/v1/climbing/sources/'+sourceId+'/approach-evidence',this.origin),
      {method:'POST',headers:{authorization:'Bearer '+this.tokens.rockingest,'content-type':'application/json'},body:JSON.stringify(body),
        redirect:'error',signal:AbortSignal.timeout(30000)}),48*1024*1024);
  }
  /** The owner tells the ingest producer which of its records people have placed. */
  async correctedPositions(sourceId:string):Promise<{status:number;body:unknown}>{
    if(!/^[-_.:a-zA-Z0-9]{1,512}$/u.test(sourceId))throw Error('Unsupported climbing source id');
    return this.exchange(await fetch(new URL('/v1/climbing/sources/'+encodeURIComponent(sourceId)+'/corrected-positions',this.origin),
      {method:'GET',redirect:'error',signal:AbortSignal.timeout(30000),headers:{authorization:'Bearer '+this.tokens.rockingest}}));
  }
  private async exchange(response:Response,maximum=32*1024*1024):Promise<{status:number;body:unknown}>{
    return {status:response.status,body:JSON.parse((await this.bytes(response,maximum)).toString('utf8'))};
  }
  private async bytes(response:Response,maximum=32*1024*1024):Promise<Buffer>{
    const reader=response.body?.getReader();if(!reader)throw Error('Missing climbing receipt');
    let size=0;const chunks:Uint8Array[]=[];
    try{for(;;){const value=await reader.read();if(value.done)break;size+=value.value.length;
      // A corrected-positions list for a large source outgrows a delivery receipt.
      if(size>maximum)throw Error('Climbing response exceeds its bound');chunks.push(value.value);}
      return Buffer.concat(chunks,size);
    }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  }
}
