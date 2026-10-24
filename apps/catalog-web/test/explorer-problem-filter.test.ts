import {afterEach,describe,expect,it,vi} from 'vitest';
import {readProblemFilter,saveProblemFilter,bouldersWithProblems,matchesProblemFilter,problemFilterKey} from '../src/explorer-problem-filter.js';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
afterEach(()=>vi.unstubAllGlobals());
describe('remembered empty-boulder filter',()=>{
 it('starts on and preserves an explicit off choice after reopening',()=>{
  const values=new Map<string,string>();vi.stubGlobal('localStorage',{getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)});
  expect(readProblemFilter()).toBe(true);saveProblemFilter(false);expect(values.get(problemFilterKey)).toBe('false');expect(readProblemFilter()).toBe(false);
  saveProblemFilter(true);expect(readProblemFilter()).toBe(true);
 });
 it('applies to saved records without hiding their parent context or access',()=>{
  const records=[{id:'empty',kind:'BOULDER'},{id:'full',kind:'BOULDER'},{id:'p',kind:'PROBLEM',parentId:'full'},{id:'sector',kind:'SECTOR'},{id:'parking',kind:'PARKING'}] as ExplorerItemV1[];
  const parents=bouldersWithProblems(records);
  expect(records.filter(item=>matchesProblemFilter(item,true,parents)).map(i=>i.id)).toEqual(['full','p','sector','parking']);
  expect(records.filter(item=>matchesProblemFilter(item,false,parents))).toEqual(records);
 });
 it('keeps the default usable when browser storage is unavailable',()=>{
  vi.stubGlobal('localStorage',{getItem:()=>{throw Error('disabled');},setItem:()=>{throw Error('disabled');}});
  expect(readProblemFilter()).toBe(true);expect(()=>saveProblemFilter(false)).not.toThrow();
 });
});
