import {describe,it,expect} from 'vitest';
import sharp from 'sharp';
import {guidebookImage} from '../src/guidebook-images.js';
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
});
