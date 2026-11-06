import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import pg from 'pg';

/** Disposable owner cache only. Existing rows, native work and immutable
 * provenance remain intact while the normal authenticated consumer replays. */
export async function resetClimbingReplica(client,operationId){
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(operationId))throw Error('A unique operation UUID is required');
  try{
    await client.query('BEGIN');await client.query("SET LOCAL lock_timeout='15s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdb:climbing-cache',0))");
    const before=(await client.query('SELECT through::text,ready FROM community.climbing_cache_state WHERE singleton FOR UPDATE')).rows[0];
    if(!before)throw Error('Climbing cache is not installed');
    const retained=(await client.query('SELECT count(*)::int records FROM community.climbing_cache')).rows[0].records;
    await client.query('UPDATE community.climbing_cache_state SET through=0,ready=false,refreshed_at=NULL WHERE singleton');
    await client.query('COMMIT');
    return {operationId,operation:'REPLAY_CLIMBING_CACHE',application:'rockdb',at:new Date().toISOString(),before,after:{through:'0',ready:false},retainedRecords:retained};
  }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  let client;
  try{
    const path=process.env.CLIMBING_CACHE_DATABASE_URL_FILE;
    if(!path||!isAbsolute(path))throw Error('A private database URL file is required');
    const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);let connectionString;
    try{const s=await file.stat();if(!s.isFile()||s.size<1||s.size>4096||(s.mode&0o077)!==0)throw Error('Invalid database URL file');
      connectionString=(await file.readFile('utf8')).trim();}finally{await file.close();}
    client=new pg.Client({connectionString,connectionTimeoutMillis:5000,query_timeout:30000});await client.connect();
    console.log(JSON.stringify(await resetClimbingReplica(client,process.argv[2])));
  }catch{console.error(JSON.stringify({event:'climbing-cache-replay-failed'}));process.exitCode=1;}
  finally{await client?.end();}
}
