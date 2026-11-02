import sharp from 'sharp';
sharp.concurrency(1);
sharp.cache({memory:32,files:0,items:8});

/** A print derivative of an already hash-verified frozen original. Its aspect
 * and automatic orientation match the normalized topo coordinate system. */
/** A5 pages print photos at most ~124 mm wide; 1800 px keeps them above 300 dpi. */
export async function guidebookImage(original:Buffer,maximumEdge=2400){
 const options={failOn:'warning' as const,limitInputPixels:100_000_000,sequentialRead:true};
 const metadata=await sharp(original,options).metadata();
 if(!['jpeg','png','webp'].includes(metadata.format??'')||(metadata.pages??1)!==1)throw Error('Unsupported guidebook photo');
 const bytes=await sharp(original,options).autoOrient().resize({width:maximumEdge,height:maximumEdge,fit:'inside',withoutEnlargement:true})
  .toColourspace('srgb').flatten({background:'#ffffff'}).jpeg({quality:88,chromaSubsampling:'4:4:4'}).toBuffer();
 return {bytes,type:'image/jpeg'};
}

const dctColorTransform=/(\/Filter\s*\/DCTDecode\s+)\/ColorTransform\s+0(?=[\s/>])/g;
/** Chromium's PDF writer marks every embedded JPEG `/ColorTransform 0`. Viewers that honour the key,
 * such as Pdf4Qt, then skip YCbCr to RGB and show photos pink and green. These JPEGs are YCbCr, so the
 * key is blanked with spaces: offsets stay intact and the cross-reference table remains valid. */
export function withViewerSafeJpegColor(pdf:Buffer){
 const text=pdf.toString('latin1'),fixed=text.replace(dctColorTransform,(whole,lead:string)=>lead+' '.repeat(whole.length-lead.length));
 return fixed===text?pdf:Buffer.from(fixed,'latin1');
}
