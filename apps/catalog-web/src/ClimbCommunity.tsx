import {UnverifiedTag,fieldVerification,unverifiedAccessibleName} from '@topomare/rockexplorer';
import {VerificationSchema} from '@topomare/rockexplorer/climbing/unverified';
import {ResolvedRatingsSchema} from '@topomare/rockexplorer/climbing/ratings';
import {useEffect,useMemo,useState} from 'react';
import {Alert,Button,Collapse,Divider,Input,List,Modal,Popconfirm,Select,Space,Tag,Typography,message} from 'antd';
import {Ban,CheckCircle2,Lock,LockOpen,Pencil,RotateCcw,Trash2,Video} from 'lucide-react';
import {gradeScaleOf,gradeScaleValues,type ClimbCommunity,type CommunityGrade,type ExplorerItemV1,type GradeScale,type LogbookEntry} from '@topomare/rockdb-contracts';
import {t} from './i18n.js';
import {logbookApi,logbookErrorMessage,videoPosterUrl,videoStreamUrl} from './logbook-api.js';
import {CountBars,FEEL_LABELS,TAG_LABELS,entrySummary,formatDay,gradeOrder,today,useReasonPrompt} from './LogbookCommon.js';
import {LogbookEntryForm,type LogbookClimb} from './LogbookEntryForm.js';
import {VideoCard,VideoUploadButton} from './EntryVideos.js';
import {flushLogbook,logbookQueue,onLogbookSynced,useLogbookQueue,useMyEntries} from './logbook-store.js';
import {mergeQueued,type DisplayEntry} from './logbook-queue.js';

export const isClimb=(item:ExplorerItemV1|null|undefined):item is ExplorerItemV1&{kind:'PROBLEM'|'ROUTE'|'PITCH'}=>Boolean(item&&['PROBLEM','ROUTE','PITCH'].includes(item.kind));
export const climbOf=(item:ExplorerItemV1):LogbookClimb=>({id:item.id,name:item.name,scale:gradeScaleOf(item.details.gradeSystem,item.kind),kind:item.kind,pitchIds:(item.details.route as {pitchIds?:string[]}|undefined)?.pitchIds??[]});

export function useClimbCommunity(item:ExplorerItemV1|null,offline:boolean){
  const [data,setData]=useState<{id:string;value:ClimbCommunity}|null>(null),[error,setError]=useState(''),[tick,setTick]=useState(0);
  const id=isClimb(item)&&!offline?item.id:null;
  useEffect(()=>onLogbookSynced(()=>setTick(n=>n+1)),[]);
  useEffect(()=>{if(!id)return;const controller=new AbortController();setError('');
    logbookApi.community(id,controller.signal).then(value=>{if(!controller.signal.aborted)setData({id,value});}).catch(e=>{if(!controller.signal.aborted)setError(logbookErrorMessage(e));});
    return ()=>controller.abort();},[id,tick]);
  return {data:data&&data.id===id?data.value:null,error:id?error:'',reload:()=>setTick(n=>n+1)};
}

/** List badges use the same owner-resolved ratings as the shared detail view. */
export function gradeFacts(item:ExplorerItemV1,grade?:CommunityGrade|null){
  const d=item.details,str=(v:unknown)=>typeof v==='string'&&v.trim()?v.trim():null;
  const ratings=ResolvedRatingsSchema.safeParse(d.ratings).data,g=ratings?.grade;
  const displayed=g?.value?.value??str(d.gradeValue)??str(d.grade);
  const source=g?.status??(d.gradeSource==='CONSENSUS'||d.gradeSource==='PROVISIONAL'?d.gradeSource:displayed?'SOURCE':'NONE');
  const official=g?.baseline?.value??grade?.official??str(d.officialGradeValue);
  const votes=g?.voters??grade?.voteCount??(typeof d.communityVotes==='number'?d.communityVotes:0);
  const gradeMark=fieldVerification({verification:(item.view?item.view.record.verification:VerificationSchema.safeParse(d.verification).data)},'grade');
  return {displayed,source,official,votes,gradeMark};
}
export function gradeText(f:ReturnType<typeof gradeFacts>){
  const votes=f.votes===1?t('1 vote'):t('{count} votes',{count:f.votes});
  if(f.source==='CONSENSUS')return `${f.displayed} ${t('community')} (${votes})${f.official?` · ${t('Starting/source grade')} ${f.official}`:''}`;
  if(f.source==='PROVISIONAL')return `${f.displayed??'?'} ${t('Provisional community grade')}${f.official&&f.official!==f.displayed?` · ${t('Starting/source grade')} ${f.official}`:''}`;
  if(!f.displayed)return f.votes?`${t('No current grade')} · ${votes}`:t('No grade recorded');
  return `${f.displayed} ${t(f.source==='CREATION'?'Starting grade':'Source')}${f.votes?` · ${votes}`:''}`;
}
/** Compact marker for problem lists, only when the shown grade is not the guidebook's. */
export function GradeSourceTag({item}:{item:ExplorerItemV1}){
  const f=gradeFacts(item);
  if(f.source==='CONSENSUS')return <><Tag title={unverifiedAccessibleName(gradeText(f),visibleGradeMark(f),t)}>{t('community')} · {f.votes}{f.official&&f.official!==f.displayed?` · ${t('Starting/source grade')} ${f.official}`:''}</Tag>{f.official&&f.official!==f.displayed?<UnverifiedTag entry={f.gradeMark} subject={t('Starting/source grade')}/>:null}</>;
  if(f.source==='PROVISIONAL')return <Tag title={unverifiedAccessibleName(gradeText(f),visibleGradeMark(f),t)}>{t('Provisional community grade')}</Tag>;
  return null;
}

export function visibleGradeMark(f:ReturnType<typeof gradeFacts>){
  return f.source==='CONSENSUS'?(f.official?f.gradeMark:undefined):f.source==='PROVISIONAL'?(f.official&&f.official!==f.displayed?f.gradeMark:undefined):f.displayed?f.gradeMark:undefined;
}
export function GradeSummary({item,community,onChanged}:{item:ExplorerItemV1;community:ClimbCommunity|null;onChanged:()=>void}){
  const [open,setOpen]=useState(false),facts=gradeFacts(item,community?.grade);
  return <section aria-label={t('Grade')}>
    <Typography.Text type="secondary">{t('Grade')}</Typography.Text><br/>
    <Button type="link" className="logbook-grade-line" aria-haspopup="dialog" onClick={()=>setOpen(true)}><Typography.Text strong>{gradeText(facts)}</Typography.Text></Button><UnverifiedTag entry={visibleGradeMark(facts)} subject={t(facts.source==='CONSENSUS'||facts.source==='PROVISIONAL'?'Starting/source grade':'Grade')}/>
    {open?<GradeDetails item={item} community={community} onClose={()=>setOpen(false)} onChanged={onChanged}/>:null}
  </section>;
}

function GradeDetails({item,community,onClose,onChanged}:{item:ExplorerItemV1;community:ClimbCommunity|null;onClose:()=>void;onChanged:()=>void}){
  const grade=community?.grade,scale=(grade?.scale??gradeScaleOf(item.details.gradeSystem,item.kind)) as GradeScale|null;
  const distribution=grade?.distribution?Object.entries(grade.distribution).sort((a,b)=>gradeOrder(b[0],scale)-gradeOrder(a[0],scale)):[];
  return <Modal open title={`${t('Grade')} · ${item.name}`} onCancel={onClose} footer={<Button onClick={onClose}>{t('Close')}</Button>}>
    <Space direction="vertical" style={{width:'100%'}}>
      <Typography.Text strong>{gradeText(gradeFacts(item,grade))}</Typography.Text><UnverifiedTag entry={visibleGradeMark(gradeFacts(item,grade))} subject={t('Source grade')}/>
      {!community?<Alert type="info" message={t('Community votes appear when you are connected.')}/>:<>
        <Typography.Text type="secondary">{t('One current vote per person and field. Consensus requires five completed-ascent voters.')}</Typography.Text>
        {grade?.feel?<><Typography.Title level={5}>{t('How it felt')}</Typography.Title>
          <CountBars label={t('How it felt')} rows={(['SOFT','FAIR','HARD'] as const).map(key=>({key,label:t(FEEL_LABELS[key]),count:grade.feel?.[key]??0}))}/></>:null}
        {grade&&Object.keys(grade.tags).length?<><Typography.Title level={5}>{t('Climbers noted')}</Typography.Title>
          <Space wrap>{Object.entries(grade.tags).map(([key,count])=><Tag key={key}>{t(TAG_LABELS[key as keyof typeof TAG_LABELS]??key)} · {count}</Tag>)}</Space></>:null}

      </>}
    </Space>
  </Modal>;
}


export function ClimbCommunitySection({item,community,communityError,user,offline,onChanged}:{item:ExplorerItemV1;community:ClimbCommunity|null;communityError:string;
  user:{id:string;displayName:string};offline:boolean;onChanged:()=>void}){
  const climb=useMemo(()=>climbOf(item),[item.id,item.details.gradeSystem]);
  const [refresh,setRefresh]=useState(0),mine=useMyEntries(user.id,item.id,refresh),ops=useLogbookQueue(user.id);
  const [form,setForm]=useState<{entry?:LogbookEntry;kind:'ASCENT'|'ATTEMPT'}|null>(null);
  const {ask,modal}=useReasonPrompt();
  const changed=()=>{setRefresh(n=>n+1);onChanged();};
  const own=mergeQueued(mine.entries.filter(e=>e.climbId===item.id||e.climbRef===item.id),ops,user,item.id);
  const all=[...(community?.ascents??[]),...(community?.attempts??[])];
  const official=community?.officialBeta,officialEntry=official?all.find(e=>e.id===official.entryId):undefined;
  const ascentVideos=(community?.ascents??[]).flatMap(e=>e.videos.filter(v=>v.state==='READY').map(v=>({v,e})));
  const attempts=community?.attempts??[];
  const curate=Boolean(community?.canCurate);
  const run=async(work:()=>Promise<unknown>,done:string)=>{try{await work();void message.success(done);changed();}catch(e){void message.error(logbookErrorMessage(e));}};
  return <section className="logbook-section" aria-label={t('Logbook and beta')}>
    <Typography.Title level={5}>{t('Logbook and beta')}</Typography.Title>
    <Space wrap>
      <Button type="primary" icon={<CheckCircle2 size={16}/>} onClick={()=>setForm({kind:'ASCENT'})}>{t('Log ascent')}</Button>
      <Button onClick={()=>setForm({kind:'ATTEMPT'})}>{t('Log attempt')}</Button>
    </Space>
    {offline?<Alert type="info" showIcon message={t('Offline: you can still log ascents and attempts. Videos, community grades and other climbers’ ascents appear when you are connected.')}/>:null}
    {own.length?<List size="small" header={<Typography.Text strong>{t('Your entries')}</Typography.Text>} dataSource={own} renderItem={entry=><OwnEntry key={entry.id} entry={entry} climbId={item.id}
      offline={offline} ask={ask} onEdit={()=>setForm({entry,kind:entry.kind==='ATTEMPT'?'ATTEMPT':'ASCENT'})} onChanged={changed}
      onDelete={()=>{logbookQueue(user.id).enqueueDelete(entry.id,item.id,item.name);void flushLogbook(user.id).catch(()=>undefined).finally(changed);}}/>}/>:null}
    {communityError&&!offline?<Alert type="warning" message={communityError} action={<Button onClick={onChanged}>{t('Retry')}</Button>}/>:null}
    {official?<div className="logbook-official" aria-label={t('RockDB beta')}>
      <Space wrap><Tag color="gold" className="logbook-official-badge">{t('RockDB beta')}</Tag>
        <Typography.Text type="secondary">{t('Chosen by {name}, {date}',{name:official.selectedBy,date:formatDay(official.selectedAt)})}</Typography.Text></Space>
      <video controls preload="metadata" playsInline poster={videoPosterUrl(official.videoId)} src={videoStreamUrl(official.videoId)} style={{width:'100%',borderRadius:6,background:'#000'}} aria-label={`${t('RockDB beta')} · ${official.climber}`}/>
      <Typography.Text>{official.climber}{officialEntry?` · ${formatDay(officialEntry.climbedOn)} · ${entrySummary(officialEntry)}`:''}</Typography.Text>
      {official.reason?<Typography.Text type="secondary">{official.reason}</Typography.Text>:null}
      {curate?<Space wrap><Typography.Text type="secondary">{t('To replace it, choose “Make official beta” on another video.')}</Typography.Text>
        <Button size="small" danger onClick={async()=>{const reason=await ask(t('Clear official beta'),t('Clear'),true);if(reason)await run(()=>logbookApi.selectOfficial(item.id,null,reason),t('Official beta cleared.'));}}>{t('Clear')}</Button></Space>:null}
    </div>:null}
    {community?<>
      <Typography.Text strong>{t('Ascent videos')}</Typography.Text>
      {ascentVideos.length?<div className="logbook-video-grid">{ascentVideos.map(({v,e})=><VideoCard key={v.id} video={v} entry={e} climbId={item.id} canCurate={curate} ask={ask} onChanged={changed}/>)}</div>:
        <Typography.Text type="secondary">{t('No ascent videos yet.')}</Typography.Text>}
      <Collapse items={[{key:'attempts',label:`${t('Attempts')} (${attempts.length})`,children:attempts.length?<Space direction="vertical" style={{width:'100%'}}>
        {attempts.map(e=><div key={e.id}><Typography.Text strong>{e.owner.displayName}</Typography.Text> · <Typography.Text type="secondary">{formatDay(e.climbedOn)} · {entrySummary(e)}</Typography.Text>
          {e.comment?<Typography.Paragraph style={{margin:0,whiteSpace:'pre-wrap'}}>{e.comment}</Typography.Paragraph>:null}
          {e.videos.some(v=>v.state==='READY')?<div className="logbook-video-grid">{e.videos.filter(v=>v.state==='READY').map(v=><VideoCard key={v.id} video={v} entry={e} climbId={item.id} canCurate={curate} ask={ask} onChanged={changed} showClimber={false}/>)}</div>:null}
        </div>)}</Space>:<Typography.Text type="secondary">{t('No shared attempts yet.')}</Typography.Text>}]}/>
      <List size="small" header={<Typography.Text strong>{community.ascentCount===1?t('1 climber has logged an ascent'):t('{count} climbers have logged an ascent',{count:community.ascentCount})}</Typography.Text>}
        dataSource={community.ascents} locale={{emptyText:t('No ascents logged yet.')}} renderItem={e=><List.Item key={e.id} className="logbook-entry">
          <Space wrap size={4}>{e.videos.some(v=>v.state==='READY')?<Video size={14} aria-label={t('Has video')}/>:null}
            <Typography.Text strong>{e.owner.displayName}</Typography.Text><Typography.Text type="secondary">{formatDay(e.climbedOn)} · {entrySummary(e)}</Typography.Text>
            {e.voteIgnored?<Tag>{t('Vote ignored')}</Tag>:null}</Space>
        {curate&&!e.mine?<div><Button key="vote" size="small" icon={<Ban size={14}/>} onClick={async()=>{const reason=await ask(e.voteIgnored?t('Count vote again'):t('Ignore vote'),e.voteIgnored?t('Count vote again'):t('Ignore vote'),!e.voteIgnored);
            if(reason)await run(()=>logbookApi.ignoreVote(e.id,!e.voteIgnored,reason),t('Vote updated.'));}}>{e.voteIgnored?t('Count vote again'):t('Ignore vote')}</Button></div>:null}
        </List.Item>}/>
    </>:null}
    {form?<LogbookEntryForm open userId={user.id} climb={climb} entry={form.entry} defaultKind={form.kind} onClose={()=>setForm(null)} onSaved={changed}/>:null}
    {modal}
  </section>;
}

function OwnEntry({entry,climbId,offline,ask,onEdit,onDelete,onChanged}:{entry:DisplayEntry;climbId:string;offline:boolean;ask:(title:string,okText:string,danger?:boolean)=>Promise<string|null>;
  onEdit:()=>void;onDelete:()=>void;onChanged:()=>void}){
  // Actions sit under the content and wrap: beside it they squeeze the text in the narrow details panel.
  const actions=[<Button key="edit" size="small" icon={<Pencil size={14}/>} aria-label={t('Edit entry')} onClick={onEdit}>{t('Edit')}</Button>,
    <Popconfirm key="delete" title={t('Delete this entry and its videos?')} okText={t('Delete')} cancelText={t('Cancel')} onConfirm={onDelete}>
      <Button size="small" danger icon={<Trash2 size={14}/>} aria-label={t('Delete entry')}>{t('Delete')}</Button></Popconfirm>,
    ...(offline?[]:[<VideoUploadButton key="video" entry={entry} pending={Boolean(entry.pending)} onUploaded={onChanged}/>])];
  return <List.Item className="logbook-entry">
    <Space direction="vertical" size={4} style={{width:'100%'}}>
      <Space wrap size={4}><Typography.Text>{formatDay(entry.climbedOn)} · {entrySummary(entry)}</Typography.Text>
        {entry.pending?<Tag color={entry.pending.error?'red':'orange'}>{entry.pending.error?t('Not synced'):t('Waiting to sync')}</Tag>:null}
        {entry.voteIgnored?<Tag>{t('Vote ignored by RockDB')}</Tag>:null}</Space>
      {entry.comment?<Typography.Text type="secondary" style={{whiteSpace:'pre-wrap'}}>{entry.comment}</Typography.Text>:null}
      {entry.videos.length?<div className="logbook-video-grid">{entry.videos.map(v=><VideoCard key={v.id} video={v} entry={entry} climbId={climbId} canCurate={false} ask={ask} onChanged={onChanged} showClimber={false}/>)}</div>:null}
      <Space wrap size={4}>{actions}</Space>
    </Space>
  </List.Item>;
}
