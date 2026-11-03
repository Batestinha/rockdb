import {z} from 'zod';
import type {DatabasePool} from './database.js';

const Geometry=z.object({type:z.string().min(1).max(32),coordinates:z.array(z.unknown()).max(100000)}).passthrough().nullable();
const Item=z.object({sourceId:z.string().uuid(),sourceSubjectId:z.string().min(1).max(200),
  region:z.object({id:z.string().uuid(),name:z.string().min(1).max(240),geometry:Geometry,extent:Geometry}).strict().nullable(),
  sameAs:z.object({sourceId:z.string().uuid(),sourceSubjectId:z.string().min(1).max(200)}).strict().nullable()}).strict();
export const SourceAreaPlacesSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('rockdev.source-area-places.v1'),
  rockdevSourceId:z.string().uuid(),items:z.array(Item).max(10000)}).strict();

/** The whole current picture from Rockdev each time, so a place Rockdev regroups stays right here. */
export class SourceAreaPlacesService{
  constructor(private readonly write:DatabasePool){}
  async replace(raw:unknown){
    const body=SourceAreaPlacesSchema.parse(raw),client=await this.write.connect();
    try{
      await client.query('BEGIN');
      await client.query('DELETE FROM catalog.source_area_places WHERE rockdev_source_id=$1',[body.rockdevSourceId]);
      for(const item of body.items)await client.query(`INSERT INTO catalog.source_area_places
        (source_id,source_subject_id,rockdev_source_id,region_id,region_name,region_geometry,region_extent,same_as_source_id,same_as_subject_id)
        VALUES($1,$2,$3,$4,$5,CASE WHEN $6::text IS NULL THEN NULL ELSE ST_SetSRID(ST_GeomFromGeoJSON($6),4326) END,
          CASE WHEN $7::text IS NULL THEN NULL ELSE ST_SetSRID(ST_GeomFromGeoJSON($7),4326) END,$8,$9)`,
      [item.sourceId,item.sourceSubjectId,body.rockdevSourceId,item.region?.id??null,item.region?.name??null,
        item.region?.geometry?JSON.stringify(item.region.geometry):null,item.region?.extent?JSON.stringify(item.region.extent):null,
        item.sameAs?.sourceId??null,item.sameAs?.sourceSubjectId??null]);
      await client.query('COMMIT');
      return {items:body.items.length};
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}
    finally{client.release();}
  }
}
