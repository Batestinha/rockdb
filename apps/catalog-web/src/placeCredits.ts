import type {ExplorerItemV1} from '@topomare/rockdb-contracts';

type SourceDocument={title:string;kind:string;url:string|null;edition:string|null;guide:string|null};
/** Who a place's information comes from: its guide or website, and Rockdev only if a person changed it there. */
export function placeCredits(item:Pick<ExplorerItemV1,'source'|'provenance'>):{label:string;url?:string}[]{
  const documents=Array.isArray(item.provenance.documents)?item.provenance.documents as SourceDocument[]:[];
  if(!documents.length)return [{label:(item.source==='ROCKDEV'?'Rockdev':item.source==='CLIMBING_INGEST'?'RockIngest':'Rockexplorer')}];
  return [...documents.map(document=>({label:[document.guide,document.title].filter(Boolean).join(' · '),...(document.url?{url:document.url}:{})})),
    ...(item.provenance.humanEdited===true?[{label:'Rockdev'}]:[])];
}
