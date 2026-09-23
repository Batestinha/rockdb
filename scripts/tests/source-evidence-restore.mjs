import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { readMigrationFiles } from '../migration-files.ts';
import { sqlForRunnerTransaction } from '../migration-transaction.ts';

const repository = fileURLToPath(new URL('../..', import.meta.url));
const prefix = process.env.ROCKDB_RESTORE_TEST_ARTIFACT_PREFIX;
assert.ok(prefix && isAbsolute(prefix), 'ROCKDB_RESTORE_TEST_ARTIFACT_PREFIX must be an absolute path in the disposable test lane');
const adminUrl = process.env.ROCKDB_RESTORE_TEST_ADMIN_URL;
const migratorUrl = process.env.ROCKDB_MIGRATOR_DATABASE_URL;
assert.ok(adminUrl && migratorUrl, 'explicit disposable admin and migrator database URLs are required');
const databaseUrl = (url, database) => { const result = new URL(url); result.pathname = '/' + database; return result.toString(); };
const admin = new pg.Client({ connectionString: adminUrl });
const migrator = new pg.Client({ connectionString: migratorUrl });
const quote = value => '"' + value.replaceAll('"', '""') + '"';
const checksum = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const write = (name, value) => writeFile(`${prefix}-${name}.json`, JSON.stringify(value, null, 2) + '\n');
const read = async name => JSON.parse(await readFile(`${prefix}-${name}.json`, 'utf8'));
const owner = (file, database = 'rockdb') => execFileSync(process.execPath, ['--import', 'tsx', join(repository, 'scripts', `${file}.ts`)], {
  cwd: repository, stdio: 'inherit', env: { ...process.env, ROCKDB_MIGRATOR_DATABASE_URL: databaseUrl(migratorUrl,database) },
});

async function sqlTest(name) {
  const source = await readFile(join(repository, 'db/tests', name), 'utf8');
  await admin.query(source.replace(/^\\set[^\n]*\n/gm, ''));
  console.log('owner SQL fixture passed:', name);
}

async function snapshot() {
  const result = { tables: {}, views: {}, sequences: {}, constraints: [], routines: [], digestFunctionProperties: [], versions: {} };
  const relations = (await admin.query(`SELECT n.nspname AS schema,c.relname AS name,c.relkind
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN ('rockdb','catalog','audit') AND c.relkind IN ('r','v','S') ORDER BY 1,2`)).rows;
  for (const row of relations) {
    const relation = `${quote(row.schema)}.${quote(row.name)}`;
    if (row.relkind === 'S') result.sequences[relation] = (await admin.query(`SELECT last_value::text,is_called FROM ${relation}`)).rows[0];
    else {
      const value = (await admin.query(`SELECT count(*)::int AS count,catalog.canonical_json_sha256(
        coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)) AS sha256 FROM ${relation} t`)).rows[0];
      result[row.relkind === 'v' ? 'views' : 'tables'][relation] = value;
    }
  }
  result.constraints = (await admin.query(`SELECT n.nspname,c.relname,k.conname,k.contype,k.condeferrable,k.condeferred,k.convalidated,pg_get_constraintdef(k.oid,true) AS definition
    FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN ('rockdb','catalog','audit') ORDER BY 1,2,3`)).rows;
  result.routines = (await admin.query(`SELECT n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) AS arguments,
    md5(pg_get_functiondef(p.oid)) AS definition_md5,p.prosecdef,p.proacl::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname IN ('rockdb','catalog','audit') ORDER BY 1,2,3`)).rows;
  result.digestFunctionProperties = (await admin.query(`SELECT p.proname,pg_get_userbyid(p.proowner) AS owner,l.lanname,p.procost,p.prorows,p.prokind,
    p.prosecdef,p.proleakproof,p.proisstrict,p.proretset,p.provolatile,p.proparallel,p.pronargs,p.pronargdefaults,p.prorettype::regtype::text,
    pg_get_function_identity_arguments(p.oid) AS arguments,p.proconfig,p.proacl::text
    FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid IN
    ('catalog.canonical_json_sha256(jsonb)'::regprocedure,'catalog.topo_line_evidence_sha256(uuid)'::regprocedure) ORDER BY 1`)).rows;
  result.versions = (await admin.query(`SELECT version() AS postgres,current_setting('server_version_num') AS postgresNumber,postgis_full_version() AS postgisFull,
    postgis_lib_version() AS postgis,postgis_scripts_installed() AS postgisScripts`)).rows[0];
  assert.equal(Math.floor(Number(result.versions.postgresnumber)/10000), 16);
  return result;
}

async function compareLegacy(before) {
  const after = await snapshot();
  for (const [name, expected] of Object.entries(before.tables)) {
    if (name === '"rockdb"."schema_migrations"') continue;
    assert.deepEqual(after.tables[name], expected, `existing table changed during additive migration: ${name}`);
  }
  for (const [name, expected] of Object.entries(before.sequences)) assert.deepEqual(after.sequences[name], expected, `existing sequence changed: ${name}`);
  assert.deepEqual(after.digestFunctionProperties,before.digestFunctionProperties,'digest signatures, ownership, attributes and privileges must remain unchanged');
  return after;
}

const seed = `
BEGIN;
INSERT INTO catalog.publication_proposals(id,source_system,source_record_id,source_version,idempotency_key,schema_version,submitted_by,submitted_authorization_decision_id,payload,payload_sha256)
SELECT '20000000-0000-4000-8000-000000000002',source_system,source_record_id,'v2','db-test-idempotency-v2',schema_version,submitted_by,submitted_authorization_decision_id,
  payload || '{"sourceVersion":"v2","idempotencyKey":"db-test-idempotency-v2"}',catalog.canonical_json_sha256(payload || '{"sourceVersion":"v2","idempotencyKey":"db-test-idempotency-v2"}')
FROM catalog.publication_proposals WHERE id='20000000-0000-4000-8000-000000000001';
INSERT INTO catalog.entities(id,kind,visibility,current_version) VALUES ('32000000-0000-4000-8000-000000000001','PROBLEM','MEMBERS',1);
INSERT INTO catalog.problems(entity_id,boulder_entity_id,canonical_name,grade_system,grade_value,description)
VALUES ('32000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000002','Problema histórico — Açores','hueco_boulder','V7','Original preserved source wording');
INSERT INTO catalog.entity_versions(entity_id,version,proposal_id,snapshot,snapshot_sha256,published_by)
VALUES ('32000000-0000-4000-8000-000000000001',1,'20000000-0000-4000-8000-000000000001','{"name":"Problema histórico — Açores","gradeSystem":"hueco_boulder","grade":"V7"}',
catalog.canonical_json_sha256('{"name":"Problema histórico — Açores","gradeSystem":"hueco_boulder","grade":"V7"}'),'10000000-0000-4000-8000-000000000002');
INSERT INTO catalog.source_references(entity_id,source_system,source_record_id,source_entity_ref,source_version,linked_by_proposal_id)
VALUES ('32000000-0000-4000-8000-000000000001','CLIMBING_INGEST','db-test-source','problem-original','v1','20000000-0000-4000-8000-000000000001');
INSERT INTO catalog.source_observations(entity_id,proposal_id,source_system,source_record_id,source_entity_ref,source_version,observed_by)
VALUES ('32000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','CLIMBING_INGEST','db-test-source','problem-original','v1','10000000-0000-4000-8000-000000000002');
COMMIT;
BEGIN;
INSERT INTO catalog.entity_versions(entity_id,version,proposal_id,snapshot,snapshot_sha256,published_by)
VALUES ('32000000-0000-4000-8000-000000000001',2,'20000000-0000-4000-8000-000000000002','{"name":"Problema histórico — Açores","gradeSystem":"hueco_boulder","grade":"V8"}',
catalog.canonical_json_sha256('{"name":"Problema histórico — Açores","gradeSystem":"hueco_boulder","grade":"V8"}'),'10000000-0000-4000-8000-000000000002');
UPDATE catalog.problems SET grade_value='V8' WHERE entity_id='32000000-0000-4000-8000-000000000001';
UPDATE catalog.entities SET current_version=2 WHERE id='32000000-0000-4000-8000-000000000001';
INSERT INTO catalog.source_observations(entity_id,proposal_id,source_system,source_record_id,source_entity_ref,source_version,observed_by)
VALUES ('32000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002','CLIMBING_INGEST','db-test-source','problem-original','v2','10000000-0000-4000-8000-000000000002');
INSERT INTO catalog.publication_receipts(proposal_id,request_sha256,result,result_sha256,published_by,authorization_decision_id)
VALUES ('20000000-0000-4000-8000-000000000002',repeat('b',64),'{"entities":[{"entityId":"32000000-0000-4000-8000-000000000001","version":2}]}',
catalog.canonical_json_sha256('{"entities":[{"entityId":"32000000-0000-4000-8000-000000000001","version":2}]}'),'10000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001');
UPDATE catalog.publication_proposals SET state='ACCEPTED' WHERE id='20000000-0000-4000-8000-000000000002';
INSERT INTO audit.events(actor_user_id,authorization_decision_id,action,target_type,target_id,detail)
VALUES ('10000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001','catalog.fixture.versioned','catalog.problem','32000000-0000-4000-8000-000000000001','{"retainedVersions":[1,2]}');
COMMIT;`;

await admin.connect(); await migrator.connect();
try {
  const phase = process.argv[2];
  if (phase === 'pre008') {
    await admin.query(`CREATE ROLE rockdb_development_read LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS IN ROLE rockdb_api_read;
      CREATE ROLE rockdb_development_write LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS IN ROLE rockdb_api_write;
      GRANT CONNECT ON DATABASE rockdb TO rockdb_development_read,rockdb_development_write;`);
    for (const migration of (await readMigrationFiles()).filter(item => Number(item.version.slice(0,3)) <= 7)) {
      await migrator.query('BEGIN');
      try {
        await migrator.query(sqlForRunnerTransaction(migration.version,migration.sql));
        await migrator.query('INSERT INTO rockdb.schema_migrations(version,sha256) VALUES($1,$2)',[migration.version,migration.sha256]);
        await migrator.query('COMMIT');
      } catch (error) { await migrator.query('ROLLBACK'); throw error; }
    }
    for (const name of ['001_domain_boundary.sql','002_immutability.sql','003_catalog_invariants.sql','004_role_boundaries.sql','005_runtime_extension_schema_usage.sql']) await sqlTest(name);
    await admin.query(seed);
    await write('pre008',await snapshot());
    console.log('Representative pre008 records and two-version problem history committed.');
  } else if (phase === 'upgrade') {
    owner('migrate'); owner('verify-migrations');
    const after = await compareLegacy(await read('pre008'));
    owner('migrate'); owner('verify-migrations');
    assert.deepEqual(await snapshot(),after,'migration replay must change no row, hash, sequence or schema');
    await write('after-upgrade',after);
    await sqlTest('006_restore_safe_digests.sql');
    await admin.query('CREATE DATABASE rockdb_empty OWNER rockdb_migrator');
    const empty = new pg.Client({connectionString:databaseUrl(adminUrl,'rockdb_empty')}); await empty.connect();
    try { await empty.query('CREATE EXTENSION postgis; CREATE EXTENSION pgcrypto; CREATE EXTENSION pg_trgm; CREATE EXTENSION unaccent'); }
    finally { await empty.end(); }
    owner('migrate','rockdb_empty'); owner('verify-migrations','rockdb_empty');
    await admin.query('DROP DATABASE rockdb_empty');
    console.log('Exact owner upgrade/replay and empty database migrations passed.');
  } else if (phase === 'before-backup') {
    const after = await snapshot();
    assert.equal(after.tables['"catalog"."source_topos"'].count,1);
    assert.equal(after.tables['"catalog"."access_maps"'].count,2);
    assert.equal(after.tables['"catalog"."access_features"'].count,2);
    assert.equal(after.tables['"catalog"."place_context"'].count,3);
    const history = (await admin.query(`SELECT version,snapshot_sha256 FROM catalog.entity_versions WHERE entity_id='32000000-0000-4000-8000-000000000001' ORDER BY version`)).rows;
    assert.deepEqual(history.map(item=>item.version),[1,2]);
    await write('before-backup',after);
    console.log('All four source families persisted; table/view/sequence/function/constraint fingerprints captured.');
  } else if (phase === 'after-restore') {
    owner('verify-migrations');
    const expected = await read('before-backup'), actual = await snapshot();
    assert.deepEqual(actual,expected,'real dump/restore changed retained rows, hashes, sequence counters, views or schema definitions');
    owner('migrate');
    assert.deepEqual(await snapshot(),actual,'owner migration replay changed restored state');
    await sqlTest('001_domain_boundary.sql'); await sqlTest('004_role_boundaries.sql'); await sqlTest('005_runtime_extension_schema_usage.sql'); await sqlTest('006_restore_safe_digests.sql');
    for (const [table,value,digest] of [
      ['publication_proposals','payload','payload_sha256'],['entity_versions','snapshot','snapshot_sha256'],['publication_receipts','result','result_sha256'],
      ['source_evidence_verifications',"evidence - 'evidenceSha256'",'evidence_sha256'],['source_media_checkpoints','copy_request','copy_request_sha256'],
      ['source_media_checkpoints',"copy_receipt - 'receiptSha256'",'copy_receipt_sha256'],['source_media_checkpoints',"checkpoint - 'checkpointSha256'",'checkpoint_sha256'],
    ]) assert.equal((await admin.query(`SELECT count(*)::int AS invalid FROM catalog.${quote(table)} WHERE ${quote(digest)} IS DISTINCT FROM catalog.canonical_json_sha256(${value})`)).rows[0].invalid,0,table+' digest verification');
    const negatives = [];
    for (const [sql,code] of [
      ['SET ROLE rockdb_api_read; UPDATE catalog.access_maps SET canonical_name=canonical_name','42501'],
      ["SET ROLE rockdb_api_write; UPDATE catalog.source_media_checkpoints SET copied_by_service='human'",'42501'],
      ["UPDATE catalog.entity_versions SET snapshot='{}'::jsonb",'23514'],
      ['DELETE FROM audit.events','23514'],
      ['DELETE FROM catalog.source_evidence_verifications','23514'],
      ['TRUNCATE catalog.source_presentation_references','23514'],
    ]) {
      await admin.query('BEGIN');
      try { await assert.rejects(admin.query(sql),error=>error.code===code); negatives.push({sql,expectedSqlState:code}); }
      finally { await admin.query('ROLLBACK'); }
    }
    await write('report',{baseSourceCommit:process.env.ROCKDB_RESTORE_TEST_SOURCE_COMMIT ?? null,image:process.env.ROCKDB_RESTORE_TEST_IMAGE ?? null,
      migrations:(await readMigrationFiles()).map(({version,sha256})=>({version,sha256})),
      syntheticEvidence:true,versions:actual.versions,pre008:await read('pre008'),restored:actual,restoredFingerprintSha256:checksum(actual),negativeChecks:negatives,
      checks:['pre008 fixtures and historical versions','exact empty migration','exact additive upgrade preserves existing records','digest signatures, attributes, ownership and grants unchanged','owner source-family transactional integration',
        'actual production pg_dump/pg_restore command path','all table and view row counts/hashes equal','sequence positions, constraints and function fingerprints equal','all retained payload and receipt hashes recomputed',
        'migration replay is unchanged','restored read/write/immutability SQL checks']});
    console.log('Restored database matches every retained table/view/hash/history/sequence and role boundary.');
  } else throw new Error('unknown qualification phase');
} finally { await migrator.end(); await admin.end(); }
