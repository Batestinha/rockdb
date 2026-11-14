import type pg from 'pg';

/** Explicitly marked, single-statement index migrations run outside BEGIN.
 * The migrator's existing session lock still serializes migration ownership. */
export function concurrentIndex(sql:string){
  if(!sql.startsWith('-- rockdb:concurrent-index\n'))return null;
  const match=/^-- rockdb:concurrent-index\nCREATE INDEX CONCURRENTLY ([a-z][a-z0-9_]*) ON ([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)\(([^;]+)\)(?: WHERE ([^;]+))?;\s*$/u.exec(sql);
  if(!match)throw Error('A concurrent index migration must contain one CREATE INDEX CONCURRENTLY statement');
  if(!/^[a-z][a-z0-9_]*(?: (?:ASC|DESC))?(?:,\s*[a-z][a-z0-9_]*(?: (?:ASC|DESC))?)*$/u.test(match[4]!)||
    match[5]!==undefined&&!/^[a-z][a-z0-9_]* IS NOT NULL$/u.test(match[5]))throw Error('Unsupported concurrent index definition');
  return {name:match[1]!,schema:match[2]!,table:match[3]!};
}
export async function applyConcurrentIndex(client:pg.Client,sql:string){
  const index=concurrentIndex(sql);if(!index)throw Error('Not a concurrent index migration');
  const qualified=`${index.schema}.${index.name}`;
  const existing=(await client.query(`SELECT i.indisvalid,i.indrelid=to_regclass($2) expected_table,pg_get_indexdef(i.indexrelid) definition,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conindid=i.indexrelid) constraint_owned
    FROM pg_index i WHERE i.indexrelid=to_regclass($1)`,[qualified,`${index.schema}.${index.table}`])).rows[0];
  if(existing){
    const normalize=(value:string)=>value.toLowerCase().replace('-- rockdb:concurrent-index','').replace('concurrently','').replace('using btree','').replace(/[\s"();]/gu,'');
    if(!existing.expected_table||existing.constraint_owned||normalize(existing.definition)!==normalize(sql))throw Error('Concurrent index name belongs to another object');
    // A crash can leave a valid index before its receipt. Preserve it. An invalid
    // build is repairable only when its exact, simple definition matches ours.
    if(existing.indisvalid)return;
    await client.query(`DROP INDEX CONCURRENTLY ${qualified}`);
  }
  await client.query(sql);
}
