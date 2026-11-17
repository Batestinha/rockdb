import type {ReactNode} from 'react';
import {Space,Tag} from 'antd';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import type {BrowserSession} from '@topomare/rockdb-web-ui';
import {ClimbDetailsSchema} from '@topomare/rockexplorer/climbing/climb-details';
import {SourceReferenceSchema} from '@topomare/rockexplorer/climbing/model';
import {ClimbDeliveryDetails,IngestionDetails,ClimbingInformation,PlaceSections,presentationForMedia} from '@topomare/rockexplorer';
import {ClimbLocation} from './ClimbLocation.js';
import {ClimbRopedDetails} from './ClimbRopedDetails.js';
import {ClimbCommunitySection,GradeSummary,type useClimbCommunity} from './ClimbCommunity.js';
import {sourceMapUrl} from './source-map-url.js';
import type {OfflineSnapshot} from './OfflineDownloads.js';
import {t} from './i18n.js';
import {placeCredits} from './placeCredits.js';

/** Source geography remains evidence on the host rock. It is not a second
 * place definition on the climb's card. This projection never edits records. */
export function climbLineDetails(value:unknown){
 const parsed=ClimbDetailsSchema.safeParse(value);
 if(!parsed.success)return undefined;
 const {locationHint,...details}=parsed.data;
 return {...details,omissions:details.omissions.filter(o=>['name','photograph','line'].includes(o.element))};
}

export function ClimbDetail({item,related,community,user,offline,snapshot,onSelect,onGradeChanged,media,access,section,onSection}:{
 item:ExplorerItemV1;related:readonly ExplorerItemV1[];community:ReturnType<typeof useClimbCommunity>;
 user:BrowserSession['user'];offline:boolean;snapshot?:OfflineSnapshot|undefined;onSelect:(id:string)=>void;
 onGradeChanged:()=>void;media:ReactNode;access?:ReactNode;
 section:string;onSection:(section:string)=>void;
}){
 const details=climbLineDetails(item.details.climb);
 const evidence=ClimbDetailsSchema.safeParse(item.details.climb).data;
 const sources=SourceReferenceSchema.array().safeParse(item.provenance.sources).data??[];
 return <article className="rockdb-climb-detail" data-climb-id={item.id} aria-label={t('Climb details')}>
  <ClimbLocation item={item} onSelect={onSelect}/>
  <Space wrap aria-label={t('Sources')}>{placeCredits(item).map(credit=><Tag key={JSON.stringify([credit.label,credit.url])}>
   {credit.url?<a href={credit.url} target="_blank" rel="noreferrer">{credit.label}</a>:credit.label}
  </Tag>)}</Space>
  <PlaceSections kind={item.kind} active={section} onChange={onSection}/>
  {section==='overview'?<><GradeSummary item={item} community={community.data} onChanged={onGradeChanged}/>
   <p style={{whiteSpace:'pre-wrap'}}>{item.description||t('Not recorded')}</p></>:null}
  {section==='climbing'?<>
  {details?<ClimbDeliveryDetails name={item.name} nameKnown={item.details.nameKnown===true} details={details} media={item.media} preparations={item.details.topoPreparation}
   lineKnown={item.media.some(m=>presentationForMedia(m,(item.details.topoPresentations as Record<string,unknown>|undefined)?.[m.id])?.routes.some(r=>r.problemId===item.id))}
   imageUrl={photo=>sourceMapUrl({status:'READY',sha256:photo.sha256},snapshot)}/>:media}
  <ClimbRopedDetails item={item} related={related} onSelect={onSelect} section="climbing"/>
  <ClimbingInformation kind={item.kind} characteristics={item.details.characteristics} information={item.details.information} section="climbing" sources={sources}/>
  <ClimbCommunitySection item={item} community={community.data} communityError={community.error} user={user} offline={offline} onChanged={community.reload}/>
  </>:null}
  {section==='access'?<><ClimbingInformation kind={item.kind} characteristics={item.details.characteristics} information={item.details.information} section="access" sources={sources}/>
   {access}</>:null}
  {section==='history'?<><ClimbRopedDetails item={item} section="history"/>
   <ClimbingInformation kind={item.kind} information={item.details.information} section="history" sources={sources}/></>:null}
  {section==='sources'?<section className="rockdb-climb-evidence" aria-label={t('Source evidence')}>
   {[...new Map(sources.filter(s=>s.title).map(s=>[s.sourceId,s])).values()].map(source=><p key={source.sourceId}>
    {source.url&&/^https?:/u.test(source.url)?<a href={source.url} target="_blank" rel="noreferrer">{source.title}</a>:source.title}</p>)}
   {evidence?.locationHint?<p><strong>{t('Source whereabouts')}:</strong> {evidence.locationHint.description}</p>:null}
   {evidence?.omissions.filter(o=>!['name','photograph','line'].includes(o.element)).map(o=><p key={o.element}>{o.reason}</p>)}
   <IngestionDetails topos={item.details.topoPreparation}/>
   <ClimbingInformation kind={item.kind} characteristics={item.details.characteristics} information={item.details.information} section="sources" sources={sources}/>
   {Array.isArray(item.provenance.facts)?item.provenance.facts.map((raw,index)=>{
    const fact=raw as {citation?:{sourceText?:string;pageNumber?:number}};
    return fact.citation?.sourceText?<p key={index}>{fact.citation.sourceText}{fact.citation.pageNumber!==undefined?` · ${t('Page')} ${fact.citation.pageNumber}`:''}</p>:null;
   }):null}
   <small>{t('Updated')} {new Date(item.updatedAt).toLocaleString()}</small>
  </section>:null}
 </article>;
}
