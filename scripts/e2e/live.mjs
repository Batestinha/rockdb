import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {config,options,selectProjects,UUID} from './core.mjs';
const args=options(process.argv.slice(2),['config','run-id','project','case','action']);
assert(args.config,'Supply --config with the private deployment configuration path');
const input={...config(JSON.parse(await readFile(args.config,'utf8'))),runId:args['run-id']??randomUUID(),action:args.action??'run',project:args.project,case:args.case};
assert(UUID.test(input.runId)&&['run','cleanup'].includes(input.action));selectProjects(input.project);
if(input.case)assert(/^[a-z][a-z0-9-]+$/u.test(input.case));
if(input.execution==='local'){
  const {localRun}=await import('./local.mjs');await localRun(input);
}else{
  const child=spawn('ssh',['-o','BatchMode=yes',input.host,'sudo','-n','node',input.runnerRoot+'/host.mjs'],{stdio:['pipe','inherit','inherit']});
  child.stdin.end(JSON.stringify(input));
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>child.kill(signal));
  child.once('error',()=>{process.exitCode=1;});child.once('close',code=>{process.exitCode=code??1;});
}
