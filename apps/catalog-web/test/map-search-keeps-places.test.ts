import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';
const explorer=readFileSync(new URL('../src/Explorer.tsx',import.meta.url),'utf8');
describe('searching leaves the map alone',()=>{
 it('loads map places through the shared hook without the search text',()=>{
  const load=explorer.slice(explorer.indexOf('const mapLoad=useMemo('),explorer.indexOf('const mapFeed=useExplorerMapItems('));
  expect(load).not.toMatch(/state\.q\b|\bq:/);
  expect(load).toContain('offlineFilter(offlineSnapshot.items,false,false)');
  expect(explorer).toContain('useExplorerMapItems(mapLoad,[mapLoad]');
 });
});
