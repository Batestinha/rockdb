import assert from 'node:assert/strict';
import {createHmac,createHash} from 'node:crypto';
import {lstat,readFile,writeFile,rename} from 'node:fs/promises';
import {join,resolve} from 'node:path';

export const ORIGIN='https://rockdb.topomare.de';
export const ISSUER='https://auth.topomare.de/realms/topomare';
export const BASELINE='rockdev:4eb9a5da-7169-4b06-ae62-5e7d89dfc327:17d54dbb-0e68-45f3-9cd6-43ea82022c8b';
export const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
export const DIGEST=/^[a-z0-9.:/_-]+@sha256:[a-f0-9]{64}$/u;
export const PROJECTS=[
  ...['chromium','firefox'].flatMap(browser=>[false,true].map(mobile=>({id:browser+'-'+(mobile?'mobile':'desktop'),browser,mobile,role:'viewer',full:true}))),
  ...['contributor_a','contributor_b','admin'].map(role=>({id:'chromium-'+role,browser:'chromium',mobile:false,role,full:false})),
];
export function selectProjects(value){
  const ids=value?value.split(','):PROJECTS.map(p=>p.id);
  assert(ids.length&&new Set(ids).size===ids.length,'Invalid project selection');
  return ids.map(id=>{const p=PROJECTS.find(p=>p.id===id);assert(p,'Unknown project');return p;});
}
export function options(argv,allowed){
  assert(argv.length%2===0,'Expected option/value pairs');const result={};
  for(let i=0;i<argv.length;i+=2){const key=argv[i].replace(/^--/u,'');assert(argv[i].startsWith('--')&&allowed.includes(key)&&!Object.hasOwn(result,key),'Unknown or duplicate option');result[key]=argv[i+1];}
  return result;
}
export function config(value){
  assert(value&&typeof value==='object');
  for(const key of ['runnerImage','operatorImage'])assert(DIGEST.test(value[key]??''),'Expected immutable '+key);
  assert(value.host==='strongsidecar'&&value.issuer===ISSUER,'Unexpected live authority');
  assert(value.execution===undefined||['server','local'].includes(value.execution));
  assert(value.rendering===undefined||['software','hardware'].includes(value.rendering));
  if(value.rendering==='hardware')assert(value.execution==='local','Hardware measurements run off-host');
  if(value.execution==='local')assert(/^\/home\/sidecar\/[a-z0-9-]+\/\.cache\/podman$/u.test(value.localContainerRoot??''),'Expected task-owned local container storage');
  assert(/^\/srv\/topomare-reviewed\/rockdb-e2e\/[a-f0-9]{40}$/u.test(value.runnerRoot??''),'Expected reviewed runner');
  assert(/^\/srv\/topomare-data\/release-authority\/[a-z0-9-]+$/u.test(value.outputRoot??''),'Expected owned evidence root');
  for(const key of ['archiveInstallationId','archiveScopeId'])assert(/^[A-Za-z0-9._:-]{1,200}$/u.test(value[key]??''));
  return value;
}
export function scrub(message){return String(message).replace(/https?:\/\/[^\s)"']+/gu,'[URL]').replace(/\beyJ[A-Za-z0-9_.-]+/gu,'[token]').replace(/rockdev-e2e-[a-z0-9-]+/gu,'[machine user]').slice(0,1200);}
export const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
export async function readOptionalJson(path,fallback){
  try{return JSON.parse(await readFile(path,'utf8'));}catch(error){if(error.code==='ENOENT')return fallback;throw error;}
}
export async function save(path,value){const temporary=path+'.next';await writeFile(temporary,JSON.stringify(value,null,2)+'\n',{mode:0o600});await rename(temporary,path);}
export async function credential(directory,role){
  assert(resolve(directory)===directory&&PROJECTS.some(p=>p.role===role));
  const folder=await lstat(directory);assert(folder.isDirectory()&&!folder.isSymbolicLink()&&folder.uid===process.getuid()&&(folder.mode&0o077)===0);
  const path=join(directory,role+'.json'),s=await lstat(path);
  assert(s.isFile()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&s.nlink===1&&(s.mode&0o077)===0&&s.size<4096,'Unsafe machine credential file');
  const c=JSON.parse(await readFile(path,'utf8'));
  assert(c.issuer===ISSUER&&new RegExp('^rockdev-e2e-[a-f0-9]{8}-'+role.replace('_','-')+'$','u').test(c.username));
  assert(typeof c.password==='string'&&c.password.length>=32&&/^[A-Z2-7]{32}$/u.test(c.totpSeed));return c;
}
export function totp(seed,now=Date.now()){
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',bytes=[];let bits=0,acc=0;
  for(const c of seed.replace(/=+$/u,'').toUpperCase()){const n=alphabet.indexOf(c);assert(n>=0);acc=(acc<<5)|n;bits+=5;if(bits>=8){bits-=8;bytes.push((acc>>>bits)&255);acc&=(1<<bits)-1;}}
  const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(now/30000)));
  const d=createHmac('sha1',Buffer.from(bytes)).update(counter).digest(),offset=d.at(-1)&15;
  return String((d.readUInt32BE(offset)&0x7fffffff)%1e6).padStart(6,'0');
}
export function accepted(reports,projects){return projects.every(p=>reports[p.id]?.passed===true&&reports[p.id]?.cleanup?.passed===true);}
export async function finalizeRun({devices,retire,remove,record}){
  const errors=[];
  for(const [name,action] of [['devices',devices],['retirement',retire],['transients',remove]]){
    let failure;try{await action();}catch(error){errors.push(name);failure=scrub(error.message);}
    try{await record(name,!failure,failure);}catch{errors.push(name+'-evidence');}
  }
  return {passed:errors.length===0,errors};
}
