import {createHash,randomUUID} from 'node:crypto';
import pg from 'pg';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {SourceMapService,readSourceMapImage,sourceMapAssetId,sourceMapPlaceKey} from '../src/source-maps.js';

const url=process.env.ROCKDB_TEST_DATABASE_URL;
const jpeg=(text:string)=>Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]),Buffer.from(text)]);
const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const image=(bytes:Buffer)=>({imageSha256:sha(bytes),mimeType:'image/jpeg',width:100,height:140,imageBase64:bytes.toString('base64')});

describe.skipIf(!url)('source maps against migrated PostgreSQL',()=>{
  let admin:pg.Pool,write:pg.Pool,read:pg.Pool;
  beforeAll(()=>{
    if(!/unattended|rockdb_test/.test(new URL(url!).pathname))throw new Error('Use the isolated unattended test database.');
    admin=new pg.Pool({connectionString:url});
    write=new pg.Pool({connectionString:url,options:'-c role=rockdb_api_write'});
    read=new pg.Pool({connectionString:url,options:'-c role=rockdb_api_read'});
  });
  afterAll(async()=>{await Promise.all([admin?.end(),write?.end(),read?.end()]);});
  const run=randomUUID(),sourceId=randomUUID(),documentId=randomUUID(),page=jpeg('page '+run),figure=jpeg('figure '+run);
  const delivery=(subject:string,revision:number,maps=[{mapId:'map-a',page:12,citation:'Guide, p. 12 (original guide map)',
    crop:[0.1,0.2,0.5,0.4],markers:6,full:image(page),cropped:image(figure)}])=>({schemaVersion:1,contract:'rockingest.source-map.v1',
    sourceId,sourceDocumentId:documentId,sourceSubjectId:subject,subjectKind:'SECTOR',revision,maps});
  const offered=async(key:string)=>(await new SourceMapService(write as never,read as never).changes('0',100)).entries.filter(entry=>entry.placeId===key);

  it('offers a place once the owner knows it, again only when its set changes, and serves its bytes',async()=>{
    const service=new SourceMapService(write as never,read as never),subject='sector-'+run,key=sourceMapPlaceKey(sourceId,subject);
    const first=await service.receive(delivery(subject,1));
    expect(first.replayed).toBe(false);
    expect(await service.receive(delivery(subject,1))).toEqual({sequence:first.sequence,replayed:true});
    // Not yet an owner place: it waits, it is not skipped.
    expect(await offered(key)).toEqual([]);
    await write.query(`INSERT INTO community.climbing_cache(id,revision,available,aliases,kind) VALUES($1,1,true,$2,'SECTOR')`,[randomUUID(),[key]]);
    const [entry]=await offered(key);
    expect(entry).toBeDefined();
    // Nothing changed: no new revision, nothing written.
    expect(await service.announce()).toBe(0);
    expect(await offered(key)).toEqual([entry]);
    // A new revision of the set is offered again, above everything before it.
    await service.receive(delivery(subject,2,[]));
    const [again]=await offered(key);
    expect(BigInt(again!.sequence)).toBeGreaterThan(BigInt(entry!.sequence));
    // Bytes are served only under a media identity a delivery named.
    const pageAsset=sourceMapAssetId(key,'map-a','PAGE',sha(page));
    expect((await readSourceMapImage(read as never,pageAsset,sha(page)))?.bytes.equals(page)).toBe(true);
    expect(await readSourceMapImage(read as never,sourceMapAssetId(key,'map-a','FIGURE',sha(page)),sha(page))).toBeUndefined();
    expect(await readSourceMapImage(read as never,randomUUID(),sha(figure))).toBeUndefined();
  });
  it('refuses a lower revision or a changed one, and stores a page shared by two places once',async()=>{
    const service=new SourceMapService(write as never,read as never),subject='other-'+run;
    await service.receive(delivery(subject,3));
    await expect(service.receive(delivery(subject,2))).rejects.toMatchObject({code:'source_map_conflict'});
    await expect(service.receive(delivery(subject,3,[]))).rejects.toMatchObject({code:'source_map_conflict'});
    expect((await admin.query('SELECT count(*)::int count FROM catalog.source_map_images WHERE sha256=$1',[sha(page)])).rows[0].count).toBe(1);
  });
  it('keeps deliveries and images immutable, digest-checked and out of the reader\'s reach',async()=>{
    await expect(write.query(`UPDATE catalog.source_map_deliveries SET revision=revision WHERE source_id=$1`,[sourceId])).rejects.toThrow();
    await expect(write.query(`DELETE FROM catalog.source_map_images WHERE sha256=$1`,[sha(page)])).rejects.toThrow();
    await expect(write.query(`INSERT INTO catalog.source_map_images(sha256,mime_type,width,height,bytes) VALUES($1,'image/jpeg',1,1,$2)`,
      ['0'.repeat(64),jpeg('x')])).rejects.toThrow(/check/iu);
    await expect(read.query(`INSERT INTO catalog.source_map_media_places(place_key,delivery_sequence,revision) VALUES('x:y',1,1)`)).rejects.toThrow(/permission/iu);
  });
});
