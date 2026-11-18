import {PlaceDetailContent,RecordDetails,RecordNavigation,normalizePlaceSection} from '@topomare/rockexplorer';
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

export function CatalogRecordDetail({item,snapshot,onSelect,onRoute,section,onSection,actions}:{
 item:ExplorerItemV1;snapshot?:OfflineSnapshot|undefined;onSelect:(id:string)=>void;
 onRoute?:(coordinate:[number,number])=>void;section:string;onSection:(section:string)=>void;actions?:ReactNode;
}){
 if(!('view' in item)||!item.view)return <div role="status">{t('Refresh this saved place to load the shared record view.')}</div>;
 const selectedSection=normalizePlaceSection(section);
 const content=<><RecordNavigation view={item.view} section={selectedSection} onSection={onSection} onSelect={onSelect}/>
  <RecordDetails view={item.view} section={selectedSection} onSelect={onSelect} {...(onRoute?{onRoute}:{})}
    imageUrl={m=>m.sha256?sourceMapUrl({status:m.status==='READY'?'READY':'PENDING',sha256:m.sha256},snapshot):undefined} actions={actions}/></>;
 return isClimb(item)?<article className="rockdb-climb-detail" data-climb-id={item.id}>{content}</article>:<PlaceDetailContent>{content}</PlaceDetailContent>;
}
