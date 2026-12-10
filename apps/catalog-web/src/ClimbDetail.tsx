import {PlaceDetailContent,RecordDetails,RecordNavigation,type RecordSectionContent} from '@topomare/rockexplorer';
import type {ReactNode} from 'react';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {ClimbDetailsSchema} from '@topomare/rockexplorer/climbing/climb-details';
import {isClimb} from './ClimbCommunity.js';
import {sourceMapUrl} from './source-map-url.js';
import type {OfflineSnapshot} from './OfflineDownloads.js';
import {t} from './i18n.js';

/** Source geography remains evidence on the host rock. It is not a second
 * place definition on the climb's card. This projection never edits records. */
export function climbLineDetails(value:unknown){
 const parsed=ClimbDetailsSchema.safeParse(value);
 if(!parsed.success)return undefined;
 const {locationHint,...details}=parsed.data;
 return {...details,omissions:details.omissions.filter(o=>['name','photograph','line'].includes(o.element))};
}

/** The shared record panel (Rockexplorer 2.7.0): the record's own sections, RockDB's content in its slots and its actions
 * in the heading. `section` is the requested one; the record shows the nearest it has. */
export function CatalogRecordDetail({item,snapshot,onSelect,onRoute,onHighlight,section,onSection,actions,content:slots}:{
 item:ExplorerItemV1;snapshot?:OfflineSnapshot|undefined;onSelect:(id:string)=>void;
 /** A child place under the pointer in the places section; the map highlights it. */
 onHighlight?:((id:string|undefined)=>void)|undefined;
 onRoute?:(coordinate:[number,number])=>void;section:string|undefined;onSection:(section:string)=>void;actions?:ReactNode;content?:RecordSectionContent|undefined;
}){
 if(!('view' in item)||!item.view)return <div role="status">{t('Refresh this saved place to load the shared record view.')}</div>;
 const content=<><RecordNavigation view={item.view} section={section} onSection={onSection} onSelect={onSelect} actions={actions} content={slots}/>
  <RecordDetails view={item.view} section={section} onSelect={onSelect} {...(onRoute?{onRoute}:{})} content={slots}
    guideOriginalPath={snapshot?undefined:'/api/v1/explorer/guide-original'}
    {...(onHighlight?{onHighlight:(place:{placeId:string}|undefined)=>onHighlight(place?.placeId)}:{})}
    imageUrl={m=>m.sha256?sourceMapUrl({status:m.status==='READY'?'READY':'PENDING',sha256:m.sha256},snapshot):undefined}/></>;
 return isClimb(item)?<article className="rockdb-climb-detail" data-climb-id={item.id}>{content}</article>:<PlaceDetailContent>{content}</PlaceDetailContent>;
}
