import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {access,open,readFile,rename,unlink,writeFile} from 'node:fs/promises';
const [key,sizeText,expectedMd5]=process.argv.slice(2),size=Number(sizeText);
if(!/^\d{8}\.pmtiles$/.test(key??'')||!Number.isSafeInteger(size)||size<=0||size>256*1024**3||!/^[A-Za-z0-9+/]{22}==$/.test(expectedMd5??''))throw Error('Expected immutable build key, byte size, and upstream MD5');
const file='/maps/world-'+key,part=file+'.part',receipt=file+'.receipt.json',checkpoint=part+'.json',source='https://build.protomaps.com/'+key,chunkSize=32*1024**2;
try{await access(file);throw Error('Archive already exists; never overwrite a retained dataset');}catch(e){if(e.code!=='ENOENT')throw e;}
let completed=new Set(),handle;
try{
 const saved=JSON.parse(await readFile(checkpoint,'utf8'));
 if(saved.source!==source||saved.size!==size||saved.expectedMd5!==expectedMd5||saved.chunkSize!==chunkSize||!Array.isArray(saved.completed))throw Error('Resume metadata differs');
 completed=new Set(saved.completed);handle=await open(part,'r+');if((await handle.stat()).size!==size)throw Error('Resume file size differs');
}catch(e){if(e.code!=='ENOENT')throw e;handle=await open(part,'wx',0o644);await handle.truncate(size);}
const count=Math.ceil(size/chunkSize);
if([...completed].some(i=>!Number.isInteger(i)||i<0||i>=count))throw Error('Invalid resume ranges');
let checkpointWrite=Promise.resolve(),next=0,reported=completed.size;
function save(){const state=JSON.stringify({owner:'rockdb',source,size,expectedMd5,chunkSize,completed:[...completed].sort((a,b)=>a-b)});
 checkpointWrite=checkpointWrite.then(async()=>{await writeFile(checkpoint+'.tmp',state,{mode:0o644});await rename(checkpoint+'.tmp',checkpoint);});return checkpointWrite;}
await save();
async function worker(){
 while(next<count){const i=next++;if(completed.has(i))continue;const start=i*chunkSize,end=Math.min(size,start+chunkSize)-1,length=end-start+1;
  for(let attempt=0;;attempt++){
   try{
    const response=await fetch(source,{headers:{range:`bytes=${start}-${end}`,'accept-encoding':'identity'},redirect:'error',signal:AbortSignal.timeout(180000)});
    if(response.status!==206||response.headers.get('content-range')!==`bytes ${start}-${end}/${size}`||Number(response.headers.get('content-length'))!==length){await response.body?.cancel();throw Error('Archive range metadata differs');}
    const bytes=Buffer.alloc(length);let received=0;
    for await(const piece of response.body){if(received+piece.length>length)throw Error('Range exceeds declared size');bytes.set(piece,received);received+=piece.length;}
    if(received!==length)throw Error('Incomplete archive range');
    let written=0;while(written<length)written+=(await handle.write(bytes,written,length-written,start+written)).bytesWritten;
    completed.add(i);await save();if(completed.size-reported>=32){reported=completed.size;console.log(JSON.stringify({completedRanges:completed.size,totalRanges:count,downloaded:Math.min(size,completed.size*chunkSize)}));}break;
   }catch(error){if(attempt>=5)throw error;await new Promise(resolve=>setTimeout(resolve,1000*2**attempt));}
  }
 }
}
try{const results=await Promise.allSettled(Array.from({length:4},()=>worker()));const failed=results.find(r=>r.status==='rejected');if(failed)throw failed.reason;await handle.sync();}finally{await checkpointWrite;await handle.close();}
const sha=createHash('sha256'),md5=createHash('md5');let bytes=0;
for await(const chunk of createReadStream(part,{highWaterMark:4*1024**2})){bytes+=chunk.length;sha.update(chunk);md5.update(chunk);}
if(bytes!==size||md5.digest('base64')!==expectedMd5)throw Error('Archive failed complete-file upstream integrity verification');
const sha256=sha.digest('hex');await rename(part,file);
const value={owner:'rockdb',source,file,byteSize:bytes,sha256,upstreamMd5:expectedMd5,verifiedAt:new Date().toISOString(),removalCondition:'Retire only after replacement qualification and all deployment or download references have expired'};
await writeFile(receipt,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o644});await unlink(checkpoint);console.log(JSON.stringify(value));
