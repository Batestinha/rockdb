import {createHash} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import {SourceTopoService} from '../src/source-topos.js';

const image=Buffer.from('jpeg'),sha=createHash('sha256').update(image).digest('hex');
const topo={schemaVersion:1,contract:'rockingest.source-topo.v1',sourceId:'11111111-1111-4111-8111-111111111111',
  sourceDocumentId:'22222222-2222-4222-8222-222222222222',imageSha256:sha,mimeType:'image/jpeg',width:10,height:10,page:20,citation:'Guide, p. 20',
  lines:[{sourceSubjectId:'a',label:'7',points:[{x:0.1,y:0.1},{x:0.2,y:0.2}]}],imageBase64:image.toString('base64')};

describe('source topos',()=>{
  it('stores a delivery once and replays the same one',async()=>{
    const query=vi.fn().mockResolvedValueOnce({rows:[{sequence:'5'}]});
    const service=new SourceTopoService({query} as never,{query} as never);
    await expect(service.receive(topo)).resolves.toEqual({sequence:5,replayed:false});
    const digest=query.mock.calls[0]![1][10];
    query.mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rows:[{sequence:'5',request_sha256:digest}]});
    await expect(service.receive(topo)).resolves.toEqual({sequence:5,replayed:true});
  });
  it('refuses a photo that differs from its digest or redelivered lines that changed',async()=>{
    const query=vi.fn();
    const service=new SourceTopoService({query} as never,{query} as never);
    await expect(service.receive({...topo,imageBase64:Buffer.from('other').toString('base64')})).rejects.toMatchObject({statusCode:409});
    expect(query).not.toHaveBeenCalled();
    query.mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rows:[{sequence:'5',request_sha256:'0'.repeat(64)}]});
    await expect(service.receive(topo)).rejects.toMatchObject({code:'source_topo_conflict'});
  });
  it('refuses a line with fewer than two points',async()=>{
    const service=new SourceTopoService({query:vi.fn()} as never,{query:vi.fn()} as never);
    await expect(service.receive({...topo,lines:[{sourceSubjectId:'a',label:'7',points:[{x:0,y:0}]}]})).rejects.toThrow();
  });
});
