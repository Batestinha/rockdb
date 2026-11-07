/** Preserve the producer's approved envelope and the owner's receipt. The
 * viewer's historical delivery URL remains a transport during the cutover. */
export class ClimbingSourceTransport{
  constructor(private readonly origin:string,private readonly tokens:{rockingest:string;rockdev:string}){}
  async deliver(producer:'rockingest'|'rockdev',path:string,body:unknown):Promise<{status:number;body:unknown}>{
    const allowed=producer==='rockdev'?['/v1/catalog/reviewed-deliveries']:
      ['/v2/catalog/approved-deliveries','/v2/catalog/system-deliveries'];
    if(!allowed.includes(path))throw Error('Unsupported climbing delivery');
    const response=await fetch(new URL(path,this.origin),{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
      headers:{authorization:'Bearer '+this.tokens[producer],'content-type':'application/json'},body:JSON.stringify(body)});
    const reader=response.body?.getReader();if(!reader)throw Error('Missing climbing receipt');
    let size=0;const chunks:Uint8Array[]=[];
    try{for(;;){const value=await reader.read();if(value.done)break;size+=value.value.length;
      if(size>2_097_152)throw Error('Climbing receipt exceeds its bound');chunks.push(value.value);}
      return {status:response.status,body:JSON.parse(Buffer.concat(chunks,size).toString('utf8'))};
    }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  }
}
