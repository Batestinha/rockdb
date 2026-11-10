import type {ExplorerItemV1} from '@topomare/rockdb-contracts';

/** The problems a topo lists: those drawn on it, plus each undrawn variant of one of them (a sit or stand start with
 * no line of its own here, user 2026-11-10), which the shared TopoViewer places right after its main problem.
 * A row is keyed as the topo's routes key it: the owner record id where a route uses it, the source subject
 * otherwise (older items), and a variant names its main problem by that same row id. */
export function topoProblemItems(related:readonly ExplorerItemV1[],mediaId:string,routeProblemIds:ReadonlySet<string>){
  const rowId=(item:ExplorerItemV1)=>routeProblemIds.has(item.id)?item.id:item.subjectId;
  const variantOf=(item:ExplorerItemV1)=>typeof item.details.variantOfId==='string'?item.details.variantOfId:null;
  const drawn=related.filter(item=>item.kind==='PROBLEM'&&item.details.topoId===mediaId);
  const mains=new Map(drawn.map(item=>[item.id,rowId(item)]));
  const variants=related.filter(item=>item.kind==='PROBLEM'&&item.details.topoId!==mediaId&&mains.has(variantOf(item)??''));
  return [...drawn.map(item=>({item,id:rowId(item),variantOfId:mains.get(variantOf(item)??'')??null})),
    ...variants.map(item=>({item,id:rowId(item),variantOfId:mains.get(variantOf(item)!)!}))];
}
