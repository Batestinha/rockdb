/** Preserve the producer's approved envelope and the owner's receipt. The
 * viewer's historical delivery URL remains a transport during the cutover. */
export class ClimbingSourceTransport{
  constructor(private readonly origin:string,private readonly tokens:{rockingest:string;rockdev:string}){}
  async deliver(producer:'rockingest'|'rockdev',path:string,body:unknown):Promise<{status:number;body:unknown}>{
    const allowed=producer==='rockdev'?['/v1/catalog/reviewed-deliveries']:
      ['/v2/catalog/approved-deliveries','/v2/catalog/system-deliveries'];
    if(!allowed.includes(path))throw Error('Unsupported climbing delivery');
    // A sealed batch can take longer than 30 seconds to project into the owner.
    // Keep the producer's two-minute delivery budget through this transport.
    return this.exchange(await fetch(new URL(path,this.origin),{method:'POST',redirect:'error',signal:AbortSignal.timeout(120000),
      headers:{authorization:'Bearer '+this.tokens[producer],'content-type':'application/json'},body:JSON.stringify(body)}));
  }
  /** The owner tells the ingest producer which of its records people have placed. */
  async correctedPositions(sourceId:string):Promise<{status:number;body:unknown}>{
    if(!/^[-_.:a-zA-Z0-9]{1,512}$/u.test(sourceId))throw Error('Unsupported climbing source id');
    return this.exchange(await fetch(new URL('/v1/climbing/sources/'+encodeURIComponent(sourceId)+'/corrected-positions',this.origin),
      {method:'GET',redirect:'error',signal:AbortSignal.timeout(30000),headers:{authorization:'Bearer '+this.tokens.rockingest}}));
  }
  private async exchange(response:Response):Promise<{status:number;body:unknown}>{
    const reader=response.body?.getReader();if(!reader)throw Error('Missing climbing receipt');
    let size=0;const chunks:Uint8Array[]=[];
    try{for(;;){const value=await reader.read();if(value.done)break;size+=value.value.length;
      // A corrected-positions list for a large source outgrows a delivery receipt.
      if(size>8_388_608)throw Error('Climbing response exceeds its bound');chunks.push(value.value);}
      return {status:response.status,body:JSON.parse(Buffer.concat(chunks,size).toString('utf8'))};
    }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  }
}
