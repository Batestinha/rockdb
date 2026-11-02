import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';

// Chromium requires writable XDG state even with its profile in /tmp. Keep it
// private to this job; the non-root, read-only API has no writable home.
export async function openGuidebookBrowser(){
 const directory=await mkdtemp(join(tmpdir(),'rockdb-guidebook-'));
 try{
  const browser=await chromium.launch({executablePath:process.env.ROCKDB_GUIDEBOOK_CHROMIUM??'/usr/bin/chromium',headless:true,
   env:{PATH:process.env.PATH??'/usr/local/bin:/usr/bin:/bin',LANG:process.env.LANG??'C.UTF-8',XDG_CONFIG_HOME:join(directory,'config'),XDG_CACHE_HOME:join(directory,'cache')},
   args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-extensions','--js-flags=--max-old-space-size=384','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist']});
  return {browser,close:async()=>{try{await browser.close();}finally{await rm(directory,{recursive:true,force:true});}}};
 }catch(error){await rm(directory,{recursive:true,force:true});throw error;}
}
