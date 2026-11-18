import {RecordDetails,RecordNavigation,normalizePlaceSection} from '@topomare/rockexplorer';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import type {BrowserSession} from '@topomare/rockdb-web-ui';
import {ClimbDetailsSchema} from '@topomare/rockexplorer/climbing/climb-details';
import {ClimbCommunitySection,type useClimbCommunity} from './ClimbCommunity.js';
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

export function ClimbDetail({item,related,community,user,offline,snapshot,onSelect,onGradeChanged,section,onSection}:{
 item:ExplorerItemV1;related:readonly ExplorerItemV1[];community:ReturnType<typeof useClimbCommunity>;
 user:BrowserSession['user'];offline:boolean;snapshot?:OfflineSnapshot|undefined;onSelect:(id:string)=>void;
 onGradeChanged:()=>void;
 section:string;onSection:(section:string)=>void;
}){
 if('view' in item&&item.view)return <article className="rockdb-climb-detail" data-climb-id={item.id}>
  <RecordNavigation view={item.view} section={normalizePlaceSection(section)} onSection={onSection} onSelect={onSelect}/>
  <RecordDetails view={item.view} section={normalizePlaceSection(section)} onSelect={onSelect}
    imageUrl={m=>m.sha256?sourceMapUrl({status:m.status==='READY'?'READY':'PENDING',sha256:m.sha256},snapshot):undefined}
    actions={section==='climbing'?<ClimbCommunitySection item={item} community={community.data} communityError={community.error} user={user} offline={offline} onChanged={community.reload}/>:undefined}/>
 </article>;
 return <div role="status">{t('Refresh this saved place to load the shared record view.')}</div>;
}
