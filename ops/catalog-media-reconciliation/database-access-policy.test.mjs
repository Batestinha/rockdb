import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const directory = new URL('./', import.meta.url);
const [provision, retire] = await Promise.all([
  readFile(new URL('provision-database-access.sql', directory), 'utf8'),
  readFile(new URL('retire-database-access.sql', directory), 'utf8'),
]);

test('one-shot role provisioning does not rewrite shared PUBLIC/default ACLs', () => {
  assert.doesNotMatch(provision, /\b(?:FROM|TO)\s+PUBLIC\b/iu);
  assert.doesNotMatch(retire, /\b(?:FROM|TO)\s+PUBLIC\b/iu);
  assert.doesNotMatch(provision, /ALTER\s+DEFAULT\s+PRIVILEGES/iu);
  assert.doesNotMatch(retire, /ALTER\s+DEFAULT\s+PRIVILEGES/iu);
  assert.match(provision, /VALID UNTIL %L PASSWORD %L/iu);
  assert.match(provision, /interval '15 minutes'/u);
  assert.match(provision, /interval '8 hours'/u);
  assert.match(retire, /NOLOGIN PASSWORD NULL VALID UNTIL '1970-01-01 00:00:00\+00'/u);
});

test('effective mutation checks include columns and planner-safe sequence guards', () => {
  for (const sql of [provision, retire]) {
    assert.match(sql, /has_column_privilege/iu);
    assert.match(sql, /CASE WHEN sequence\.relkind = 'S' THEN/iu);
    assert.doesNotMatch(sql, /\bAND\s+sequence\.relkind\s*=\s*'S'/iu);
    assert.match(sql, /has_schema_privilege\([^)]*'CREATE'/iu);
    assert.match(sql, /has_database_privilege\([^)]*'TEMPORARY'/iu);
  }
});

test('application routines are exact OIDs while inherited extension EXECUTE is audited', () => {
  assert.match(provision, /to_regprocedure\('catalog\.record_media_reconciliation_plan\(jsonb\)'\)/u);
  assert.match(provision, /to_regprocedure\('catalog\.record_media_quarantine_event\(uuid,text,catalog\.media_quarantine_event_kind,jsonb\)'\)/u);
  assert.match(provision, /to_regprocedure\('catalog\.assert_media_quarantine_move_allowed\(uuid,text\)'\)/u);
  assert.match(provision, /to_regprocedure\('public\.digest\(bytea,text\)'\)/u);
  for (const sql of [provision, retire]) {
    assert.match(sql, /dependency\.classid = 'pg_catalog\.pg_proc'::regclass/u);
    assert.match(sql, /dependency\.deptype = 'e'/u);
    assert.match(sql, /privilege\.grantee = 0 AND privilege\.privilege_type = 'EXECUTE'/u);
    assert.match(sql, /dependency\.classid = 'pg_catalog\.pg_class'::regclass/u);
    assert.match(sql, /relation\.relkind IN \('r','p','v','m','f','S'\)/u);
  }
});
