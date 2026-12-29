import sharp from 'sharp';
import {createHash} from 'node:crypto';
import {setImmediate as yieldThread} from 'node:timers/promises';

/** Derived presentation only. The caller must authorize and verify the source
 * and, for a native topo, the matching unmarked background on every read. */
export const PHOTO_TONE='photo-v1';
type Asset={bytes:Buffer;type:string};
type Raster={data:Buffer;width:number;height:number};
type Derivative=Asset&{sha256:string};
const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const clamp=(x:number,min=0,max=1)=>Math.max(min,Math.min(x,max));
const smooth=(x:number)=>{const t=clamp(x);return t*t*(3-2*t);};
const linear=Float64Array.from({length:256},(_,i)=>i<=10?i/3294.6:((i/255+.055)/1.055)**2.4);
const encode=Uint8Array.from({length:65536},(_,i)=>{
  const x=i/65535;
  return Math.round(255*(x<=.0031308?12.92*x:1.055*x**(1/2.4)-.055));
});
const lightness=(y:number)=>y<.008856?903.3*y:116*Math.cbrt(y)-16;
const luminance=(l:number)=>l<8?l/903.3:((l+16)/116)**3;
const luma=(pixels:Buffer,i:number)=>.2126*linear[pixels[i]!]!+.7152*linear[pixels[i+1]!]!+.0722*linear[pixels[i+2]!]!;
const batch=16384;

export function photoCurve(low:number,mid:number,high:number){
  const spread=high-low;
  if(spread<5 || (mid>=50 && mid<=55 && spread>=60 && spread<=80))return;
  const stops=clamp(Math.log2(luminance(52.5)/luminance(mid)),-1.5,1.5);
  const gain=2**stops;
  // Roll off towards white. Preserve the black point, even on very dark scans.
  const lift=(l:number)=>{
    const y=luminance(l);
    return lightness(y*gain/(1+y**1.25*(gain-1)));
  };
  const centre=lift(mid),span=lift(high)-lift(low);
  const contrast=clamp((span<60?62:span>80?79:span)/span,.86,1.21);
  const table=Float32Array.from({length:10001},(_,i)=>{
    const l=lift(i/100),roll=Math.min(smooth(l/16),smooth((100-l)/19));
    return l+roll*(l-centre)*(contrast-1);
  });
  return {stops,table};
}

async function decode(bytes:Buffer):Promise<Raster|undefined>{
  const input=sharp(bytes,{limitInputPixels:80_000_000,failOn:'warning',sequentialRead:true});
  const m=await input.metadata();
  if(!['jpeg','webp','png'].includes(m.format??'')||(m.pages??1)!==1||m.hasAlpha&&(m.width*m.height>6_000_000||!(await input.clone().stats()).isOpaque))return;
  // One bounded working image. Full-size originals remain available for zoom and evidence.
  const {data,info}=await input.autoOrient().resize({width:2400,height:2400,fit:'inside',withoutEnlargement:true})
    .toColourspace('srgb').removeAlpha().raw().toBuffer({resolveWithObject:true});
  if(info.width<24||info.height<24||info.channels!==3)return;
  return {data,width:info.width,height:info.height};
}

// Printed guides have no separate ink layer. Suppress red and ochre pixels
// only where there is a contiguous patch of ink, to avoid picking up grain.
async function inkMask({data,width,height}:Raster){
  const mask=Buffer.alloc(width*height);
  for(let j=0;j<mask.length;j++){
    if(j%batch===0)await yieldThread();
    const i=3*j,r=data[i]!,g=data[i+1]!,b=data[i+2]!;
    if((r-b>55&&g-b>29&&r>112&&g>82&&r-g<57&&g<r+12)||(r>154&&r-g>85&&r-b>80))mask[j]=255;
  }
  return sharp(mask,{raw:{width,height,channels:1}}).greyscale().blur(1.25).raw().toBuffer();
}
const ink=(mask:Buffer,j:number)=>smooth((mask[j]!-60)/98);

function measure({data,width,height}:Raster,mask:Buffer){
  const hist=new Float64Array(1001);
  // Bound analysis independently of image resolution. Favour the centre
  // of the frame and discount bright sky, page margins and guide markings.
  const step=Math.max(1,Math.ceil(Math.sqrt(width*height/160000)));
  const weight=(x:number)=>Math.exp(-9*(x-.5)**2);
  const columns=Float64Array.from({length:width},(_,x)=>weight(x/width));
  let total=0;
  for(let y=0;y<height;y+=step){
    const row=weight(y/height);
    for(let x=0;x<width;x+=step){
      const j=y*width+x,l=lightness(luma(data,3*j));
      const w=row*columns[x]!*(1-ink(mask,j))*(1-.88*smooth((l-84)/12));
      hist[Math.round(10*l)]!+=w;total+=w;
    }
  }
  function percentile(p:number){
    let sum=0;
    for(let i=0;i<hist.length;i++){sum+=hist[i]!;if(sum>=p*total)return i/10;}
    return 100;
  }
  return photoCurve(percentile(.05),percentile(.5),percentile(.95));
}

async function render(bytes:Buffer,background?:Buffer):Promise<Derivative|undefined>{
  const photo=await decode(background??bytes);
  if(!photo)return;
  const {data,width,height}=photo,raw={width,height,channels:3 as const};
  const mask=await inkMask(photo),curve=measure(photo,mask);
  if(!curve)return;
  const composite=background?await decode(bytes):undefined;
  if(background&&(!composite||composite.width!==width||composite.height!==height))return;
  const blur=(sigma:number)=>sharp(data,{raw}).blur(sigma).raw().toBuffer();
  const base=await blur(5),soft=await blur(.66);
  const smoothing=.32*smooth(curve.stops);
  const result=composite?.data??Buffer.from(data);
  let changed=0;
  for(let j=0;j<width*height;j++){
    if(j%batch===0)await yieldThread();
    const i=3*j;
    // A native route, its antialiased edge and all labels are preserved
    // pixel for pixel. Never infer a route from its colour.
    if(composite&&(result[i]!==data[i]||result[i+1]!==data[i+1]||result[i+2]!==data[i+2])){
      if(++changed>width*height*.2)return;
      continue;
    }
    const y=luma(data,i),protect=ink(mask,j);
    if(!y||protect===1)continue;
    const l=lightness(y),s=lightness(luma(soft,i)),b=lightness(luma(base,i));
    const ll=curve.table[Math.round((l+smoothing*(s-l))*100)]!;
    const roll=Math.min(smooth(ll/16),smooth((100-ll)/19));
    const v=luminance(clamp(ll+roll*.105*clamp(s-b,-12,12),0,100));
    const peak=linear[Math.max(data[i]!,data[i+1]!,data[i+2]!)]!;
    const chroma=Math.min((1-v)/Math.max(1e-8,peak-y),(v/y)**(v>y?.76:1));
    for(let k=i;k<i+3;k++){
      const channel=data[k]!,value=encode[Math.round(65535*clamp(v+(linear[channel]!-y)*chroma))]!;
      result[k]=Math.round(value+(channel-value)*protect);
    }
  }
  const output=sharp(result,{raw});
  const image=composite?await output.png({compressionLevel:3}).toBuffer():
    await output.jpeg({quality:95,chromaSubsampling:'4:4:4'}).toBuffer();
  return {bytes:image,type:composite?'image/png':'image/jpeg',sha256:sha(image)};
}

/** One render at a time, coalesced by immutable inputs. A failure or a
 * saturated queue must never displace a usable photo with a broken slide. */
export class PhotoPipeline{
  private readonly cache=new Map<string,Derivative|null>();
  private readonly pending=new Map<string,Promise<Derivative|undefined>>();
  private tail=Promise.resolve();
  private used=0;
  private queued=0;
  constructor(private readonly budget=24*1024*1024){}
  async prepare(source:Asset,background?:Asset){
    const size=source.bytes.length+(background?.bytes.length??0);
    if(size>this.budget)return;
    const key=PHOTO_TONE+':'+sha(source.bytes)+':'+(background?sha(background.bytes):'');
    const hit=this.cache.get(key);
    if(hit!==undefined){
      this.cache.delete(key);this.cache.set(key,hit);
      return hit??undefined;
    }
    const existing=this.pending.get(key);
    if(existing)return existing;
    if(this.pending.size>=12||this.queued+size>this.budget)return;
    this.queued+=size;
    const job=this.tail.then(()=>render(source.bytes,background?.bytes)).then(value=>{
      this.cache.set(key,value??null);
      this.used+=value?.bytes.length??0;
      while(this.cache.size&&(this.used>this.budget||this.cache.size>256)){
        const oldest=this.cache.keys().next().value!;
        this.used-=this.cache.get(oldest)?.bytes.length??0;
        this.cache.delete(oldest);
      }
      return value;
    }).catch(()=>undefined).finally(()=>{this.queued-=size;this.pending.delete(key);});
    this.pending.set(key,job);
    this.tail=job.then(()=>undefined);
    return job;
  }
}
export const photoPipeline=new PhotoPipeline();
