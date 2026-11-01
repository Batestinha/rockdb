import {spawn} from 'node:child_process';
import {z} from 'zod';

export const MAX_DURATION_SECONDS=180;
const ProbeSchema=z.object({
  streams:z.array(z.object({codec_type:z.string(),width:z.number().int().optional(),height:z.number().int().optional()}).passthrough()),
  format:z.object({duration:z.string().optional(),format_name:z.string().optional()}).passthrough(),
}).passthrough();

export class TranscodeError extends Error{}

function run(command:string,args:string[],timeoutMs:number,maxOutput=1024*1024):Promise<string>{
  return new Promise((resolve,reject)=>{
    const child=spawn(command,args,{stdio:['ignore','pipe','pipe']});
    let out='',err='';
    child.stdout.on('data',c=>{if(out.length<maxOutput)out+=c;});
    child.stderr.on('data',c=>{err=(err+c).slice(-4000);});
    const timer=setTimeout(()=>{child.kill('SIGKILL');reject(new TranscodeError('Processing took too long'));},timeoutMs);
    child.on('error',e=>{clearTimeout(timer);reject(e);});
    child.on('close',code=>{clearTimeout(timer);code===0?resolve(out):reject(new TranscodeError(`${command} exited ${code}: ${err.split('\n').filter(Boolean).slice(-2).join(' ').slice(0,200)}`));});
  });
}

export async function probe(path:string,ffprobe='ffprobe'){
  const raw=await run(ffprobe,['-v','error','-print_format','json','-show_streams','-show_format',path],60_000).catch(()=>{throw new TranscodeError('This file is not a readable video');});
  const parsed=ProbeSchema.safeParse(JSON.parse(raw||'{}'));
  if(!parsed.success)throw new TranscodeError('This file is not a readable video');
  const video=parsed.data.streams.find(s=>s.codec_type==='video');
  const duration=Number(parsed.data.format.duration);
  if(!video||!video.width||!video.height)throw new TranscodeError('The file has no video track');
  if(!Number.isFinite(duration)||duration<=0)throw new TranscodeError('The video length could not be read');
  if(duration>MAX_DURATION_SECONDS+1)throw new TranscodeError(`Videos can be at most ${MAX_DURATION_SECONDS/60} minutes long`);
  if(video.width>8192||video.height>8192)throw new TranscodeError('The video resolution is too large');
  return {durationSeconds:duration,hasAudio:parsed.data.streams.some(s=>s.codec_type==='audio')};
}

/**
 * Re-encode to H.264/AAC MP4, longest side at most 1280 px, 30 fps cap,
 * faststart for streaming. All container metadata (GPS, device, time) and
 * chapters are dropped. Rotation is applied to the pixels by autorotate.
 */
export function transcodeArgs(input:string,output:string,options:{hasAudio:boolean;threads:number}){
  return ['-hide_banner','-nostdin','-y','-i',input,'-map','0:v:0',...(options.hasAudio?['-map','0:a:0']:[]),
    '-map_metadata','-1','-map_chapters','-1','-sn','-dn',
    '-vf',"scale='if(gte(iw,ih),min(1280,iw),-2)':'if(gte(iw,ih),-2,min(1280,ih))':flags=bicubic,format=yuv420p",'-fpsmax','30',
    '-c:v','libx264','-preset','veryfast','-crf','26','-profile:v','high','-maxrate','4M','-bufsize','8M',
    ...(options.hasAudio?['-c:a','aac','-b:a','128k','-ac','2']:['-an']),
    '-t',String(MAX_DURATION_SECONDS+1),'-threads',String(options.threads),'-movflags','+faststart','-f','mp4',output];
}
export function posterArgs(input:string,output:string,atSeconds:number){
  return ['-hide_banner','-nostdin','-y','-ss',atSeconds.toFixed(2),'-i',input,'-frames:v','1','-map_metadata','-1',
    '-vf',"scale='if(gte(iw,ih),min(640,iw),-2)':'if(gte(iw,ih),-2,min(640,ih))'",'-q:v','4','-f','image2',output];
}

export async function transcode(input:string,videoOut:string,posterOut:string,options:{ffmpeg?:string;ffprobe?:string;threads?:number}={}){
  const info=await probe(input,options.ffprobe);
  await run(options.ffmpeg??'ffmpeg',transcodeArgs(input,videoOut,{hasAudio:info.hasAudio,threads:options.threads??2}),20*60_000);
  const out=await probe(videoOut,options.ffprobe);
  const streams=JSON.parse(await run(options.ffprobe??'ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height','-print_format','json',videoOut],60_000)) as {streams:{width:number;height:number}[]};
  await run(options.ffmpeg??'ffmpeg',posterArgs(videoOut,posterOut,Math.min(1,out.durationSeconds/2)),60_000);
  return {width:streams.streams[0]!.width,height:streams.streams[0]!.height,durationMs:Math.max(1,Math.round(out.durationSeconds*1000))};
}
