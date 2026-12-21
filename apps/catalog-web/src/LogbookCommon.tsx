import { BodyText, ConfirmationDialog, TextArea } from "@topomare/ui";
import {useState,type ReactNode} from 'react';

import {gradeRank,FONT_GRADES,type GradeScale,type LogbookEntry} from '@topomare/rockdb-contracts';
import {t} from './i18n.js';
import './logbook.css';

export const KIND_LABELS={ASCENT:'Ascent',ATTEMPT:'Attempt',BETA_DEMO:'Beta demo'} as const;
export const STYLE_LABELS={ONSIGHT:'Onsight',FLASH:'Flash',REDPOINT:'Redpoint',PINKPOINT:'Pinkpoint',REPEAT:'Repeat',TOPROPE:'Top rope',SEND:'Send'} as const;
export const FEEL_LABELS={SOFT:'Soft',FAIR:'About right',HARD:'Hard'} as const;
export const TAG_LABELS={HEIGHT_DEPENDENT:'Height-dependent',REACHY:'Reachy',CONDITION_DEPENDENT:'Condition-dependent',BETA_DEPENDENT:'Beta-dependent'} as const;
export const VISIBILITY_LABELS={PRIVATE:'Only me',MEMBERS:'Members',PUBLIC:'Public'} as const;
export const VIDEO_STATE_LABELS={UPLOADING:'Uploading',PROCESSING:'Processing',READY:'Ready',FAILED:'Processing failed'} as const;
export const visibilityRank=(v:keyof typeof VISIBILITY_LABELS)=>({PRIVATE:0,MEMBERS:1,PUBLIC:2})[v];

const locale=()=>document.documentElement.lang||undefined;
export const formatDay=(day:string)=>{const d=new Date(day.length===10?day+'T12:00:00Z':day);return Number.isNaN(d.getTime())?day:d.toLocaleDateString(locale(),{year:'numeric',month:'short',day:'numeric'});};
export const today=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};

/** One-line description of an entry: kind/style, grade, tries. */
export function entrySummary(entry:Pick<LogbookEntry,'kind'|'style'|'suggestedGrade'|'attempts'|'highPoint'|'stars'>&Partial<Pick<LogbookEntry,'role'|'completion'|'pitches'>>){
  const parts:string[]=[entry.kind==='ASCENT'&&entry.style?t(STYLE_LABELS[entry.style]):t(KIND_LABELS[entry.kind])];
  if(entry.completion==='PARTIAL')parts.push(t('Partial route'));
  if(entry.role)parts.push(t({LEAD:'Lead',FOLLOW:'Follow',ALTERNATING:'Alternating leads'}[entry.role]));
  if(entry.pitches?.length)parts.push(t('{count} pitches',{count:entry.pitches.length}));
  if(entry.suggestedGrade)parts.push(t('suggests {grade}',{grade:entry.suggestedGrade}));
  if(entry.kind==='ATTEMPT'&&entry.attempts)parts.push(t('{count} tries',{count:entry.attempts}));
  if(entry.kind==='ATTEMPT'&&entry.highPoint)parts.push(t('high point: {point}',{point:entry.highPoint}));
  if(entry.stars)parts.push('★'.repeat(entry.stars));
  return parts.join(' · ');
}

/** Rank-ordered grades of either scale, for histograms and pyramids. */
export function gradeOrder(grade:string,scale?:GradeScale|null){
  const s=scale??((FONT_GRADES as readonly string[]).includes(grade.toUpperCase())?'FONT':'FRENCH');
  return gradeRank(grade,s)??-1;
}

/** Single-series horizontal bars. Every bar carries its value as text, so the bars never stand alone. */
export function CountBars({rows,label,emptyText}:{rows:{key:string;label:ReactNode;count:number}[];label:string;emptyText?:string}){
  const max=Math.max(1,...rows.map(r=>r.count));
  if(!rows.length)return emptyText?<BodyText type="secondary">{emptyText}</BodyText>:null;
  return <table className="logbook-bars" aria-label={label}><tbody>{rows.map(row=><tr key={row.key}>
    <th scope="row">{row.label}</th>
    <td><span className="logbook-bar-track" aria-hidden="true"><span className="logbook-bar" style={{width:`${Math.max(4,row.count/max*100)}%`}}/></span></td>
    <td className="logbook-bar-value">{row.count}</td>
  </tr>)}</tbody></table>;
}

/** Curator actions always carry a reason for the audit record. */
export function useReasonPrompt(){
  const [state,setState]=useState<{title:string;okText:string;danger?:boolean;resolve:(v:string|null)=>void}|null>(null),[value,setValue]=useState('');
  const ask=(title:string,okText:string,danger=false)=>new Promise<string|null>(resolve=>{setValue('');setState({title,okText,danger,resolve});});
  const close=(result:string|null)=>{state?.resolve(result);setState(null);};
  const modal=<ConfirmationDialog open={Boolean(state)} title={state?.title} cancelLabel={t('Cancel')} onDismiss={()=>close(null)} unmountOnClose confirm={{ label: state?.okText, disabled:value.trim().length<3,destructive:Boolean(state?.danger), onPress: ()=>close(value.trim()) }}>
    <label className="logbook-field"><span>{t('Reason')}</span>
      <TextArea aria-label={t('Reason')} value={value} maxLength={500} showCount autoSize={{minRows:2,maxRows:6}} onChange={e=>setValue(e.target.value)} /></label>
    <BodyText type="secondary">{t('At least 3 characters. Kept in the audit record.')}</BodyText>
  </ConfirmationDialog>;
  return {ask,modal};
}
