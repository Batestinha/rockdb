import sharp from 'sharp';
sharp.concurrency(1);
sharp.cache({memory:32,files:0,items:8});

/** A print derivative of an already hash-verified frozen original. Its aspect
 * and automatic orientation match the normalized topo coordinate system. */
export async function guidebookImage(original:Buffer){
 const options={failOn:'warning' as const,limitInputPixels:100_000_000,sequentialRead:true};
 const metadata=await sharp(original,options).metadata();
 if(!['jpeg','png','webp'].includes(metadata.format??'')||(metadata.pages??1)!==1)throw Error('Unsupported guidebook photo');
 const bytes=await sharp(original,options).autoOrient().resize({width:2400,height:2400,fit:'inside',withoutEnlargement:true})
  .toColourspace('srgb').flatten({background:'#ffffff'}).jpeg({quality:88,chromaSubsampling:'4:4:4'}).toBuffer();
 if(bytes.length>8*1024**2)throw Error('A print photo exceeds 8 MB');
 return {bytes,type:'image/jpeg'};
}
