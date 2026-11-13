import {describe,it,expect,vi} from 'vitest';
import {concurrentIndex,applyConcurrentIndex} from '../concurrent-index.js';
const sql='-- rockdb:concurrent-index\nCREATE INDEX CONCURRENTLY example ON community.outbox(owner_id,sequence) WHERE owner_id IS NOT NULL;\n';
describe('concurrent index migrations',()=>{
  it('accepts only a marked single index statement',()=>{
    expect(concurrentIndex(sql)).toEqual({name:'example',schema:'community',table:'outbox'});
    expect(concurrentIndex('SELECT 1;')).toBeNull();
    expect(()=>concurrentIndex(sql+'DROP TABLE community.outbox;')).toThrow();
  });
  it('repairs only the exact migration-owned non-constraint index',async()=>{
    const query=vi.fn().mockResolvedValueOnce({rows:[{expected_table:true,constraint_owned:false,indisvalid:false,definition:sql}]}).mockResolvedValue({rows:[]});
    await applyConcurrentIndex({query} as never,sql);
    expect(query.mock.calls[1]![0]).toBe('DROP INDEX CONCURRENTLY community.example');
    expect(query.mock.calls[2]![0]).toBe(sql);
    query.mockReset().mockResolvedValue({rows:[{expected_table:false,constraint_owned:false}]});
    await expect(applyConcurrentIndex({query} as never,sql)).rejects.toThrow('another object');expect(query).toHaveBeenCalledTimes(1);
  });
  it('keeps a completed PostgreSQL index when only its migration receipt is missing',async()=>{
    const query=vi.fn().mockResolvedValue({rows:[{expected_table:true,constraint_owned:false,indisvalid:true,
      definition:'CREATE INDEX example ON community.outbox USING btree (owner_id, sequence) WHERE (owner_id IS NOT NULL)'}]});
    await applyConcurrentIndex({query} as never,sql);expect(query).toHaveBeenCalledTimes(1);
  });
});
