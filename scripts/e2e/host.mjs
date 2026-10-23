// Reviewed host orchestration only. Application and browser execution is image-only.
import assert from 'node:assert/strict';
import {readFile,mkdir,realpath,stat} from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import {spawn,execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {config,UUID,ORIGIN,selectProjects,sha256,save,scrub,finalizeRun,readOptionalJson} from './core.mjs';
const machine='/srv/topomare-private/rockdev-machine-e2e/runner.mjs';
const machineRoot='/srv/topomare-private/rockdev-machine-e2e';
const read=async path=>JSON.parse(await readFile(path,'utf8'));
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',maxBuffer:1024*1024});
async function proof(){
  const enabled=await read('/etc/topomare/enabled-release-set.json');
  const services=enabled.services.filter(s=>['rockdb','rockdev','platform'].includes(s.name)).map(s=>({name:s.name,source:s.source,images:s.images}));
  const release=await realpath('/opt/topomare/rockdb/current');
  assert.equal(release.split('/').at(-1),services.find(s=>s.name==='rockdb').source.commit);
  const html=await fetch(ORIGIN,{signal:AbortSignal.timeout(15000)});assert.equal(html.status,200);
  const body=await html.text(),entry=body.match(/<script[^>]*\bsrc="([^"]+\.js)"/u)?.[1];
  assert(/^\/assets\/[A-Za-z0-9_-]+\.js$/u.test(entry??''));
  const js=await fetch(ORIGIN+entry,{signal:AbortSignal.timeout(15000)});assert.equal(js.status,200);
  const entrySha256=sha256(Buffer.from(await js.arrayBuffer()));
  const disk=docker('exec','rockdb-web-1','sha256sum','/usr/share/nginx/html'+entry).split(/\s/u)[0];
  assert.equal(entrySha256,disk,'Public bundle differs from running immutable web image');
  const rockdevOrigin='https://rockdev.topomare.de',rdHtml=await fetch(rockdevOrigin,{signal:AbortSignal.timeout(15000)});assert.equal(rdHtml.status,200);
  const rdEntry=(await rdHtml.text()).match(/<script[^>]*\bsrc="([^"]+\.js)"/u)?.[1];assert(/^\/assets\/[A-Za-z0-9_-]+\.js$/u.test(rdEntry??''));
  const rdJs=await fetch(rockdevOrigin+rdEntry,{signal:AbortSignal.timeout(15000)});assert.equal(rdJs.status,200);
  const rdHash=sha256(Buffer.from(await rdJs.arrayBuffer()));assert.equal(rdHash,docker('exec','rockdev-web-1','sha256sum','/usr/share/nginx/html'+rdEntry).split(/\s/u)[0]);
  return {services,entry,entrySha256,rockdev:{entry:rdEntry,entrySha256:rdHash}};
}
async function command(bin,args,log,timeout=1200000){
  const stream=createWriteStream(log,{flags:'a',mode:0o600});
  const child=spawn(bin,args,{stdio:['ignore','pipe','pipe']});child.stdout.pipe(stream,{end:false});child.stderr.pipe(stream,{end:false});
  const stop=()=>child.kill('SIGTERM');process.once('SIGINT',stop);process.once('SIGTERM',stop);
  let killTimer;const timer=setTimeout(()=>{stop();killTimer=setTimeout(()=>child.kill('SIGKILL'),30000);},timeout);
  try{const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});assert.equal(code,0,'Command failed; private log: '+log);}
  finally{clearTimeout(timer);clearTimeout(killTimer);process.off('SIGINT',stop);process.off('SIGTERM',stop);await new Promise(resolve=>stream.end(resolve));}
}
export async function main(input){
  process.umask(0o077);assert.equal(process.getuid(),0);config(input);assert(UUID.test(input.runId));
  assert(['run','cleanup','prepare','lease'].includes(input.action));selectProjects(input.project);
  const platform=await realpath('/opt/topomare/platform/current');
  for(const [installed,source] of [[machine,'rockdev-machine-e2e-host.mjs'],[machineRoot+'/rockdev-machine-e2e-lease.mjs','rockdev-machine-e2e-lease.mjs']]){
    const info=await stat(installed);assert.equal(info.uid,0);assert.equal(info.mode&0o777,0o500);
    assert.equal(sha256(await readFile(installed)),sha256(await readFile(platform+'/ops/platform-runtime/scripts/'+source)),'Machine launcher source mismatch');
  }
  if(input.execution!=='local'){const image=JSON.parse(docker('image','inspect',input.runnerImage))[0];assert.equal(image.Config.Labels['org.opencontainers.image.revision'],input.runnerRoot.split('/').at(-1));}
  const folder=join(input.outputRoot,input.runId),out=join(folder,'browser');
  if(['run','prepare'].includes(input.action)){
    await mkdir(folder,{mode:0o700});await mkdir(out,{mode:0o700});await save(join(folder,'input.json'),input);
    await save(join(folder,'release.json'),await proof());
    // Only release metadata, readable to the unprivileged browser in its mount.
    const {chmod}=await import('node:fs/promises');await chmod(join(folder,'release.json'),0o644);
  }else{
    const existing=await read(join(folder,'input.json'));
    for(const key of ['runId','runnerImage','operatorImage','issuer','archiveInstallationId','archiveScopeId'])assert.equal(input[key],existing[key]);
  }
  const names=['rockdb-e2e-'+input.runId,'rockdb-e2e-'+input.runId+'-cleanup'];
  const leaseArgs=['--operator-image',input.operatorImage,'--issuer',input.issuer,'--run-id',input.runId,'--archive-installation-id',input.archiveInstallationId,'--archive-scope-id',input.archiveScopeId];
  if(input.action==='lease'){
    assert.equal(input.execution,'local');
    const state=await read(machineRoot+'/runs/'+input.runId+'.json'),lease=state.generations.at(-1);
    assert(!state.releasedAt&&lease&&!lease.retiredAt&&Date.parse(lease.leaseUntil)>Date.now()+15*60*1000,'Existing cleanup authority has expired or been retired');
    assert(UUID.test(lease.cohort)&&lease.credentialDirectory===machineRoot+'/credentials/'+lease.cohort);
    console.log(JSON.stringify({runId:input.runId,credentialDirectory:lease.credentialDirectory,leaseUntil:lease.leaseUntil}));return;
  }
  if(input.action==='prepare'){
    assert.equal(input.execution,'local');
    await command('node',[machine,'ensure',...leaseArgs,'--duration-seconds','7200'],join(folder,'ensure.log'));
    const state=await read(machineRoot+'/runs/'+input.runId+'.json'),lease=state.generations.at(-1);
    assert(lease&&UUID.test(lease.cohort)&&lease.credentialDirectory===machineRoot+'/credentials/'+lease.cohort);
    console.log(JSON.stringify({prepared:true,runId:input.runId,credentialDirectory:lease.credentialDirectory,leaseUntil:lease.leaseUntil,proof:await read(join(folder,'release.json'))}));return;
  }
  const receipt={runId:input.runId,owner:'rockdb-live-e2e',startedAt:new Date().toISOString(),containers:names,runnerImage:input.runnerImage,phases:[],passed:false};
  const record=async(name,passed,error)=>{receipt.phases.push({name,passed,...(error?{error}:{}),at:new Date().toISOString()});await save(join(folder,'host-result.json'),receipt);console.log(JSON.stringify({runId:input.runId,name,passed}));};
  const launch=async(mode)=>{
    const args=['run','--rm','--init','--name',names[mode==='cleanup'?1:0],'--label','de.topomare.e2e.run='+input.runId,'--memory','4g','--memory-swap','4g','--cpus','2','--pids-limit','512','--shm-size','512m','--read-only',
      '--tmpfs','/tmp:rw,nosuid,nodev,size=4g','--tmpfs','/run/private:rw,nosuid,nodev,size=768m',
      '--mount','type=bind,source={machine-credentials},target=/run/machine-credentials,readonly',
      '--mount','type=bind,source='+out+',target=/out',
      '--mount','type=bind,source='+join(folder,'release.json')+',target=/run/release.json,readonly',input.runnerImage,
      '--proof','/run/release.json','--mode',mode];
    if(input.project)args.push('--project',input.project);if(input.case)args.push('--case',input.case);
    await command('node',[machine,'run',...leaseArgs,'--duration-seconds',mode==='cleanup'?'900':'7200','--','/usr/bin/docker',...args],join(folder,mode+'.log'),mode==='cleanup'?950000:5500000);
  };
  let execution=false;
  try{
    if(input.action==='run'){await launch('run');execution=true;await record('browser-matrix',true);}
  }catch(error){await record('browser-matrix',false,scrub(error.message));}
  finally{
    const cleanup=await finalizeRun({
      devices:async()=>{
        const ledger=await readOptionalJson(join(out,'devices.json'),[]);
        if(ledger.some(d=>!d.revoked)){assert.notEqual(input.execution,'local','Pending devices require the off-host cleanup command before retirement');await launch('cleanup');}
        const final=await readOptionalJson(join(out,'devices.json'),[]);assert(final.every(d=>d.revoked),'Unrevoked test device remains');
      },
      retire:async()=>{
        await command('node',[machine,'release',...leaseArgs],join(folder,'release.log'));
        const state=await readOptionalJson(machineRoot+'/runs/'+input.runId+'.json',null);
        if(state){assert(state.releasedAt&&state.generations.every(g=>g.retiredAt));for(const g of state.generations){for(const path of [g.credentialDirectory,machineRoot+'/leases/'+g.cohort+'.json'])assert(!(await stat(path).catch(()=>null)),'Machine credentials or lease remain');}}
      },
      remove:async()=>{
        for(const name of names){let container;try{container=JSON.parse(execFileSync('docker',['inspect',name],{encoding:'utf8',stdio:['ignore','pipe','ignore']}))[0];}catch{continue;}
          assert.equal(container.Config.Labels['de.topomare.e2e.run'],input.runId);docker('rm','-f',container.Id);
        }
      },record,
    });
    let unchanged=false;try{assert.deepEqual(await proof(),await read(join(folder,'release.json')));unchanged=true;await record('release-unchanged',true);}catch(error){await record('release-unchanged',false,scrub(error.message));}
    receipt.passed=(input.action==='cleanup'||execution)&&cleanup.passed&&unchanged;receipt.cleanup=cleanup;receipt.finishedAt=new Date().toISOString();
    receipt.retention={owner:'rockdb-live-e2e',path:folder,reason:'Live browser release evidence and cleanup ledger',removeWhen:'Associated release and recovery references retired'};
    await save(join(folder,'host-result.json'),receipt);if(!receipt.passed)process.exitCode=1;
  }
}
if(process.argv[1]?.endsWith('/host.mjs')){
  let text='';for await(const chunk of process.stdin){text+=chunk;if(text.length>16384)throw Error('Bounded input exceeded');}
  await main(JSON.parse(text)).catch(error=>{console.error(scrub(error.message));process.exitCode=1;});
}
