// Off-host browser execution for hosts without admitted build/runtime headroom.
import assert from 'node:assert/strict';
import {mkdir,readFile,rm,writeFile,chmod} from 'node:fs/promises';
import {spawn,execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {save,scrub,UUID} from './core.mjs';
const execute=(bin,args,options={})=>execFileSync(bin,args,{maxBuffer:32*1024*1024,...options});
const remote=(input,action)=>execute('ssh',['-o','BatchMode=yes',input.host,'sudo','-n','node',input.runnerRoot+'/host.mjs'],{input:JSON.stringify({...input,action}),encoding:'utf8',timeout:1200000});
async function uploadEvidence(input,out){
  const pack=spawn('tar',['-C',out,'-cf','-','.'],{stdio:['ignore','pipe','ignore']});
  const upload=spawn('ssh',['-o','BatchMode=yes',input.host,'sudo','-n','tar','-C',input.outputRoot+'/'+input.runId+'/browser','-xf','-'],{stdio:['pipe','ignore','ignore']});
  const stop=()=>{pack.kill('SIGTERM');upload.kill('SIGTERM');};
  const timer=setTimeout(stop,180000);upload.stdin.on('error',stop);pack.stdout.pipe(upload.stdin);
  try{const codes=await Promise.all([pack,upload].map(child=>new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);})));assert(codes.every(c=>c===0),'Evidence streaming failed');}
  finally{clearTimeout(timer);stop();}
}
export async function localRun(input){
  process.umask(0o077);
  const root=join(input.localContainerRoot,'..','live',input.runId),credentials=join(root,'credentials'),out=join(root,'browser');
  const engine=['-n','podman','--root',input.localContainerRoot+'/root','--runroot',input.localContainerRoot+'/run'];
  const image=JSON.parse(execute('sudo',[...engine,'image','inspect',input.runnerImage],{encoding:'utf8'}))[0];
  assert.equal(image.Labels['org.opencontainers.image.revision'],input.runnerRoot.split('/').at(-1));
  const name='rockdb-e2e-'+input.runId;let prepared=false,finished=false,browserPassed=false,cleanupPassed=false;
  const hardware=input.rendering==='hardware',xauthority=join(root,'xauthority');
  const normalizeOutput=()=>execute('sudo',['-n','chown','-hR',process.getuid()+':'+process.getgid(),out]);
  if(input.action==='run'){await mkdir(root,{recursive:true,mode:0o700});await mkdir(out,{mode:0o700});await save(join(root,'input.json'),input);}
  else{const old=JSON.parse(await readFile(join(root,'input.json'),'utf8'));assert.equal(old.runId,input.runId);assert.equal(old.runnerImage,input.runnerImage);}
  const launch=mode=>new Promise((resolve,reject)=>{
    const args=[...engine,'run','--rm','--init','--name',name+(mode==='cleanup'?'-cleanup':''),'--label','de.topomare.e2e.run='+input.runId,'--network','host','--memory','4g','--memory-swap','4g','--cpus','2','--pids-limit','512','--shm-size','512m','--read-only',
      ...(hardware?['--device','/dev/dri/renderD128','--security-opt','label=disable','--env','ROCKDB_E2E_HARDWARE=1','--env','LIBGL_ALWAYS_SOFTWARE=0','--env','DISPLAY=:0','--env','XAUTHORITY=/run/xauthority','--volume','/tmp/.X11-unix:/tmp/.X11-unix:ro','--volume',xauthority+':/run/xauthority:ro']:[]),
      '--tmpfs','/tmp:rw,nosuid,nodev,size=4g','--tmpfs','/run/private:rw,nosuid,nodev,size=768m',
      '--volume',credentials+':/run/machine-credentials:ro,Z','--volume',out+':/out:Z',
      '--volume',join(root,'release.json')+':/run/release.json:ro,Z',input.runnerImage,'--proof','/run/release.json','--mode',mode];
    if(input.project)args.push('--project',input.project);if(input.case)args.push('--case',input.case);
    const child=spawn('sudo',args,{stdio:'inherit'});const stop=()=>child.kill('SIGTERM');
    process.once('SIGINT',stop);process.once('SIGTERM',stop);const timer=setTimeout(stop,mode==='run'?90*60*1000:15*60*1000);
    child.once('error',reject);child.once('close',code=>{clearTimeout(timer);process.off('SIGINT',stop);process.off('SIGTERM',stop);resolve(code);});
  });
  try{
    if(hardware){assert(process.env.DISPLAY===':0'&&process.env.XAUTHORITY?.startsWith('/run/user/'+process.getuid()+'/'));await writeFile(xauthority,await readFile(process.env.XAUTHORITY),{mode:0o600});}
    console.log(JSON.stringify({runId:input.runId,action:input.action,evidence:input.outputRoot+'/'+input.runId}));
    if(input.action==='run'){
      const response=remote(input,'prepare'),lease=JSON.parse(response.trim().split('\n').at(-1));
      assert(lease.prepared&&lease.runId===input.runId&&/^\/srv\/topomare-private\/rockdev-machine-e2e\/credentials\/[a-f0-9-]{36}$/u.test(lease.credentialDirectory));prepared=true;
      assert(Date.parse(lease.leaseUntil)>Date.now()+90*60*1000,'Lease does not cover the whole suite');
      await save(join(root,'release.json'),lease.proof);await chmod(join(root,'release.json'),0o644);await mkdir(credentials,{mode:0o700});
      // Credential bytes travel only through private process pipes and files.
      const archive=execute('ssh',['-o','BatchMode=yes',input.host,'sudo','-n','tar','-C',lease.credentialDirectory,'-cf','-','viewer.json','contributor_a.json','contributor_b.json','admin.json']);
      try{execute('tar',['--no-same-owner','-xf','-','-C',credentials],{input:archive});}finally{archive.fill(0);}
      browserPassed=await launch('run')===0;
    }else{
      prepared=true;
      normalizeOutput();
      const ledger=JSON.parse(await readFile(join(out,'devices.json'),'utf8').catch(error=>{if(error.code==='ENOENT')return '[]';throw error;}));
      if(ledger.some(d=>!d.revoked)){
        const lease=JSON.parse(remote(input,'lease').trim().split('\n').at(-1));
        assert(lease.runId===input.runId&&/^\/srv\/topomare-private\/rockdev-machine-e2e\/credentials\/[a-f0-9-]{36}$/u.test(lease.credentialDirectory));
        assert(Date.parse(lease.leaseUntil)>Date.now()+15*60*1000,'Cleanup lease authority has expired or is too short');
        await mkdir(credentials,{recursive:true,mode:0o700});
        const archive=execute('ssh',['-o','BatchMode=yes',input.host,'sudo','-n','tar','-C',lease.credentialDirectory,'-cf','-','viewer.json','contributor_a.json','contributor_b.json','admin.json']);
        try{execute('tar',['--no-same-owner','-xf','-','-C',credentials],{input:archive});}finally{archive.fill(0);}
      }
    }
  }catch(error){console.error(JSON.stringify({runId:input.runId,error:scrub(error.message)}));}
  finally{
    try{
      normalizeOutput();
      const ledger=JSON.parse(await readFile(join(out,'devices.json'),'utf8').catch(error=>{if(error.code==='ENOENT')return '[]';throw error;}));
      cleanupPassed=!ledger.some(d=>!d.revoked)||await launch('cleanup')===0;
    }catch{cleanupPassed=false;}
    try{for(const candidate of [name,name+'-cleanup']){let container;try{container=JSON.parse(execute('sudo',[...engine,'inspect',candidate],{encoding:'utf8',stdio:['ignore','pipe','ignore']}))[0];}catch{}
      if(container){assert.equal(container.Config.Labels['de.topomare.e2e.run'],input.runId);execute('sudo',[...engine,'rm','-f',container.Id]);}}
    }catch{cleanupPassed=false;}
    // Upload only the artifact directory, never credentials or browser profiles.
    let evidenceUploaded=false;
    try{
      normalizeOutput();
      await uploadEvidence(input,out);
      evidenceUploaded=true;
    }catch{console.error(JSON.stringify({runId:input.runId,cleanup:'Evidence transfer failed'}));}
    try{const result=remote(input,'cleanup');console.log(result.trim());finished=evidenceUploaded;}
    catch(error){console.error(JSON.stringify({runId:input.runId,cleanup:'Host finalization failed',message:scrub(error.message)}));}
    await rm(credentials,{recursive:true,force:true});
    await rm(xauthority,{force:true});
    await save(join(root,'local-result.json'),{runId:input.runId,prepared,browserPassed,cleanupPassed,hostFinished:finished,passed:(input.action==='cleanup'||browserPassed)&&cleanupPassed&&finished});
    if(!(input.action==='cleanup'||browserPassed)||!cleanupPassed||!finished)process.exitCode=1;
    console.log(JSON.stringify({runId:input.runId,browserPassed,cleanupPassed,hostFinished:finished,evidence:input.outputRoot+'/'+input.runId}));
  }
}
