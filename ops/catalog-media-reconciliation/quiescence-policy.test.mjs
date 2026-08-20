import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const capture = await readFile(new URL('./capture-quiescence.mjs', import.meta.url), 'utf8');
const launcher = await readFile(new URL('./attest-and-run.mjs', import.meta.url), 'utf8');
const reconciler = await readFile(
  new URL('../../scripts/lib/catalog-media-reconciliation.ts', import.meta.url),
  'utf8',
);

test('quiescence inspection uses canonical full IDs and restart-sensitive runtime identity', () => {
  for (const source of [capture, launcher]) {
    assert.match(
      source,
      /['"]container['"],\s*['"]ls['"],\s*['"]--all['"],\s*['"]--quiet['"],\s*['"]--no-trunc['"]/u,
    );
    assert.match(source, /\^\[a-f0-9\]\{64\}\$/u);
    for (const field of [
      'Image', 'RestartCount', 'StartedAt', 'FinishedAt', 'ExitCode', 'OOMKilled', 'Dead',
    ]) assert.match(source, new RegExp(`\\b${field}\\b`, 'u'));
  }
});

test('capture and pre-start boundaries inspect writers and engine closure twice', () => {
  assert.match(capture, /const runtime = inspectWriterRuntimes/u);
  assert.match(capture, /const repeatedRuntime = inspectWriterRuntimes/u);
  assert.match(capture, /const engineClosure = inspectEngineClosure/u);
  assert.match(capture, /const repeatedEngineClosure = inspectEngineClosure/u);
  assert.match(capture, /canonical\(runtime\) !== canonical\(repeatedRuntime\)/u);
  assert.match(launcher, /const liveWriters = inspectWriterRuntimes/u);
  assert.match(launcher, /const repeatedWriters = inspectWriterRuntimes/u);
  assert.match(launcher, /canonical\(liveWriters\) !== canonical\(repeatedWriters\)/u);
  assert.match(launcher, /canonical\(preStartEngineClosure\) !== canonical\(inspectEngineClosure/u);
});

test('the closed writer schema names all seven mutation authorities', () => {
  for (const service of [
    'CENTRAL_API', 'MEDIA_GATEWAY', 'MERGIN_INTAKE_WORKER', 'MERGIN_ATTACHMENT_WORKER',
    'DRAWPILE_COMMAND_AGENT', 'DRAWPILE_EXPORT_WRITER', 'MEDIA_RETENTION_WORKER',
  ]) assert.match(reconciler, new RegExp(service, 'u'));
  assert.match(capture, /expectations\.length !== 7/u);
});
