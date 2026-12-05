import {VerificationSchema,fieldVerification,pathKey} from '@topomare/rockexplorer/climbing/unverified';
import type {ExplorerItemV1} from './explorer.js';

/** Transport safeguard shared by live and offline views. Publication eligibility remains with the owner. */
export function publicExplorerItem(item:ExplorerItemV1):boolean{
  const record=item.view?.record,projected=item.details.review;
  const authoritative=record?.review,review=authoritative??projected;
  if(review!==undefined&&review!=='ACCEPTED'&&review!=='MARKED_PENDING')return false;
  if(item.lifecycle==='ARCHIVED')return false;
  if(authoritative!==undefined&&projected!==undefined&&authoritative!==projected)return false;
  const raw=item.details.verification,full=record?.verification;
  const summary=raw===undefined?undefined:VerificationSchema.safeParse(raw);
  if(summary&&!summary.success)return false;
  if(record&&summary?.data&&!full)return false;
  const verification=full??summary?.data;
  if(review==='MARKED_PENDING'&&(!verification?.unverified.length||(record&&(!full||!summary?.data))))return false;
  if(item.details.unverifiedName===true&&!fieldVerification({verification},'name')&&
     !((!record||!record.name)&&fieldVerification({verification},'printedLabel')))return false;
  if(full&&summary?.data){
    const marks=new Map(summary.data.unverified.map(entry=>[pathKey(entry),JSON.stringify(entry)]));
    if(full.unverified.length!==marks.size||
       !full.unverified.every(entry=>marks.get(pathKey(entry))===JSON.stringify(entry)))return false;
  }
  if(fieldVerification({verification},'climb','rockId')){
    const climb=item.details.climb;
    const rockId=climb&&typeof climb==='object'&&'rockId' in climb?climb.rockId:undefined;
    if(typeof rockId!=='string'||item.parentId!==rockId||
       (record&&(record.parentId!==rockId||record.climb?.rockId!==rockId)))return false;
    const projectedCliff=item.path?.find(part=>part.id===rockId&&part.kind==='CLIFF');
    if(!projectedCliff)return false;
    if(record&&!item.view?.ancestors.some(part=>part.id===rockId&&part.kind==='CLIFF'&&part.name===projectedCliff.name))return false;
  }
  return true;
}

export function publicExplorerItems(items:readonly ExplorerItemV1[]):ExplorerItemV1[]{
  const hidden=new Set(items.filter(item=>!publicExplorerItem(item)).map(item=>item.id));
  return items.filter(item=>!hidden.has(item.id)&&!(item.path??item.view?.ancestors??[]).some(part=>hidden.has(part.id)));
}
