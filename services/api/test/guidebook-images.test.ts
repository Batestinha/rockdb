import {describe,it,expect} from 'vitest';
import sharp from 'sharp';
import {chromium} from 'playwright-core';
import {guidebookImage,withViewerSafeJpegColor} from '../src/guidebook-images.js';
import {renderGuidebook} from '../src/guidebook-service.js';
import {GUIDEBOOK_MEDIA_ORIGIN} from '../src/guidebook-template.js';
describe('bounded guidebook images',()=>{
 it('fits a large original to print size and preserves its oriented aspect',async()=>{
  const original=await sharp({create:{width:4000,height:3000,channels:3,background:'#123456'}}).jpeg().withMetadata({orientation:6}).toBuffer();
  const before=Buffer.from(original),result=await guidebookImage(original),metadata=await sharp(result.bytes).metadata();
  expect(result.type).toBe('image/jpeg');expect(metadata.width).toBe(1800);expect(metadata.height).toBe(2400);
  expect(metadata.orientation).toBeUndefined();expect(original.equals(before)).toBe(true);expect(result.bytes.length).toBeLessThan(8*1024**2);
 });
 it('rejects non-photo formats before passing them to the renderer',async()=>{
  await expect(guidebookImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>'))).rejects.toThrow('Unsupported');
 });
 it('blanks the JPEG colour-transform key without moving any PDF byte offset',()=>{
  const body='1 0 obj\n<</Type /XObject\n/Filter /DCTDecode\n/ColorTransform 0\n/Length 3>> stream\n\xff\xd8\xff\nendstream\n',pdf=Buffer.from(body,'latin1'),fixed=withViewerSafeJpegColor(pdf);
  expect(fixed.length).toBe(pdf.length);expect(fixed.includes('/ColorTransform')).toBe(false);expect(fixed.includes('/Filter /DCTDecode')).toBe(true);expect(fixed.includes('/Length 3>> stream\n\xff\xd8\xff','latin1')).toBe(true);
 });
 it('leaves a PDF without that key, and other uses of the name, untouched',()=>{
  for(const body of ['<</Filter /FlateDecode>>','<</Filter /DCTDecode /DecodeParms <</ColorTransform 1>>>>','(/ColorTransform 0)']){const pdf=Buffer.from(body,'latin1');expect(withViewerSafeJpegColor(pdf)).toBe(pdf);}
 });
 it('renders photos into a PDF that no viewer can read with untransformed JPEG colour',async()=>{
  if(!process.env.ROCKDB_GUIDEBOOK_TEST_CHROMIUM)return;
  const noise=Buffer.from(Array.from({length:64*64*3},(_,i)=>(i*37)%256)),photo=await guidebookImage(await sharp(noise,{raw:{width:64,height:64,channels:3}}).jpeg().toBuffer());
  const browser=await chromium.launch({executablePath:process.env.ROCKDB_GUIDEBOOK_TEST_CHROMIUM,headless:true,args:['--no-sandbox']});
  try{
   const html=`<!doctype html><html><head><style>@page{size:A5;margin:0}</style></head><body><main class="source-blocks"><img class="block" src="${GUIDEBOOK_MEDIA_ORIGIN}p" width="200"></main></body></html>`;
   const {bytes}=await renderGuidebook(browser,html,'A5','t','c',new Map([['p',photo]]));
   expect(bytes.includes('/DCTDecode')).toBe(true);expect(bytes.includes('/ColorTransform')).toBe(false);
  }finally{await browser.close();}
 },120000);
});
