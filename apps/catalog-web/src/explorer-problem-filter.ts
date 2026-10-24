import type {ExplorerItemV1} from '@topomare/rockdb-contracts';

export const problemFilterKey='rockdb-hide-boulders-without-problems-v1';
export function readProblemFilter():boolean{
  try{return localStorage.getItem(problemFilterKey)!=='false';}catch{return true;}
}
export function saveProblemFilter(value:boolean):void{
  try{localStorage.setItem(problemFilterKey,String(value));}catch{/* The current page still applies the choice. */}
}
/** Saved areas retain all records so changing the filter also works offline. */
export function bouldersWithProblems(items:readonly ExplorerItemV1[]):Set<string>{
  return new Set(items.flatMap(item=>item.kind==='PROBLEM'&&item.parentId?[item.parentId]:item.hasProblems?[item.id]:[]));
}
export const matchesProblemFilter=(item:ExplorerItemV1,hide:boolean,parents:ReadonlySet<string>)=>
  !hide||item.kind!=='BOULDER'||parents.has(item.id);
