// The 2.19.0 tarball predates RockExplorer 6ca0d28 and 2592e55.
// Backport only their SourceGradeReadingSchema enum. The JS output must
// match the owner module byte for byte. Remove at the next package pin.
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync, renameSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const base=fileURLToPath(new URL('../../node_modules/@topomare/rockexplorer/dist/climbing/record-information',import.meta.url));
const sha=text=>createHash('sha256').update(text).digest('hex');
const changes=[
  ['js','9fe57f74780c67458e2ee5316be7c0427789b9d88d6e198bdfd388a4d611f365',
    '4c67b88530423c0b875302e6470a703888ee59a9b753fde34adcfecd6d67d166',
    src=>src.replace("'TABLE', 'PHOTO_CAPTION'","'TABLE', 'PHOTO_CAPTION', 'SCHEMATIC', 'HIGHLIGHT'")],
  ['d.ts','1108e837e46659d28e74c13476f243ab8912fc080df310c77b18d896d6d6160e',
    '967990189c7f2bc2f3593a60dc027c32abf256e2aafe07688e441d3e0df5ee11',
    src=>src.replaceAll('"TABLE", "PHOTO_CAPTION"','"TABLE", "PHOTO_CAPTION", "SCHEMATIC", "HIGHLIGHT"')
      .replaceAll('"TABLE" | "PHOTO_CAPTION"','"TABLE" | "PHOTO_CAPTION" | "SCHEMATIC" | "HIGHLIGHT"')],
];
const pending=[];
for(const [extension,before,after,update] of changes){
  const file=base+'.'+extension;
  const src=readFileSync(file,'utf8');
  if(sha(src)===after)continue;
  assert.equal(sha(src),before,'Recheck RockExplorer source readings after dependency change: '+extension);
  const next=update(src);
  assert.equal(sha(next),after,'Unexpected RockExplorer grade contract: '+extension);
  pending.push({file,next});
}
for(const {file,next} of pending){
  const temp=file+'.'+process.pid;
  writeFileSync(temp,next,{flag:'wx'});
  renameSync(temp,file);
}
