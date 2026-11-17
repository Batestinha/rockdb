import {ClimbDetailsSchema} from '@topomare/rockexplorer/climbing/climb-details';
import {ProtectionStyleSchema} from '@topomare/rockexplorer/climbing/roped-model';
import {ProblemDetails,TopoCard,presentationForMedia,canOverlaySourcePhoto} from '@topomare/rockexplorer';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {Alert,Typography} from 'antd';
import {sourceMapUrl} from './source-map-url.js';
import type {OfflineSnapshot} from './OfflineDownloads.js';
import {t} from './i18n.js';
import {topoProblemItems} from './topo-problems.js';

/** The canonical climb already owns verified image bytes and registered lines.
 * Display them on their physical rock while native editing prepares its copy.
 * This is a view of owner records, never a new publication or inferred line. */
export function preparedRockTopos(rock:ExplorerItemV1,related:readonly ExplorerItemV1[]){
 type Drawing={photoId:string;photoSha256:string;points:{x:number;y:number}[];label?:string|undefined};
 type Group={media:ExplorerItemV1['media'][number];climbs:ExplorerItemV1[];overlay:boolean;lines:{climbId:string;drawing:Drawing}[]};
 const groups=new Map<string,Group>();
 const rendered=new Set(rock.media.flatMap(m=>m.status==='READY'?
  presentationForMedia(m,(rock.details.topoPresentations as Record<string,unknown>|undefined)?.[m.id])?.routes.map(r=>r.problemId)??[]:[]));
 for(const item of related){
  if(!['PROBLEM','ROUTE','PITCH'].includes(item.kind)||rendered.has(item.id))continue;
  const climb=ClimbDetailsSchema.safeParse(item.details.climb);
  if(!climb.success||climb.data.rockId!==rock.id)continue;
  for(const media of item.media){
   if(media.kind!=='PHOTO'||media.status!=='READY'||!media.sha256)continue;
   const lines=climb.data.drawings.filter(d=>d.photoId===media.id&&d.photoSha256===media.sha256);
   if(!lines.length)continue;
   const overlay=canOverlaySourcePhoto(media,item.details.topoPreparation);
   const group:Group=groups.get(media.sha256)??{media,climbs:[],overlay,lines:[]};
   group.overlay=group.overlay&&overlay;
   if(!group.climbs.some(c=>c.id===item.id))group.climbs.push(item);
   group.lines.push(...lines.map(drawing=>({climbId:item.id,drawing})));
   groups.set(media.sha256,group);
  }
 }
 return [...groups.values()];
}

/** Keep undrawn climbs in the list, without repeating climbs already on a
 * native topo (including undrawn variants) or a prepared source photo. */
export function rockTopoClimbIds(rock:ExplorerItemV1,related:readonly ExplorerItemV1[]){
 const ids=new Set(rock.media.filter(media=>media.kind==='TOPO').flatMap(media=>{
  const presentation=presentationForMedia(media,(rock.details.topoPresentations as Record<string,unknown>|undefined)?.[media.id]);
  const drawn=new Set(presentation?.routes.map(route=>route.problemId)??[]);
  return [...topoProblemItems(related,media.id,drawn).map(row=>row.item.id),
   ...related.filter(climb=>drawn.has(climb.id)||drawn.has(climb.subjectId)).map(climb=>climb.id)];
 }));
 for(const group of preparedRockTopos(rock,related))for(const climb of group.climbs)ids.add(climb.id);
 return ids;
}

export function PreparedRockTopos({rock,related,snapshot,onSelect}:{rock:ExplorerItemV1;related:readonly ExplorerItemV1[];
 snapshot?:OfflineSnapshot|undefined;onSelect:(id:string)=>void}){
 return <>{preparedRockTopos(rock,related).map(group=>{
  const url=sourceMapUrl(group.media,snapshot);
  return <TopoCard key={group.media.sha256} attribution={group.media.attribution} preview={url?<div style={{position:'relative'}}>
   <img src={url} alt={`${rock.name} · ${t('Topo')}`} loading="lazy" style={{display:'block',width:'100%',height:'auto'}}/>
   {group.overlay?<svg aria-label={t('Drawn line')} viewBox="0 0 1 1" preserveAspectRatio="none" style={{position:'absolute',inset:0,width:'100%',height:'100%',pointerEvents:'none'}}>
    {group.lines.map(({climbId,drawing},index)=><polyline key={`${climbId}:${index}`} points={drawing.points.map(p=>`${p.x},${p.y}`).join(' ')}
     fill="none" stroke="#ff375f" strokeWidth="3" vectorEffect="non-scaling-stroke"/>)}
   </svg>:null}
   {!group.overlay?<Typography.Paragraph type="secondary">{t('Source photo · cleanup not verified')}</Typography.Paragraph>:null}
  </div>:<Alert type="info" message={t('This photo was not included in the download.')}/>}
   problems={<>{group.climbs.map(climb=><ProblemDetails key={climb.id} id={climb.id} name={climb.name}
    label={group.lines.find(l=>l.climbId===climb.id)?.drawing.label} description={climb.description}
    grade={typeof climb.details.gradeValue==='string'?climb.details.gradeValue:undefined}
    protectionStyle={climb.kind==='PROBLEM'?undefined:ProtectionStyleSchema.safeParse(climb.details.protectionStyle).data??'UNKNOWN'}
    onOpen={()=>onSelect(climb.id)}/>)}</>}/>;
 })}</>;
}
