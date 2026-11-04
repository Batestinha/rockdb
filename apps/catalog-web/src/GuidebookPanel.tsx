import {Drawer,Typography} from 'antd';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {Collections} from './Collections.js';
import type {OfflineSnapshot} from './OfflineDownloads.js';
import {t} from './i18n.js';
/** Guidebooks: collections, frozen editions and their PDFs. Saving an area for
 * offline use is a separate workflow, in Downloads. */
export function GuidebookPanel({open,onClose,selected,onSelect,offlineSnapshot}:{open:boolean;onClose:()=>void;selected:ExplorerItemV1|null;onSelect:(id:string)=>void;offlineSnapshot?:OfflineSnapshot|undefined}){
  return <Drawer title={t('Guidebooks')} open={open} onClose={onClose} width={Math.min(560,window.innerWidth)}>
    <Typography.Paragraph>{t('Combine places into a collection, prepare a frozen edition and download its PDF guidebook. Saving places and maps for offline use is separate, under Downloads.')}</Typography.Paragraph>
    <Collections selected={selected} onEdition={()=>{}} onSelect={id=>{onClose();onSelect(id);}} {...(offlineSnapshot?{offline:{items:offlineSnapshot.items,...(offlineSnapshot.collection?{definition:offlineSnapshot.collection}:{})}}:{})}/>
  </Drawer>;
}
