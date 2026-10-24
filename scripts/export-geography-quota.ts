import pg from 'pg';
import {randomUUID} from 'node:crypto';
const url=process.env.ROCKDB_MIGRATOR_DATABASE_URL;
if(!url)throw Error('Rockdb operator database capability required');
const pool=new pg.Pool({connectionString:url,max:1});
try{
 const usage=(await pool.query(`SELECT provider,to_char(day,'YYYY-MM-DD') AS "day",requests FROM catalog.geographic_search_usage WHERE day>=timezone('UTC',clock_timestamp())::date-1 ORDER BY provider,day`)).rows.map(r=>({...r,requests:Number(r.requests)}));
 console.info(JSON.stringify({schemaVersion:1,contract:'topomare.geography-quota-handoff.v1',id:randomUUID(),producer:'rockdb',observedAt:new Date().toISOString(),usage}));
}finally{await pool.end();}
