import sharp from 'sharp';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import type {DatabasePool} from './database.js';

export const ClimbAssetSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('rocksuite.photo-asset.v1'),
  assetId:z.string().uuid(),sha256:z.string().regex(/^[a-f0-9]{64}$/u),mimeType:z.literal('image/jpeg'),
  width:z.number().int().min(1).max(20000),height:z.number().int().min(1).max(20000),imageBase64:z.string().min(1).max(45_000_000),
}).strict();
const digest=(v:unknown)=>createHash('sha256').update(canonicalValue(v)).digest('hex');
export class ClimbAssetConflict extends Error{readonly statusCode=409;readonly code='climb_asset_conflict';}
export class ClimbAssets{
  constructor(private readonly pool:DatabasePool){}
  async stage(raw:unknown){
    const asset=ClimbAssetSchema.parse(raw),bytes=Buffer.from(asset.imageBase64,'base64');
    if(bytes.length>32*1024*1024||bytes[0]!==255||bytes[1]!==216||bytes[2]!==255||createHash('sha256').update(bytes).digest('hex')!==asset.sha256)
      throw new ClimbAssetConflict('The photograph does not match its declared content');
    const info=await sharp(bytes,{limitInputPixels:80_000_000,failOn:'error'}).metadata();
    if(info.format!=='jpeg'||info.width!==asset.width||info.height!==asset.height)throw new ClimbAssetConflict('The photograph dimensions do not match its content');
    // Header metadata alone does not establish that a truncated JPEG can render.
    await sharp(bytes,{limitInputPixels:80_000_000,failOn:'error'}).stats();
    const existing=(await this.pool.query('SELECT sha256,width,height FROM catalog.climb_assets WHERE asset_id=$1',[asset.assetId])).rows[0];
    if(existing&&(existing.sha256!==asset.sha256||existing.width!==asset.width||existing.height!==asset.height))throw new ClimbAssetConflict('A permanent asset cannot change');
    if(!existing)await this.pool.query(`INSERT INTO catalog.climb_assets(asset_id,sha256,mime_type,width,height,bytes)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(asset_id) DO NOTHING`,[asset.assetId,asset.sha256,asset.mimeType,asset.width,asset.height,bytes]);
    const receipt=await this.receipt(asset.assetId);
    if(receipt?.sha256!==asset.sha256||receipt.width!==asset.width||receipt.height!==asset.height||receipt.byteSize!==bytes.length)throw new ClimbAssetConflict('A permanent asset cannot change');
    return receipt;
  }
  async receipt(assetId:string){
    return (await this.receipts([assetId]))[0];
  }
  async receipts(ids:string[]){
    const rows=(await this.pool.query('SELECT asset_id,sha256,mime_type,width,height,octet_length(bytes) byte_size FROM catalog.climb_assets WHERE asset_id=ANY($1::uuid[]) ORDER BY asset_id',[ids])).rows;
    return rows.map(row=>{
      const unsigned={schemaVersion:1,contract:'rocksuite.photo-asset.receipt.v1',assetId:row.asset_id,sha256:row.sha256,mimeType:row.mime_type,
        width:row.width,height:row.height,byteSize:row.byte_size};
      return {...unsigned,receiptSha256:digest(unsigned)};
    });
  }
  async read(assetId:string,sha256:string){
    const row=(await this.pool.query('SELECT bytes,mime_type FROM catalog.climb_assets WHERE asset_id=$1 AND sha256=$2',[assetId,sha256])).rows[0];
    if(!row||createHash('sha256').update(row.bytes).digest('hex')!==sha256)return undefined;
    return {bytes:row.bytes as Buffer,type:row.mime_type as string};
  }
}
