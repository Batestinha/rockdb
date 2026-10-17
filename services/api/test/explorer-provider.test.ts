import {describe,expect,it,vi} from 'vitest';
import {ExplorerProvider} from '../src/explorer-provider.js';

describe('independent explorer media retries',()=>{
  it('backs off a missing photo while copying the other available photos',async()=>{
    const query=vi.fn().mockResolvedValueOnce({rows:[{sha:'missing'},{sha:'ready'}]}).mockResolvedValue({rows:[]});
    const provider=new ExplorerProvider('https://fixture.invalid','fixture',{origin:'https://media.invalid',token:'fixture'}, {query} as never);
    const copy=vi.spyOn(provider,'mediaBytes').mockRejectedValueOnce(new Error('source pending')).mockResolvedValueOnce({bytes:Buffer.from('ok'),type:'image/png'});
    await expect(provider.copyPending()).rejects.toThrow('retained for retry');
    expect(copy.mock.calls).toEqual([['missing'],['ready']]);
    expect(query.mock.calls[1]?.[1]).toEqual(['missing']);
  });
});
