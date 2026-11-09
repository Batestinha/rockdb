import {createHash} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import {SourceTopoService} from '../src/source-topos.js';

const image=Buffer.from('jpeg'),sha=createHash('sha256').update(image).digest('hex');
const topo={schemaVersion:1,contract:'rockingest.source-topo.v1',sourceId:'11111111-1111-4111-8111-111111111111',
  sourceDocumentId:'22222222-2222-4222-8222-222222222222',imageSha256:sha,mimeType:'image/jpeg',width:10,height:10,page:20,citation:'Guide, p. 20',
  lines:[{sourceSubjectId:'a',label:'7',points:[{x:0.1,y:0.1},{x:0.2,y:0.2}]}],imageBase64:image.toString('base64')};

describe('source topos',()=>{
  it('stores a delivery once and replays the same one',async()=>{
    const query=vi.fn().mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rows:[{sequence:'5'}]});
    const service=new SourceTopoService({query} as never,{query} as never);
    await expect(service.receive(topo)).resolves.toEqual({sequence:5,replayed:false});
    const digest=query.mock.calls[1]![1][10];
    query.mockResolvedValueOnce({rows:[{sequence:'5',request_sha256:digest,source_id:topo.sourceId,width:10,height:10,page:20,lines:topo.lines}]});
    await expect(service.receive(topo)).resolves.toEqual({sequence:5,replayed:true});
    expect(query).toHaveBeenCalledTimes(3);
  });
  it('refuses a photo that differs from its digest or redelivered lines that changed',async()=>{
    const query=vi.fn();
    const service=new SourceTopoService({query} as never,{query} as never);
    await expect(service.receive({...topo,imageBase64:Buffer.from('other').toString('base64')})).rejects.toMatchObject({statusCode:409});
    expect(query).not.toHaveBeenCalled();
    const moved=[{...topo.lines[0]!,points:[{x:0.3,y:0.1},{x:0.2,y:0.2}]}];
    query.mockResolvedValueOnce({rows:[{sequence:'5',request_sha256:'0'.repeat(64),source_id:topo.sourceId,width:10,height:10,page:20,lines:moved}]});
    await expect(service.receive(topo)).rejects.toMatchObject({code:'source_topo_conflict'});
  });
  it('takes a later delivery of the same photo that only adds lines, as a new feed item',async()=>{
    // As stored lines come back from jsonb: the same line with its keys in another order.
    const stored=topo.lines.map(line=>({label:line.label,points:line.points.map(p=>({y:p.y,x:p.x})),sourceSubjectId:line.sourceSubjectId}));
    const earlier={sequence:'5',request_sha256:'0'.repeat(64),source_id:topo.sourceId,width:10,height:10,page:20,lines:stored};
    const more={...topo,lines:[...topo.lines,{sourceSubjectId:'b',label:'7',points:[{x:0.1,y:0.1},{x:0.2,y:0.2}]}]};
    const query=vi.fn().mockResolvedValueOnce({rows:[earlier]}).mockResolvedValueOnce({rows:[{sequence:'9'}]});
    const service=new SourceTopoService({query} as never,{query} as never);
    await expect(service.receive(more)).resolves.toEqual({sequence:9,replayed:false});
    // Dropping an earlier line is never an update.
    query.mockResolvedValueOnce({rows:[{...earlier,lines:more.lines}]});
    await expect(service.receive({...topo,lines:[more.lines[1]!]})).rejects.toMatchObject({code:'source_topo_conflict'});
  });
  it('refuses a line with fewer than two points',async()=>{
    const service=new SourceTopoService({query:vi.fn()} as never,{query:vi.fn()} as never);
    await expect(service.receive({...topo,lines:[{sourceSubjectId:'a',label:'7',points:[{x:0,y:0}]}]})).rejects.toThrow();
  });
  it('passes a provisional original photo on as provisional',async()=>{
    const query=vi.fn().mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rows:[{sequence:'7'}]});
    const service=new SourceTopoService({query} as never,{query} as never);
    await expect(service.receive({...topo,provisional:true})).resolves.toEqual({sequence:7,replayed:false});
    expect(query.mock.calls[1]![1][11]).toBe(true);
    query.mockResolvedValueOnce({rows:[{sequence:'7',source_id:topo.sourceId,source_document_id:topo.sourceDocumentId,image_sha256:sha,mime_type:'image/jpeg',
      width:10,height:10,page:20,citation:'Guide, p. 20',lines:topo.lines,image_bytes:image,provisional:true}]});
    expect((await service.feed(6,1)).items[0]).toMatchObject({sequence:7,provisional:true});
  });
});
