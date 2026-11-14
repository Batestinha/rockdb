import {createHash,randomUUID} from 'node:crypto';
import pg from 'pg';
import sharp from 'sharp';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {ClimbAssets} from '../src/climb-assets.js';

const url=process.env.ROCKDB_TEST_DATABASE_URL;
describe.skipIf(!url)('immutable RockSuite photographs',()=>{
  let write:pg.Pool,read:pg.Pool;
  beforeAll(()=>{
    const target=new URL(url!);
    if(target.hostname!=='127.0.0.1'||target.pathname!=='/rockdb_test')throw Error('Use the isolated RockDB test database');
    write=new pg.Pool({connectionString:url,options:'-c role=rockdb_api_write'});
    read=new pg.Pool({connectionString:url,options:'-c role=rockdb_api_read'});
  });
  afterAll(async()=>{await Promise.all([write?.end(),read?.end()]);});
  const photograph=async()=>{
    const bytes=await sharp({create:{width:31,height:23,channels:3,background:'#778866'}}).jpeg().toBuffer();
    return {schemaVersion:1,contract:'rocksuite.photo-asset.v1',assetId:randomUUID(),sha256:createHash('sha256').update(bytes).digest('hex'),
      mimeType:'image/jpeg',width:31,height:23,imageBase64:bytes.toString('base64')};
  };
  it('stores real bytes once and returns the exact same receipt on retries',async()=>{
    const assets=new ClimbAssets(write as never),asset=await photograph();
    const receipt=await assets.stage(asset);
    expect(await assets.stage(asset)).toEqual(receipt);
    expect((await new ClimbAssets(read as never).read(asset.assetId,asset.sha256))?.bytes.toString('base64')).toBe(asset.imageBase64);
    expect(await assets.read(asset.assetId,'a'.repeat(64))).toBeUndefined();
    await expect(assets.stage({...asset,width:32})).rejects.toThrow();
    const replacement=await photograph();replacement.imageBase64=Buffer.from('another image').toString('base64');
    await expect(assets.stage({...replacement,assetId:asset.assetId})).rejects.toThrow();
    await expect(write.query('DELETE FROM catalog.climb_assets WHERE asset_id=$1',[asset.assetId])).rejects.toThrow();
    await expect(read.query("INSERT INTO catalog.climb_assets(asset_id,sha256,mime_type,width,height,bytes) VALUES($1,$2,'image/jpeg',1,1,$3)",
      [randomUUID(),'a'.repeat(64),Buffer.from([255,216,255])])).rejects.toThrow(/permission/iu);
  });
  it('rejects forged content hashes and JPEGs that cannot be decoded',async()=>{
    const assets=new ClimbAssets(write as never),asset=await photograph();
    await expect(assets.stage({...asset,sha256:'0'.repeat(64)})).rejects.toThrow();
    const bytes=Buffer.from(asset.imageBase64,'base64').subarray(0,180);
    await expect(assets.stage({...asset,imageBase64:bytes.toString('base64'),sha256:createHash('sha256').update(bytes).digest('hex')})).rejects.toThrow();
    expect(await assets.receipt(asset.assetId)).toBeUndefined();
  });
});
