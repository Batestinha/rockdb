import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
for(const name of await readdir(new URL('./',import.meta.url))){if(name.endsWith('.mjs'))execFileSync(process.execPath,['--check',new URL(name,import.meta.url).pathname],{stdio:'inherit'});}
execFileSync(process.execPath,['--test',new URL('core.test.mjs',import.meta.url).pathname],{stdio:'inherit'});
