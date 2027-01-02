import {guideMark,guidePendingLines} from './guide-readings.js';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {RopedClimbSchema,RouteStructureSchema} from '@topomare/rockexplorer/climbing/roped-model';
const escape=(v:unknown)=>String(v??'').replace(/[&<>"']/gu,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
/** Render only the authorized frozen edition. Never fetch missing pitches or
 * turn an incomplete sequence into a complete route description. */
export function ropedGuide(item:ExplorerItemV1,items:readonly ExplorerItemV1[],language:'en'|'pt'):string{
 if(!['ROUTE','PITCH'].includes(item.kind))return '';
 const t=(en:string,pt:string)=>language==='pt'?pt:en;
 const block=(label:string,value:unknown,mark='')=>value===null||value===undefined||value===''?'':`<p class="block indent"><b>${escape(label)}:</b> ${escape(value)}${mark}</p>`;
 const roped=RopedClimbSchema.safeParse(item.details.roped),structure=RouteStructureSchema.safeParse(item.details.route);
 const context=item.details.routeContext as {discipline?:string;classifications:string[];noUnconditionalGrade:boolean;
  options:{condition:string;system:string;value:string}[]}|undefined;
 let html='';
 if(context){
  if(context.discipline)html+=block(t('Discipline','Modalidade'),context.discipline==='DWS'?t('Deep-water solo','Psicobloc'):t('Roped','Com corda'),guideMark(item,'information',language,'disciplines'));
  for(const text of context.classifications)html+=block(t('Style','Estilo'),text,guideMark(item,'information',language,'classifications'));
  if(context.noUnconditionalGrade)html+=block(t('Grade','Grau'),t('No unconditional grade','Sem grau incondicional'));
  for(const o of context.options)html+=block(o.condition,o.system+' '+o.value,guideMark(item,'information',language,'gradeApplications'));
 }
 if(roped.success){const r=roped.data;
  const mark=(key:string)=>guideMark(item,'roped',language,key);
  if(context?.discipline!=='DWS')html+=block(t('Protection','Proteção'),{SPORT:t('Sport','Desportiva'),TRAD:t('Traditional','Clássica'),MIXED:t('Mixed','Mista'),UNKNOWN:t('Not recorded','Não registada')}[r.protectionStyle],mark('protectionStyle'));
  html+=block(t('Length','Comprimento'),r.lengthMetres===null?null:r.lengthMetres+' m',mark('lengthMetres'))+block(t('Bolts','Plaquetes'),r.boltCount,mark('boltCount'))+block(t('Gear','Material'),r.gearNotes,mark('gearNotes'))+block(t('First ascent','Primeira ascensão'),r.firstAscent,mark('firstAscent'));
  html+=block(t('Obligatory grade','Grau obrigatório'),r.obligatoryGrade?`${r.obligatoryGrade.value} (${r.obligatoryGrade.system})`:null,mark('obligatoryGrade'))+block(t('Aid','Artificial'),r.aidGrade,mark('aidGrade'))+block(t('Seriousness','Compromisso'),r.seriousness,mark('seriousness'));
  for(const observation of r.equipmentObservations)html+=block(t('Equipment observation','Observação do equipamento'),observation.observedAt+' · '+observation.note,mark('equipmentObservations'));
 }
 const conversion=item.details.gradeConversion as {source?:{system:string;value:string};status?:string}|undefined;
 if(conversion?.source)html+=block(context?.noUnconditionalGrade?t('Original grade · conditions apply','Grau original · sujeito a condições'):t('Source grade','Grau da fonte'),`${conversion.source.value} (${conversion.source.system})${conversion.status==='UNRESOLVED'?' · '+t('conversion unavailable','conversão indisponível'):''}`,guideMark(item,'grade',language));
 if(!structure.success)return html;
 const r=structure.data,byId=new Map(items.map(i=>[i.id,i]));
 if(!r.pitchSequenceComplete)html+=block(t('Pitch sequence','Sequência de largos'),t('Incomplete record','Registo incompleto'));
 for(const [index,id] of r.pitchIds.entries()){
  const pitch=byId.get(id);if(!pitch||pitch.kind!=='PITCH')continue;
  html+=`<div class="block heading indent"><h3>${t('Pitch','Largo')} ${index+1} · ${escape(pitch.name)}${guideMark(pitch,'name',language)}${pitch.details.gradeValue?' · '+escape(pitch.details.gradeValue)+guideMark(pitch,'grade',language):''}</h3></div>`;
  html+=block(t('Description','Descrição'),pitch.description,guideMark(pitch,'description',language))+guidePendingLines(pitch,language)+ropedGuide(pitch,[],language);
  const p=pitch.details.pitch as {startBelayId?:string;endBelayId?:string}|undefined;
  for(const [label,id] of [[t('Start belay','Reunião inicial'),p?.startBelayId],[t('End belay','Reunião final'),p?.endBelayId]] as const){const belay=r.belays.find(b=>b.id===id);if(belay)html+=block(label,belay.name);}
 }
 for(const belay of r.belays){html+=block(t('Belay','Reunião'),`${belay.name} · ${belay.kind} · ${belay.description}`);for(const o of belay.observations)html+=block(o.observedAt,o.note);}
 const walk=(ids:readonly string[])=>ids.flatMap(id=>{const path=byId.get(id);return path&&path.kind==='PATH_SEGMENT'?[path.name+(path.description?' · '+path.description:'')]:[];}).join(' → ');
 html+=block(t('Route start','Início da via'),r.startDirections)+block(t('Start walking segments','Troços de acesso ao início'),walk(r.startSegmentIds));
 for(const descent of r.descents){html+=block(t('Descent','Descida'),descent.name);for(const step of descent.steps){const endpoints=step.kind==='RAPPEL'?[step.fromBelayId,step.toBelayId].map(id=>r.belays.find(b=>b.id===id)?.name??'').filter(Boolean).join(' → '):walk(step.segmentIds);html+=block(step.kind==='RAPPEL'?t('Rappel','Rapel'):t('Walk','A pé'),[step.lengthMetres===null?'':step.lengthMetres+' m',step.directions,endpoints].filter(Boolean).join(' · '));}}
 return html;
}
