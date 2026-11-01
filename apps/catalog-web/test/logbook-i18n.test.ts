import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import portuguese from '../src/pt-PT.json' with {type:'json'};
const files=['ClimbCommunity.tsx','Curation.tsx','EntryVideos.tsx','Logbook.tsx','LogbookCommon.tsx','LogbookEntryForm.tsx','logbook-api.ts','video-upload.ts'];
it('translates every logbook, video and community string into Portuguese',()=>{
  const missing:string[]=[];
  for(const file of files){
    const source=readFileSync(new URL('../src/'+file,import.meta.url),'utf8'),keys=new Set<string>();
    for(const m of source.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/gu))keys.add(m[1]!);
    for(const block of source.matchAll(/(?:LABELS=\{|known:Record<string,string>=\{)([\s\S]*?)\}/gu))for(const m of block[1]!.matchAll(/:'((?:[^'\\]|\\.)*)'/gu))keys.add(m[1]!);
    for(const m of source.matchAll(/return '([A-Z][^']*\.)'/gu))keys.add(m[1]!);
    for(const key of keys)if(!Object.hasOwn(portuguese,key))missing.push(`${file}: ${key}`);
  }
  expect(missing).toEqual([]);
});
