import {expect,it,vi} from 'vitest';
import {createDatabasePool} from '../src/database.js';

it('keeps running when the database drops an idle connection',async()=>{
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
  const pool=createDatabasePool('postgresql://nobody@127.0.0.1:1/none');
  expect(()=>pool.emit('error',Object.assign(new Error('terminating connection due to administrator command'),{code:'57P01'}))).not.toThrow();
  expect(warn.mock.calls[0]?.[0]).toContain('57P01');
  warn.mockRestore();await pool.end();
});
