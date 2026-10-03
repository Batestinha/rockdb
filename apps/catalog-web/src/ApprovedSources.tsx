import { t } from "./i18n.js";
import { getPreferences } from "./workspace-preferences.js";
import { useWorkspacePreferences } from "./use-workspace-preferences.js";
import {useEffect,useState} from 'react';
import {Alert,Button,Card,Checkbox,Input,List,Select,Space,Table,Tag,Typography} from 'antd';
import {ApprovedSourceDeliveryPageSchema,ApprovedSourceDeliveryDetailSchema,type ApprovedFactsEnvelope} from '@topomare/rockdb-contracts';
import {catalogRequest} from './catalog-request.js';
import {loadProposalReviewPage} from './proposal-review-api.js';

type Page=ReturnType<typeof ApprovedSourceDeliveryPageSchema.parse>;
type Detail=ReturnType<typeof ApprovedSourceDeliveryDetailSchema.parse>;
function Value({value}:{value:unknown}){
  useWorkspacePreferences();
  if(value===null)return <Typography.Text type="secondary">{t("None")}</Typography.Text>;
  if(Array.isArray(value))return <Space direction="vertical">{value.map((item,i)=><Value key={i} value={item}/>)}</Space>;
  if(typeof value==='object')return <Space direction="vertical">{Object.entries(value).map(([key,item])=><span key={key}><strong>{key}: </strong><Value value={item}/></span>)}</Space>;
  return <>{typeof value==='boolean'?(value?'Yes':'No'):String(value)}</>;
}
export function ApprovedSources({onProposal}:{onProposal:(id:string)=>void}){
  useWorkspacePreferences();
  const [query,setQuery]=useState(''),[offset,setOffset]=useState(0),[page,setPage]=useState<Page>(),[id,setId]=useState<string>(),
    [detail,setDetail]=useState<Detail>(),[selected,setSelected]=useState<string[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false),
    [version,setVersion]=useState(0),[note,setNote]=useState(''),[proposalId,setProposalId]=useState<string>(),
    [proposals,setProposals]=useState<{value:string;label:string}[]>([]);
  useEffect(()=>{const controller=new AbortController();
    void catalogRequest(`/v1/catalog/review/approved-sources?q=${encodeURIComponent(query)}&limit=25&offset=${offset}`,{signal:controller.signal})
      .then(raw=>setPage(ApprovedSourceDeliveryPageSchema.parse(raw))).catch(e=>{if(!controller.signal.aborted)setError(String(e.message??e));});
    return()=>controller.abort();},[query,offset,version]);
  useEffect(()=>{setDetail(undefined);setSelected([]);setProposalId(undefined);setNote('');if(!id)return;
    const controller=new AbortController();
    void catalogRequest(`/v1/catalog/review/approved-sources/${id}`,{signal:controller.signal}).then(raw=>setDetail(ApprovedSourceDeliveryDetailSchema.parse(raw)))
      .catch(e=>{if(!controller.signal.aborted)setError(String(e.message??e));});return()=>controller.abort();},[id,version]);
  const decide=async(disposition:'LINKED'|'DECLINED')=>{if(!id||!selected.length)return;setBusy(true);setError('');
    try{await catalogRequest(`/v1/catalog/review/approved-sources/${id}/decision`,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({requestId:crypto.randomUUID(),factSha256s:selected,disposition,...(disposition==='LINKED'?{proposalId}:{}),note})});setVersion(v=>v+1);}
    catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
  const searchProposals=async(text:string)=>{try{const page=await loadProposalReviewPage({query:text,sourceSystem:'CLIMBING_INGEST',
    sort:'SUBMITTED',direction:'DESC',limit:25,offset:0});setProposals(page.proposals.map(p=>({value:p.id,label:p.title})));}
    catch(e){setError(e instanceof Error?e.message:String(e));}};
  return <Card title={t("Approved source facts")}>
    <Typography.Paragraph type="secondary">{t("Rockingest delivers the exact facts approved by a human, with their original evidence and approval history. Catalog curators decide how those facts enter publication proposals.")}</Typography.Paragraph>
    {error&&<Alert type="error" showIcon message={error}/>}
    {!id?<><Input.Search aria-label={t("Search approved source facts")} placeholder={t("Search facts or source quotations")} allowClear onSearch={q=>{setQuery(q);setOffset(0);}}/>
      <List dataSource={page?.items??[]} locale={{emptyText:t("No approved sources match your access and search.")}}
        pagination={{current:offset/25+1,pageSize:25,total:page?.total??0,onChange:p=>setOffset((p-1)*25)}}
        renderItem={item=><List.Item actions={[<Button key="open" onClick={()=>setId(item.id)}>{t("Review facts")}</Button>]}>
          <List.Item.Meta title={t("{0} approved facts", item.factCount)} description={t("Received {0} · {1} await curation", new Date(item.receivedAt).toLocaleString(), item.pendingCount)}/></List.Item>}/></>:
      <><Button onClick={()=>setId(undefined)}>{t("Back to approved sources")}</Button>
      {detail&&<><Table rowKey="factSha256" dataSource={detail.payload.facts} pagination={{pageSize:25}}
        rowSelection={{selectedRowKeys:selected,onChange:keys=>setSelected(keys.map(String))}}
        columns={[
          {title:t("Subject"),dataIndex:'subjectKind'},
          {title:t("Fact"),dataIndex:'field'},
          {title:t("Approved value"),render:(_,fact:ApprovedFactsEnvelope['facts'][number])=><><Value value={fact.value}/>{fact.removed&&<Tag color="orange">{t("Removed from monitored source")}</Tag>}
            {fact.uncertain&&<Tag color="orange">{t("Uncertain")}</Tag>}{fact.verificationNote&&<Typography.Paragraph type="secondary">{fact.verificationNote}</Typography.Paragraph>}</>},
          {title:t("Source evidence"),render:(_,fact)=><><Typography.Paragraph>{fact.citation.sourceText}</Typography.Paragraph><Typography.Text type="secondary">{t("Page")}{" "}{fact.citation.pageNumber} {t("· Original human approval retained")}</Typography.Text></>},
          {title:t("Curation"),render:(_,fact)=>{const decision=detail.dispositions.find(d=>d.factSha256===fact.factSha256);return decision?.proposalId?
            <Button onClick={()=>onProposal(decision.proposalId!)}>{t("Open publication proposal")}</Button>:decision?.disposition==='DECLINED'?<Tag>{t("Declined")}</Tag>:<Tag>{t("Awaiting curation")}</Tag>;}}
        ]}/>
        <Space direction="vertical" style={{width:'100%'}}>
          <Input.TextArea aria-label={t("Curation note")} placeholder={t("Optional curation note")} value={note} onChange={e=>setNote(e.target.value)} maxLength={2000}/>
          <Select showSearch filterOption={false} aria-label={t("Publication proposal for selected source facts")} placeholder={t("Find a publication proposal from this source")}
            options={proposals} value={proposalId} onSearch={text=>{void searchProposals(text);}} onFocus={()=>{void searchProposals('');}} onChange={setProposalId} style={{minWidth:340}}/>
          <Space><Button disabled={!selected.length||!proposalId} loading={busy} onClick={()=>{void decide('LINKED');}}>{t("Link selected facts for curation")}</Button>
            <Button disabled={!selected.length} loading={busy} onClick={()=>{void decide('DECLINED');}}>{t("Decline selected facts")}</Button>
            <Checkbox checked={selected.length===detail.payload.facts.length} onChange={e=>setSelected(e.target.checked?detail.payload.facts.map(f=>f.factSha256):[])}>{t("Select this delivery")}</Checkbox></Space>
        </Space></>}
      </>}
  </Card>;
}
