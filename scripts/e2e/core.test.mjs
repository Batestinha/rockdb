import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,mkdir,writeFile,chmod,symlink,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PROJECTS,selectProjects,accepted,finalizeRun,credential,totp,scrub,ISSUER,config,readOptionalJson} from './core.mjs';
test('matrix cannot pass with missing, failed or unclean projects',()=>{
  const reports=Object.fromEntries(PROJECTS.map(p=>[p.id,{passed:true,cleanup:{passed:true}}]));
  assert(accepted(reports,PROJECTS));delete reports[PROJECTS[0].id];assert(!accepted(reports,PROJECTS));
  reports[PROJECTS[0].id]={passed:false,cleanup:{passed:true}};assert(!accepted(reports,PROJECTS));
  reports[PROJECTS[0].id]={passed:true,cleanup:{passed:false}};assert(!accepted(reports,PROJECTS));
  assert.throws(()=>selectProjects('chromium-desktop,chromium-desktop'));assert.throws(()=>selectProjects('webkit'));
});
test('evidence and retirement failures cannot prevent remaining cleanup',async()=>{
  const calls=[];const result=await finalizeRun({devices:async()=>calls.push('devices'),retire:async()=>{calls.push('retire');throw Error('issuer unavailable');},remove:async()=>calls.push('remove'),record:async()=>{throw Error('disk full');}});
  assert.deepEqual(calls,['devices','retire','remove']);assert.equal(result.passed,false);
  assert.deepEqual(result.errors,['devices-evidence','retirement','retirement-evidence','transients-evidence']);
});
test('cleanup attempts retirement and resource removal even after device cleanup fails',async()=>{
  const calls=[];const result=await finalizeRun({devices:async()=>{calls.push('devices');throw Error('network');},retire:async()=>calls.push('retire'),remove:async()=>calls.push('remove'),record:async()=>{}});
  assert.deepEqual(calls,['devices','retire','remove']);assert.deepEqual(result,{passed:false,errors:['devices']});
});
test('RFC 6238 SHA1 vector and safe diagnostics',()=>{
  assert.equal(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',59000),'287082');
  assert(!scrub('https://example.test/?code=secret eyJabcdef.token rockdev-e2e-12345678-viewer').includes('secret'));
});
test('credentials reject public modes, aliases and symlinks',async()=>{
  const root=await mkdtemp(join(tmpdir(),'rockdb-e2e-credentials-'));
  try{await chmod(root,0o700);const file=join(root,'viewer.json');
    await writeFile(file,JSON.stringify({issuer:ISSUER,username:'rockdev-e2e-12345678-viewer',password:'x'.repeat(40),totpSeed:'A'.repeat(32)}),{mode:0o600});
    assert.equal((await credential(root,'viewer')).issuer,ISSUER);await chmod(file,0o644);await assert.rejects(credential(root,'viewer'));await chmod(file,0o600);
    await mkdir(join(root,'links'),{mode:0o700});await symlink(file,join(root,'links','viewer.json'));await assert.rejects(credential(join(root,'links'),'viewer'));
  }finally{await rm(root,{recursive:true,force:true});}
});
test('live configuration binds canonical host, immutable images and owned paths',()=>{
  const good={host:'strongsidecar',issuer:ISSUER,runnerImage:'registry/test@sha256:'+'a'.repeat(64),operatorImage:'registry/operator@sha256:'+'b'.repeat(64),runnerRoot:'/srv/topomare-reviewed/rockdb-e2e/'+'c'.repeat(40),outputRoot:'/srv/topomare-data/release-authority/rockdb-live-e2e-test',archiveInstallationId:'installation',archiveScopeId:'scope'};
  assert.equal(config(good),good);for(const patch of [{host:'other'},{runnerImage:'image:latest'},{outputRoot:'/etc'},{runnerRoot:'/tmp/unsafe'}])assert.throws(()=>config({...good,...patch}));
});

test('a damaged cleanup ledger never becomes an empty ledger',async()=>{
  const root=await mkdtemp(join(tmpdir(),'rockdb-e2e-ledger-'));
  try{const file=join(root,'devices.json');assert.deepEqual(await readOptionalJson(file,[]),[]);
    await writeFile(file,'[{"id":');await assert.rejects(readOptionalJson(file,[]),SyntaxError);
    await writeFile(file,JSON.stringify([{id:'recorded-device',revoked:false}]));assert.equal((await readOptionalJson(file,[]))[0].revoked,false);
  }finally{await rm(root,{recursive:true,force:true});}
});
