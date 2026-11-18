import {PublishedTopos,mediaViews,presentationForMedia} from '@topomare/rockexplorer';
import {verifiedTopoClimbIds} from '@topomare/rockexplorer/climbing/topo-publication';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {sourceMapUrl} from './source-map-url.js';
import type {OfflineSnapshot} from './OfflineDownloads.js';

/** Historical/offline transport adapter; geometry is never rendered by the application. */
export function preparedRockTopos(rock:ExplorerItemV1,related:readonly ExplorerItemV1[]){
 const shown=new Set(rock.media.map(m=>m.sha256));
 return mediaViews(related.filter(c=>['PROBLEM','ROUTE','PITCH'].includes(c.kind))
  .flatMap(c=>c.media.filter(m=>!shown.has(m.sha256)).map(m=>({...m,problemIds:[c.id]}))));
}
export function rockTopoClimbIds(rock:ExplorerItemV1,_related:readonly ExplorerItemV1[]){
 return new Set(rock.media.flatMap(media=>verifiedTopoClimbIds(presentationForMedia(media,
  (rock.details.topoPresentations as Record<string,unknown>|undefined)?.[media.id]))));
}
export function PreparedRockTopos({rock,related,snapshot,onSelect}:{rock:ExplorerItemV1;related:readonly ExplorerItemV1[];
 snapshot?:OfflineSnapshot|undefined;onSelect:(id:string)=>void}){
 return <PublishedTopos media={preparedRockTopos(rock,related).flatMap(g=>g.members)} name={rock.name}
  imageUrl={m=>sourceMapUrl(m,snapshot)} onClimb={onSelect}
  problems={related.map(c=>({id:c.id,name:c.name,description:c.description,
   grade:typeof c.details.gradeValue==='string'?c.details.gradeValue:null,onOpen:()=>onSelect(c.id)}))}/>;
}
