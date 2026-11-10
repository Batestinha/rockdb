import {describe,expect,it} from 'vitest';
import {topoProblemItems} from '../src/topo-problems.js';

const problem=(id:string,subjectId:string,details:Record<string,unknown>)=>({id,subjectId,kind:'PROBLEM',name:id,details}) as never;
describe('a topo lists undrawn variants of its problems (Karma da Serra, 11-10)',()=>{
  it('adds the stand start after Karma da Serra, keyed as the routes key them',()=>{
    const related=[problem('72488cab','e6db6ce1',{topoId:'topo'}),problem('34346eec','05c596c9',{topoId:'topo'}),
      problem('b89e65a6','b8f1c45a',{variantOfId:'34346eec'}),problem('3790ea6e','8238cff0',{variantOfId:'72488cab'}),
      problem('elsewhere','x',{topoId:'other'}),problem('orphan','y',{variantOfId:'not-here'})];
    const rows=topoProblemItems(related,'topo',new Set(['72488cab','34346eec']));
    expect(rows.map(row=>[row.id,row.variantOfId])).toEqual([['72488cab',null],['34346eec',null],['b8f1c45a','34346eec'],['8238cff0','72488cab']]);
  });
  it('keeps the source subject as the key of older items whose routes use it',()=>{
    const related=[problem('owner-1','subject-1',{topoId:'topo'}),problem('owner-2','subject-2',{variantOfId:'owner-1'})];
    expect(topoProblemItems(related,'topo',new Set(['subject-1'])).map(row=>[row.id,row.variantOfId])).toEqual([['subject-1',null],['subject-2','subject-1']]);
  });
});
