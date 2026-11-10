import {describe,expect,it} from 'vitest';
import {sourceMapUrl} from '../src/source-map-url.js';

const sha='a'.repeat(64);
describe('guide map bytes on the Overview',()=>{
  it('reads RockDB online, the download offline, and nothing before the map is ready or when it was left out',()=>{
    expect(sourceMapUrl({status:'READY',sha256:sha})).toBe(`/api/v1/explorer/media/${sha}`);
    expect(sourceMapUrl({status:'READY',sha256:sha},{savedMediaSha256:[sha],mediaUrls:{[sha]:'blob:saved'}})).toBe('blob:saved');
    expect(sourceMapUrl({status:'READY',sha256:sha},{savedMediaSha256:['b'.repeat(64)],mediaUrls:{}})).toBeUndefined();
    expect(sourceMapUrl({status:'PENDING',sha256:sha})).toBeUndefined();
    expect(sourceMapUrl({status:'READY',sha256:null})).toBeUndefined();
  });
});
