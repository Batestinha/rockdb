import {fieldVerification} from '@topomare/rockexplorer';
import {VerificationSchema} from '@topomare/rockexplorer/climbing/unverified';
import {useEffect,useMemo,useState} from 'react';
import {Alert,Button,Drawer,Empty,Popconfirm,Segmented,Space,Tag,Typography,message} from 'antd';
import {Pencil,RefreshCw,Trash2,Video} from 'lucide-react';
import {ExplorerItemV1Schema,FONT_GRADES,gradeScaleOf,type ExplorerItemV1,type GradeScale} from '@topomare/rockdb-contracts';
import {catalogRequest} from './catalog-request.js';
import {t} from './i18n.js';
import {CountBars,KIND_LABELS,STYLE_LABELS,entrySummary,formatDay,gradeOrder} from './LogbookCommon.js';
import {LogbookEntryForm,type LogbookClimb} from './LogbookEntryForm.js';
import {VideoUploadButton} from './EntryVideos.js';
import {flushLogbook,logbookQueue,useLogbookQueue,useMyEntries} from './logbook-store.js';
import {mergeQueued,type DisplayEntry} from './logbook-queue.js';
import {logbookErrorMessage} from './logbook-api.js';

type Filter='ALL'|'ASCENT'|'ATTEMPT'|'BETA_DEMO';
const climbDetails=new Map<string,ExplorerItemV1|null>();
/** Climb grades for the pyramid: entries record the climber's own vote, the climb carries its displayed grade. */
function useClimbDetails(ids:string[],enabled:boolean){
  const [,setTick]=useState(0),key=ids.join('|');
  useEffect(()=>{if(!enabled)return;let stopped=false;
    const missing=ids.filter(id=>!climbDetails.has(id)).slice(0,200);
    const work=async()=>{while(missing.length&&!stopped){const id=missing.shift()!;
      try{climbDetails.set(id,ExplorerItemV1Schema.parse(await catalogRequest('/v1/explorer/detail?'+new URLSearchParams({id}))));}catch{climbDetails.set(id,null);}}};
    void Promise.all([work(),work(),work(),work()]).then(()=>{if(!stopped)setTick(n=>n+1);});
    return ()=>{stopped=true;};},[key,enabled]);
  return climbDetails;
}
const guessScale=(grade:string|null):GradeScale|null=>grade?((FONT_GRADES as readonly string[]).includes(grade.toUpperCase())?'FONT':'FRENCH'):null;

export function Logbook({open,onClose,user,offline,onSelect}:{open:boolean;onClose:()=>void;user:{id:string;displayName:string};offline:boolean;onSelect:(climbId:string)=>void}){
  const [refresh,setRefresh]=useState(0),[filter,setFilter]=useState<Filter>('ALL'),[days,setDays]=useState(30),[editing,setEditing]=useState<{entry:DisplayEntry;climb:LogbookClimb}|null>(null);
  const mine=useMyEntries(user.id,undefined,refresh),ops=useLogbookQueue(user.id);
  const entries=useMemo(()=>mergeQueued(mine.entries,ops,user),[mine.entries,ops,user.id]);
  const ascentIds=useMemo(()=>[...new Set(entries.filter(e=>e.kind==='ASCENT'&&e.completion==='COMPLETE'&&e.climbListed&&!e.pending&&!e.climbGrade).map(e=>e.climbId))],[entries]);
  const details=useClimbDetails(ascentIds,open&&!offline);
  const byClimb=useMemo(()=>{const map=new Map<string,DisplayEntry[]>();for(const e of entries)map.set(e.climbRef,[...(map.get(e.climbRef)??[]),e]);return map;},[entries]);
  const pyramid=useMemo(()=>{
    const best=new Map<string,string>();
    for(const e of entries){if(e.kind!=='ASCENT'||e.completion==='PARTIAL'||best.has(e.climbRef))continue;
      const d=details.get(e.climbId),shown=e.climbGrade?e.climbGrade:d&&typeof d.details.gradeValue==='string'?d.details.gradeValue:d&&typeof d.details.grade==='string'?d.details.grade:null;
      const sourceMark=d&&fieldVerification({verification:(d.view?d.view.record.verification:VerificationSchema.safeParse(d.details.verification).data)},'grade');
      // Aggregate has no place to attach a source uncertainty reason; personal vote stays independent.
      const grade=(sourceMark?null:shown)??e.suggestedGrade;if(grade)best.set(e.climbRef,grade);}
    const counts=new Map<string,number>();for(const g of best.values())counts.set(g,(counts.get(g)??0)+1);
    return [...counts].sort((a,b)=>gradeOrder(b[0])-gradeOrder(a[0])).map(([key,count])=>({key,label:key,count}));
  },[entries,details.size]);
  const shown=entries.filter(e=>filter==='ALL'||e.kind===filter);
  const groups=useMemo(()=>{const map=new Map<string,DisplayEntry[]>();for(const e of shown)map.set(e.climbedOn,[...(map.get(e.climbedOn)??[]),e]);return [...map];},[shown]);
  const waiting=ops.filter(o=>!o.error).length,failed=ops.filter(o=>o.error);
  const sync=async()=>{const r=await flushLogbook(user.id).catch(()=>null);if(r&&r.remaining===0)void message.success(t('Logbook synced.'));else if(r?.stoppedOffline)void message.info(t('Still offline. Entries will sync when you are connected.'));setRefresh(n=>n+1);};
  const scaleFor=(e:DisplayEntry)=>{if(e.climbGradeScale)return e.climbGradeScale;const d=details.get(e.climbId);return d?gradeScaleOf(d.details.gradeSystem,d.kind):guessScale(e.suggestedGrade)??'FONT';};
  return <Drawer title={t('Logbook')} open={open} onClose={onClose} width={560}>
    <Space direction="vertical" style={{width:'100%'}} size="middle">
      {waiting?<Alert type="warning" showIcon message={waiting===1?t('1 entry waiting to sync'):t('{count} entries waiting to sync',{count:waiting})}
        action={<Button size="small" icon={<RefreshCw size={14}/>} onClick={()=>void sync()}>{t('Sync now')}</Button>}/>:null}
      {failed.map(op=><Alert key={op.id} type="error" showIcon message={`${op.climbName}: ${logbookErrorMessage(new Error(op.error))}`} action={<Space direction="vertical">
        {op.op==='PUT'&&op.conflict?<Button size="small" onClick={()=>void logbookQueue(user.id).keepMine(op.id).catch(e=>message.error(logbookErrorMessage(e))).finally(()=>setRefresh(n=>n+1))}>{t('Keep my version')}</Button>:null}
        <Button size="small" danger onClick={()=>logbookQueue(user.id).discard(op.id)}>{t('Discard my change')}</Button></Space>}/>)}
      {mine.error&&!offline?<Alert type="warning" message={t('Your logbook could not be refreshed. Showing what this device last saw.')} action={<Button size="small" onClick={()=>setRefresh(n=>n+1)}>{t('Retry')}</Button>}/>:null}
      {offline?<Alert type="info" message={t('Offline · showing what this device last saw.')}/>:null}
      <section aria-label={t('Grade pyramid')}><Typography.Title level={5}>{t('Grade pyramid')}</Typography.Title>
        <Typography.Text type="secondary">{t('Climbs you have sent, once each, by their shown grade.')}</Typography.Text>
        <CountBars label={t('Grade pyramid')} rows={pyramid} emptyText={t('Log an ascent to start your pyramid.')}/></section>
      <Segmented aria-label={t('Entry type')} value={filter} onChange={v=>setFilter(v as Filter)}
        options={[{value:'ALL',label:t('All')},{value:'ASCENT',label:t('Ascents')},{value:'ATTEMPT',label:t('Attempts')},{value:'BETA_DEMO',label:t(KIND_LABELS.BETA_DEMO)}]}/>
      {!groups.length?<Empty description={mine.loading?t('Loading…'):t('No logbook entries yet. Open a problem and choose “Log ascent”.')}/>:null}
      {groups.slice(0,days).map(([day,list])=><section key={day} aria-label={formatDay(day)}>
        <Typography.Title level={5} className="logbook-day">{formatDay(day)}</Typography.Title>
        <Space direction="vertical" style={{width:'100%'}}>{list.map(e=>{
          const story=(byClimb.get(e.climbRef)??[]).slice().reverse();
          return <div key={e.id} style={{display:'grid',gap:4}}>
            <Space wrap size={4}>
              <Button type="link" style={{padding:0,height:'auto'}} disabled={!e.climbListed} onClick={()=>{onSelect(e.climbId);onClose();}}>{e.climbName}</Button>
              {e.climbPath.length?<Typography.Text type="secondary">{e.climbPath.join(' › ')}</Typography.Text>:null}
              {!e.climbListed?<Tag>{t('climb no longer listed')}</Tag>:null}
              {e.pending?<Tag color={e.pending.error?'red':'orange'}>{e.pending.error?t('Not synced'):t('Waiting to sync')}</Tag>:null}
              {e.videos.length?<Video size={14} aria-label={t('Has video')}/>:null}
            </Space>
            <Typography.Text>{entrySummary(e)}</Typography.Text>
            {e.comment?<Typography.Text type="secondary" style={{whiteSpace:'pre-wrap'}}>{e.comment}</Typography.Text>:null}
            {story.length>1?<Typography.Text type="secondary" className="logbook-story">{t('Your story on this climb')}: {story.map(s=>`${s.id===e.id?'▸ ':''}${formatDay(s.climbedOn)} ${s.kind==='ASCENT'&&s.style?t(STYLE_LABELS[s.style]):t(KIND_LABELS[s.kind])}`).join(' → ')}</Typography.Text>:null}
            <Space wrap size={4}>
              <Button size="small" icon={<Pencil size={14}/>} disabled={!e.climbListed} aria-label={`${t('Edit entry')} · ${e.climbName}`} onClick={()=>setEditing({entry:e,climb:{id:e.climbId,name:e.climbName,scale:scaleFor(e)}})}>{t('Edit')}</Button>
              <Popconfirm title={t('Delete this entry and its videos?')} okText={t('Delete')} cancelText={t('Cancel')}
                onConfirm={()=>{logbookQueue(user.id).enqueueDelete(e.id,e.climbId,e.climbName);void sync();}}>
                <Button size="small" danger icon={<Trash2 size={14}/>} aria-label={`${t('Delete entry')} · ${e.climbName}`}>{t('Delete')}</Button></Popconfirm>
              {!offline?<VideoUploadButton entry={e} pending={Boolean(e.pending)} onUploaded={()=>setRefresh(n=>n+1)}/>:null}
            </Space>
          </div>;})}</Space>
      </section>)}
      {groups.length>days?<Button onClick={()=>setDays(n=>n+30)}>{t('Show older entries')}</Button>:null}
    </Space>
    {editing?<LogbookEntryForm open userId={user.id} climb={editing.climb} entry={editing.entry} onClose={()=>setEditing(null)} onSaved={()=>setRefresh(n=>n+1)}/>:null}
  </Drawer>;
}
