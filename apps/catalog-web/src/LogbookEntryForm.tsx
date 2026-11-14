import {useEffect,useState} from 'react';
import {Alert,Checkbox,Input,InputNumber,Modal,Segmented,Select,Space,Typography,message} from 'antd';
import {ROPED_ROLES,ASCENT_STYLES,CLIMB_TAGS,GRADE_FEELS,LOGBOOK_VISIBILITIES,LogbookEntryInputSchema,gradeScaleValues,type GradeScale,type LogbookEntry,type LogbookEntryInput} from '@topomare/rockdb-contracts';
import {t} from './i18n.js';
import {FEEL_LABELS,KIND_LABELS,STYLE_LABELS,TAG_LABELS,VISIBILITY_LABELS,today} from './LogbookCommon.js';
import {flushLogbook,logbookQueue} from './logbook-store.js';
import {logbookErrorMessage} from './logbook-api.js';

export type LogbookClimb={id:string;name:string;scale:GradeScale|null;kind?:string;pitchIds?:string[]};
type Kind=LogbookEntryInput['kind'];
type Draft={completion:LogbookEntryInput['completion'];role:LogbookEntryInput['role'];pitches:LogbookEntryInput['pitches'];kind:Kind;style:LogbookEntryInput['style'];climbedOn:string;attempts:number|null;highPoint:string;suggestedGrade:string|null;gradeFeel:LogbookEntryInput['gradeFeel'];
  stars:number|null;comment:string;tags:LogbookEntryInput['tags'];visibility:LogbookEntryInput['visibility'];countPrivateVote:boolean;countPrivateQualityVote:boolean};
const fromEntry=(e:LogbookEntry|undefined,kind:Kind):Draft=>e?{completion:e.completion??'COMPLETE',role:e.role??null,pitches:e.pitches??[],kind:e.kind,style:e.style,climbedOn:e.climbedOn,attempts:e.attempts,highPoint:e.highPoint??'',suggestedGrade:e.suggestedGrade,
  gradeFeel:e.gradeFeel,stars:e.stars,comment:e.comment,tags:e.tags,visibility:e.visibility,countPrivateVote:e.countPrivateVote,countPrivateQualityVote:e.countPrivateQualityVote??false}:
  {completion:'COMPLETE',role:null,pitches:[],kind,style:kind==='ASCENT'?'REDPOINT':null,climbedOn:today(),attempts:null,highPoint:'',suggestedGrade:null,gradeFeel:null,stars:null,comment:'',tags:[],visibility:'MEMBERS',countPrivateVote:false,countPrivateQualityVote:false};
/** Only the fields that belong to the chosen kind are sent, so an attempt can later become an ascent. */
export function draftToInput(climbId:string,d:Draft){
  const ascent=d.kind==='ASCENT',vote=ascent&&d.completion==='COMPLETE';
  return LogbookEntryInputSchema.safeParse({climbId,completion:d.completion,role:d.role,pitches:d.pitches,kind:d.kind,style:ascent?d.style:null,climbedOn:d.climbedOn,attempts:d.kind==='BETA_DEMO'?null:d.attempts,
    highPoint:d.kind==='ATTEMPT'&&d.highPoint.trim()?d.highPoint.trim():null,suggestedGrade:vote?d.suggestedGrade:null,gradeFeel:vote?d.gradeFeel:null,stars:ascent?d.stars:null,
    comment:d.comment,tags:d.tags,visibility:d.visibility,countPrivateVote:vote&&d.visibility==='PRIVATE'&&d.countPrivateVote,
     countPrivateQualityVote:vote&&d.visibility==='PRIVATE'&&d.stars!==null&&d.countPrivateQualityVote});
}

export function LogbookEntryForm({open,onClose,userId,climb,entry,defaultKind='ASCENT',onSaved}:{open:boolean;onClose:()=>void;userId:string;climb:LogbookClimb;
  entry?:LogbookEntry|undefined;defaultKind?:Kind;onSaved?:(id:string)=>void}){
  const [draft,setDraft]=useState<Draft>(()=>fromEntry(entry,defaultKind)),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{if(open){setDraft(fromEntry(entry,defaultKind));setError('');}},[open,entry?.id,entry?.version,defaultKind]);
  const set=(patch:Partial<Draft>)=>setDraft(d=>({...d,...patch}));
  const grades=climb.scale?gradeScaleValues(climb.scale):[];
  const save=async()=>{
    const parsed=draftToInput(climb.id,draft);
    if(!parsed.success){setError(parsed.error.issues.map(i=>i.message).join(' · '));return;}
    setBusy(true);setError('');
    const id=entry?.id??crypto.randomUUID(),queue=logbookQueue(userId);
    queue.enqueuePut(id,parsed.data,entry?.version??0,climb.name);
    try{await flushLogbook(userId);}catch{/* kept in the queue */}
    setBusy(false);
    const pending=queue.pending(id);
    // Rejected while the form is still open: the draft stays here, so nothing waits in the queue.
    if(pending?.error){queue.discard(id);setError(logbookErrorMessage(new Error(pending.error)));return;}
    if(pending)void message.info(t('Saved on this device. It will sync when you are back online.'));
    else void message.success(t('Saved to your logbook.'));
    onSaved?.(id);onClose();
  };
  const field=(label:string,control:React.ReactNode)=><label className="logbook-field"><span>{label}</span>{control}</label>;
  return <Modal open={open} onCancel={onClose} onOk={()=>void save()} confirmLoading={busy} okText={t('Save')} cancelText={t('Cancel')} destroyOnHidden
    title={`${entry?t('Edit logbook entry'):draft.kind==='ATTEMPT'?t('Log attempt'):draft.kind==='BETA_DEMO'?t('Log beta demo'):t('Log ascent')} · ${climb.name}`}>
    <Space direction="vertical" style={{width:'100%'}}>
      <Segmented block aria-label={t('Entry type')} value={draft.kind} onChange={v=>set({kind:v as Kind,style:v==='ASCENT'?draft.style??'REDPOINT':draft.style})}
        options={(['ASCENT','ATTEMPT','BETA_DEMO'] as const).map(value=>({value,label:t(KIND_LABELS[value])}))}/>
      {field(t('Date'),<Input type="date" aria-label={t('Date')} value={draft.climbedOn} max={today()} onChange={e=>set({climbedOn:e.target.value})}/>)}
      {climb.kind==='ROUTE'||climb.kind==='PITCH'||climb.scale==='FRENCH'?<>
        {field(t('Completion'),<Segmented aria-label={t('Completion')} value={draft.completion} onChange={completion=>set({completion:completion as Draft['completion']})}
          options={[{value:'COMPLETE',label:t('Complete')},{value:'PARTIAL',label:t('Partial route')}]}/>)}
        {field(t('Role'),<Select allowClear aria-label={t('Role')} value={draft.role} onChange={role=>set({role:role??null})}
          options={ROPED_ROLES.map(value=>({value,label:t(value==='LEAD'?'Lead':value==='FOLLOW'?'Follow':'Alternating leads')}))}/>)}
        {climb.pitchIds?.length?<fieldset style={{border:0,padding:0}}><legend>{t('Pitch details (optional)')}</legend>{climb.pitchIds.map((pitchId,index)=>{
          const logged=draft.pitches.find(p=>p.pitchId===pitchId);
          return <Space key={pitchId} wrap style={{display:'flex',marginBottom:8}}>
            <Checkbox checked={Boolean(logged)} onChange={e=>set({pitches:e.target.checked?[...draft.pitches,{pitchId,role:'LEAD',completed:true,style:null}]:draft.pitches.filter(p=>p.pitchId!==pitchId)})}>{t('Pitch')} {index+1}</Checkbox>
            {logged?<><Select aria-label={`${t('Pitch')} ${index+1} ${t('Role')}`} value={logged.role} options={[{value:'LEAD',label:t('Lead')},{value:'FOLLOW',label:t('Follow')}]}
              onChange={role=>set({pitches:draft.pitches.map(p=>p.pitchId===pitchId?{...p,role}:p)})}/>
              <Checkbox checked={logged.completed} onChange={e=>set({pitches:draft.pitches.map(p=>p.pitchId===pitchId?{...p,completed:e.target.checked}:p)})}>{t('Completed')}</Checkbox></>:null}
          </Space>;})}</fieldset>:null}
      </>:null}
      {draft.kind==='ASCENT'?<>
        {field(t('Style'),<Select aria-label={t('Style')} value={draft.style} onChange={style=>set({style})} options={ASCENT_STYLES.map(value=>({value,label:t(STYLE_LABELS[value])}))}/>)}
        {draft.completion==='COMPLETE'?field(t('Suggested grade'),climb.scale?<Select allowClear aria-label={t('Suggested grade')} placeholder={t('No grade vote')} value={draft.suggestedGrade} showSearch
          onChange={v=>set({suggestedGrade:v??null})} options={grades.map(value=>({value,label:value}))}/>:<Typography.Text type="secondary">{t('This climb has no grade scale for votes.')}</Typography.Text>):null}
        {draft.completion==='COMPLETE'?field(t('How did the grade feel?'),<Segmented aria-label={t('How did the grade feel?')} value={draft.gradeFeel??'NONE'} onChange={v=>set({gradeFeel:v==='NONE'?null:v as Draft['gradeFeel']})}
          options={[{value:'NONE',label:t('Not rated')},...GRADE_FEELS.map(value=>({value,label:t(FEEL_LABELS[value])}))]}/>):null}
        {field(t('Climb quality'),<Segmented aria-label={t('Climb quality')} value={draft.stars??'UNRATED'} onChange={v=>set({stars:v==='UNRATED'?null:Number(v)})}
          options={[{value:'UNRATED',label:t('Not rated')},...[0,1,2,3].map(value=>({value,label:value?'★'.repeat(value):t('0 stars')}))]}/>)}
        <Typography.Text type="secondary">{t('Rate the climb itself. Unrated repeats keep your earlier rating; clearing an existing rating withdraws it.')}</Typography.Text>
      </>:null}
      {draft.kind!=='BETA_DEMO'?field(draft.kind==='ASCENT'?t('Number of tries (optional)'):t('Number of tries'),
        <InputNumber aria-label={t('Number of tries')} min={1} max={999} value={draft.attempts} onChange={v=>set({attempts:typeof v==='number'?v:null})} style={{width:'100%'}}/>):null}
      {draft.kind==='ATTEMPT'?field(t('High point'),<Input aria-label={t('High point')} maxLength={200} value={draft.highPoint} placeholder={t('e.g. last move, the lip')} onChange={e=>set({highPoint:e.target.value})}/>):null}
      {field(t('Notes'),<Input.TextArea aria-label={t('Notes')} maxLength={2000} showCount autoSize={{minRows:2,maxRows:8}} value={draft.comment} onChange={e=>set({comment:e.target.value})}/>)}
      <fieldset className="logbook-field" style={{border:0,padding:0,margin:0}}><legend style={{fontWeight:500,fontSize:'inherit',marginBottom:4}}>{t('Tags')}</legend>
        <Checkbox.Group value={draft.tags} onChange={v=>set({tags:v as Draft['tags']})} options={CLIMB_TAGS.map(value=>({value,label:t(TAG_LABELS[value])}))}/></fieldset>
      {field(t('Who can see this'),<Select aria-label={t('Who can see this')} value={draft.visibility} onChange={visibility=>set({visibility})}
        options={LOGBOOK_VISIBILITIES.map(value=>({value,label:t(VISIBILITY_LABELS[value])}))}/>)}
      {draft.kind==='ASCENT'&&draft.completion==='COMPLETE'&&draft.visibility==='PRIVATE'?<Checkbox checked={draft.countPrivateVote} onChange={e=>set({countPrivateVote:e.target.checked})}>{t('Count my grade vote anonymously')}</Checkbox>:null}
      {draft.kind==='ASCENT'&&draft.completion==='COMPLETE'&&draft.visibility==='PRIVATE'&&draft.stars!==null?<Checkbox checked={draft.countPrivateQualityVote} onChange={e=>set({countPrivateQualityVote:e.target.checked})}>{t('Count my quality rating anonymously')}</Checkbox>:null}
      {entry&&entry.visibility!==draft.visibility&&entry.videos.length?<Alert type="info" showIcon message={t('Lowering visibility also lowers the visibility of this entry’s videos.')}/>:null}
      {error?<Alert type="error" showIcon message={error}/>:null}
    </Space>
  </Modal>;
}
