import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {VerificationSchema,fieldVerification,type MarkableField} from '@topomare/rockexplorer/climbing/unverified';
import {climbPendingLines} from '@topomare/rockexplorer/climbing/line-presentation';

const escape=(value:string)=>value.replace(/[&<>"']/gu,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));

export function guideMark(item:ExplorerItemV1,field:MarkableField,language:'en'|'pt',key?:string){
  const verification=item.view?.record.verification??VerificationSchema.safeParse(item.details.verification).data;
  const entry=fieldVerification({verification},field,key);
  if(!entry)return '';
  const pt=language==='pt';
  const label=pt?'Não verificado':'Unverified';
  const reason=entry.reason==='DOUBTFUL'?(pt?'Leitura do guia com dúvidas, ainda por rever':'Read from the guide with doubts, not yet reviewed'):
    (pt?'O Rockingest não conseguiu confirmar esta leitura no guia':'Rockingest could not confirm this reading in the guide');
  const fieldLabel=field==='climb'&&key==='rockId'?(pt?'Associação à falésia':'Physical cliff placement'):undefined;
  return ` <span class="reading-mark">${[fieldLabel,label,reason,entry.note].filter((part):part is string=>Boolean(part)).map(escape).join(' · ')}</span>`;
}

export function guidePendingLines(item:ExplorerItemV1,language:'en'|'pt'){
  const title=language==='pt'?'Linha por processar':'Drawn line pending';
  return [...new Set(climbPendingLines(item.details.climb).map(line=>line.reason))].map(reason=>
    `<p class="block indent small">${title} · ${escape(reason)}</p>`).join('');
}
