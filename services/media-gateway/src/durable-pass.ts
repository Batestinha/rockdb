/** Platform DBOS dispatch v1. Only named, bounded passes are addressable.
 * The application owns the transaction, authorization and durable receipt. */
import {createServer,type Server} from 'node:net';
import {chmodSync} from 'node:fs';

type Pass = (signal:AbortSignal)=>Promise<number>;
type Result = {wait:number}|{failed:true}|{disabled:true};
type Action = (id:string)=>Promise<Result>;
const actions=new Map<string,Action>();
let listener:Server|undefined;
const endpoint='/tmp/topomare-work.sock';

export function listenForWork(){
  if(listener)return;
  // Each image has its own tmpfs. Never unlink another process’s live endpoint.
  listener=createServer(socket=>{
    socket.on('error',()=>socket.destroy());
    socket.setTimeout(5000,()=>socket.destroy());
    let data='';
    socket.setEncoding('utf8');
    socket.on('data',chunk=>{
      data+=chunk;
      if(data.length>200){socket.destroy();return;}
      if(!data.includes('\n'))return;
      socket.pause();
      socket.setTimeout(0);
      const match=/^([a-z-]+) ([a-f0-9-]{36})\n$/.exec(data);
      if(!match){socket.destroy();return;}
      const action=actions.get(match[1]!);
      if(!action){socket.end('{"disabled":true}\n');return;}
      void action(match[2]!).then(result=>socket.end(JSON.stringify(result)+'\n'),()=>socket.destroy());
    });
  });
  listener.listen(endpoint,()=>chmodSync(endpoint,0o600));

}

export function durablePass(name:string,pass:Pass,onError:(error:unknown)=>void){
  if(!/^[a-z-]+$/.test(name)||actions.has(name))throw Error('Invalid or duplicate workflow');
  const controller=new AbortController();
  let active:Promise<Result>|undefined,previous:string|undefined,receipt:Result|undefined;
  const run:Action=async id=>{
    if(active)await active;
    if(controller.signal.aborted)return {disabled:true};
    if(id===previous&&receipt)return receipt;
    if(active)return {failed:true};
    active=(async():Promise<Result>=>{
      try{
        const wait=await pass(controller.signal);
        if(!Number.isFinite(wait))throw Error('Invalid workflow interval');
        return {wait:Math.min(86400000,Math.max(100,Math.ceil(wait)))};
      }catch(error){onError(error);return {failed:true};}
    })();
    try{receipt=await active;previous=id;return receipt;}
    finally{active=undefined;}
  };
  actions.set(name,run);
  return Object.assign(async()=>{
    actions.delete(name);
    controller.abort();
    await active;
    if(!actions.size){listener?.close();listener=undefined;}
  },{run});
}

export async function serveWorker(name:string,pass:Pass,onError:(error:unknown)=>void,wake?:()=>void){
  const stop=durablePass(name,pass,onError);
  listenForWork();
  await new Promise<void>(resolve=>{
    function drain(){
      process.off('SIGINT',drain);
      process.off('SIGTERM',drain);
      wake?.();
      resolve();
    }
    process.once('SIGINT',drain);
    process.once('SIGTERM',drain);
  });
  await stop();
}
