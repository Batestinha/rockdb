import {ExplorerCharacteristics,ExplorerRelated} from './ExplorerDetails.js';
import {getPreferences} from './workspace-preferences.js';
import {useGeographicSearch} from './explorer-tools.js';
import {geometryBounds} from '@topomare/rockexplorer/map/primitives';
import {ExplorerProvider,ExplorerWorkspace,WorkspacePanel,GeographicResults,ListView,TopoViewer,type GeographicEntry,orderedExplorerMedia,presentationForMedia,type ExplorerNode} from '@topomare/rockexplorer';
import '@topomare/rockexplorer/styles.css';
import {useEffect,useRef,useState} from 'react';
import {ExplorerPageV1Schema,ExplorerItemV1Schema,type ExplorerItemV1,type ExplorerPageV1} from '@topomare/rockdb-contracts';
import {AppShell,type BrowserSession} from '@topomare/rockdb-web-ui';
import {Alert,Breadcrumb,Button,Checkbox,Collapse,Descriptions,Drawer,Empty,Input,List,Pagination,Segmented,Select,Space,Tag,Typography} from 'antd';
import {ChevronRight,Download,FolderTree,List as ListIcon,Map as MapIcon,MapPin,Mountain,Search,X} from 'lucide-react';
import {catalogRequest} from './catalog-request.js';
import {WorkspacePreferences} from './WorkspacePreferences.js';
import {t} from './i18n.js';
import {ExplorerMap,readAppearance,defaultAppearance,type MapAppearance,type MapManifest} from './ExplorerMap.js';
import {OfflineDownloads,type OfflineSnapshot} from './OfflineDownloads.js';
type State={view:'map'|'list';q:string;kind:string;source:string;mode:'TREE'|'FLAT';parent:string;selected:string;sort:'NAME'|'UPDATED';offset:number};
function readState():State{const q=new URLSearchParams(location.search);return {view:q.get('view')==='list'?'list':'map',q:q.get('q')??'',kind:q.get('kind')??'',source:q.get('source')??'',mode:q.get('mode')==='FLAT'?'FLAT':'TREE',
  parent:q.get('parent')??'',selected:q.get('selected')??'',sort:q.get('sort')==='UPDATED'?'UPDATED':'NAME',offset:Math.max(0,Number(q.get('offset'))||0)};}
const sourceLabel=(source:string)=>source==='ROCKDEV'?'Rockdev':'Rockingest';
const stages={POTENTIAL_UNVISITED:'Potential, unvisited',SCOUTED:'Scouted',DEVELOPMENT_STARTED:'Development started',DEVELOPMENT_ADVANCED:'Advanced development'} as const;
/** Rockdev publishes explicitly approved places at any active stage; show the stage rather than assuming one. */
const stageLabel=(item:ExplorerItemV1)=>item.lifecycle?t(stages[item.lifecycle]):t(item.source==='ROCKDEV'?'Rockdev place':'Source information');
function ExplorerPhoto({src,alt}:{src:string;alt:string}){
  const [failed,setFailed]=useState(false);
  return failed?<Alert type="warning" message={t('Photo is temporarily unavailable.')} action={<Button onClick={()=>setFailed(false)}>{t('Retry')}</Button>}/>:
    <img className="explorer-photo" src={src} alt={alt} loading="lazy" onError={()=>setFailed(true)}/>;
}
function pretty(value:unknown):string{if(value===null||value===undefined)return '';if(typeof value==='boolean')return value?t('Yes'):t('No');if(typeof value==='object'){
  if(Array.isArray(value))return value.map(pretty).filter(Boolean).join(' · ');return Object.entries(value as Record<string,unknown>).filter(([k])=>!/(id|sha256|contract|schemaVersion)$/iu.test(k)).map(([k,v])=>`${k.replace(/_/gu,' ')}: ${pretty(v)}`).join(' · ');}
  return String(value);}
export function explorerListNode(item:ExplorerItemV1,parents:readonly ExplorerItemV1[]):ExplorerNode {
  return {id:item.id,parentId:item.parentId,name:item.name,kind:item.kind,
    path:[...parents.filter(p=>p.id!==item.id),item].map(p=>({id:p.id,name:p.name,kind:p.kind})),
    updatedAt:item.updatedAt,grade:typeof item.details.grade==='string'?item.details.grade:null,
    mapTargetId:item.geometry?item.id:null,mediaTargetId:item.media.some(m=>m.kind==='TOPO')?item.id:null,
    hasChildren:!['PROBLEM','PARKING','APPROACH'].includes(item.kind),matched:true,
    badges:[{label:sourceLabel(item.source)},{label:!item.geometry?t('No recorded position'):item.context?t('Supporting context'):stageLabel(item)}]};
}
function ExplorerMedia({item,snapshot,onSelect}:{item:ExplorerItemV1;snapshot?:OfflineSnapshot|undefined;onSelect:(id:string)=>void}){
  const [retry,setRetry]=useState(0);
  const media=orderedExplorerMedia(item.media),topos=media.filter(m=>m.kind==='TOPO'),photos=media.filter(m=>m.kind==='PHOTO');
  const render=(m:ExplorerItemV1['media'][number])=>{
    const saved=!snapshot?.savedMediaSha256||snapshot.savedMediaSha256.includes(m.sha256??'');
    const url=saved&&m.status==='READY'&&m.sha256?(snapshot?.mediaUrls?.[m.sha256]??`/api/v1/explorer/media/${m.sha256}`):undefined;
    const presentations=item.details.topoPresentations as Record<string,unknown>|undefined;
    const states=item.details.topoStates as Record<string,unknown>|undefined;
    return <div key={m.id}>{!saved?<Alert type="info" message={t('This photo was not included in the download.')}/>:
      m.kind==='TOPO'?<TopoViewer key={`${m.id}:${retry}`} url={url} alt={`${item.name} · ${t('Topo')}`}
        onProblem={id=>onSelect(`rockdev:${item.sourceId}:${id}`)} presentation={presentationForMedia(m,presentations?.[m.id])} pending={m.status==='PENDING'&&states?.[m.id]!=='EMPTY'}
        error={states?.[m.id]==='EMPTY'?t('No route line is visible yet.'):undefined} onRetry={()=>setRetry(n=>n+1)}/>:
      url?<ExplorerPhoto src={url} alt={`${item.name} · ${t('Original photo')}`}/>:<Alert type="info" message={t('Media is still being prepared.')}/>}
      <small>{m.attribution}</small></div>;
  };
  return <ExplorerProvider t={t} locale={getPreferences().language==='pt'?'pt-PT':'en-GB'}><Space direction="vertical" style={{width:'100%'}}>
    {topos.map(render)}{!topos.length&&photos.length?<Alert type="info" message={t('No annotated topo is available yet.')}/>:null}
    {photos.length?<Collapse items={[{key:'originals',label:t('Original photos'),children:<Space direction="vertical">{photos.map(render)}</Space>}]}/>:null}
  </Space></ExplorerProvider>;
}
function readCamera(){
  const p=new URLSearchParams(location.search),lng=Number(p.get('lng')),lat=Number(p.get('lat')),zoom=Number(p.get('zoom'));
  return ['lng','lat','zoom'].every(key=>p.has(key))&&Number.isFinite(lng)&&Number.isFinite(lat)&&Number.isFinite(zoom)&&Math.abs(lng)<=180&&Math.abs(lat)<=85&&zoom>=0&&zoom<=22?{lng,lat,zoom}:undefined;
}

export function Explorer({session,offlineSnapshot}:{session:BrowserSession;offlineSnapshot?:OfflineSnapshot}){
  const [state,setState]=useState(readState),[input,setInput]=useState(state.q),[page,setPage]=useState<ExplorerPageV1|null>(null),[mapItems,setMapItems]=useState<ExplorerItemV1[]>([]),
    [manifest,setManifest]=useState<MapManifest|null>(offlineSnapshot?.maps??null),[selected,setSelected]=useState<ExplorerItemV1|null>(null),[parents,setParents]=useState<ExplorerItemV1[]>([]),
    [error,setError]=useState(''),[loading,setLoading]=useState(true),[filtersOpen,setFiltersOpen]=useState(false),[inspectionOpen,setInspectionOpen]=useState(false),[searchOpen,setSearchOpen]=useState(Boolean(state.q)),[geographicSelection,setGeographicSelection]=useState<GeographicEntry>(),[mapError,setMapError]=useState(''),[manifestError,setManifestError]=useState(''),[appearance,setAppearance]=useState<MapAppearance>(offlineSnapshot?.appearance??readAppearance()),
    [bounds,setBounds]=useState<number[]>([]),[filterBounds,setFilterBounds]=useState<number[]|null>(()=>{const q=new URLSearchParams(location.search).get('bounds')?.split(',').map(Number);return q?.length===4&&q.every(Number.isFinite)&&q[0]!<q[2]!&&q[1]!<q[3]!?q:null;}),[downloads,setDownloads]=useState(false),[refresh,setRefresh]=useState(0);
  const camera=useRef(readCamera()),offline=Boolean(offlineSnapshot),generation=useRef(0);
  const patch=(p:Partial<State>)=>setState(s=>({...s,...p,...(!('offset' in p)&&!('selected' in p)?{offset:0}:{})}));
  useEffect(()=>{const q=new URLSearchParams();for(const [key,value] of Object.entries(state))if(value!==''&&value!==0)q.set(key,String(value));if(filterBounds)q.set('bounds',filterBounds.join(','));
    if(camera.current){q.set('lng',camera.current.lng.toFixed(5));q.set('lat',camera.current.lat.toFixed(5));q.set('zoom',camera.current.zoom.toFixed(2));}
    history.replaceState({},'',`${location.pathname}?${q}`);
  },[state,filterBounds]);
  useEffect(()=>{const cb=()=>{setState(readState());setInput(new URLSearchParams(location.search).get('q')??'');};window.addEventListener('popstate',cb);return()=>window.removeEventListener('popstate',cb);},[]);
  useEffect(()=>{const timer=setTimeout(()=>{if(state.q!==input)patch({q:input,mode:input?'FLAT':state.mode});},250);return()=>clearTimeout(timer);},[input]);
  const query=()=>{const q=new URLSearchParams({q:state.q,mode:state.mode,sort:state.sort,limit:'50',offset:String(state.offset)});
    if(state.kind)q.set('kind',state.kind);if(state.source)q.set('source',state.source);if(state.parent)q.set('parent',state.parent);if(filterBounds)q.set('bounds',filterBounds.join(','));return q;};
  const offlineFilter=(items:ExplorerItemV1[],tree=true)=>items.filter(i=>(!state.q||i.name.toLocaleLowerCase().includes(state.q.toLocaleLowerCase()))&&(!state.kind||i.kind===state.kind)&&(!state.source||i.source===state.source)&&
    (!tree||state.mode==='FLAT'||i.parentId===(state.parent||null))&&(!filterBounds||(()=>{const b=geometryBounds(i.extent??i.geometry);return b&&b[0]<=filterBounds[2]!&&b[2]>=filterBounds[0]!&&b[1]<=filterBounds[3]!&&b[3]>=filterBounds[1]!;})()))
    .sort((a,b)=>state.sort==='UPDATED'?b.updatedAt.localeCompare(a.updatedAt):a.name.localeCompare(b.name));
  useEffect(()=>{const controller=new AbortController(),seq=++generation.current;setLoading(true);setError('');
    if(offlineSnapshot){const items=offlineFilter(offlineSnapshot.items);setPage({schemaVersion:1,contract:'rockdb.explorer-page.v1',items:items.slice(state.offset,state.offset+50),total:items.length,offset:state.offset,limit:50,revision:offlineSnapshot.revision,unlocated:items.filter(i=>!i.geometry).length});setMapItems(offlineFilter(offlineSnapshot.items,false));setLoading(false);return;}
    const q=query(),mq=new URLSearchParams(q);mq.set('mode','FLAT');mq.delete('parent');mq.set('limit','5000');mq.set('offset','0');
    catalogRequest('/v1/explorer/items?'+q,{signal:controller.signal}).then(list=>{
      if(seq===generation.current)setPage(ExplorerPageV1Schema.parse(list));
    }).catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:String(e));}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    catalogRequest('/v1/explorer/map?'+mq,{signal:controller.signal}).then(map=>{
      if(seq!==generation.current)return;const points=ExplorerPageV1Schema.parse(map);setMapItems(points.items);
      setMapError(points.total>points.items.length?t('Zoom in or narrow the filters to show every result on the map.'):'');
    }).catch(()=>{if(!controller.signal.aborted)setMapError(t('Map places are unavailable. You can still browse the list.'));});return()=>controller.abort();
  },[state.q,state.kind,state.source,state.mode,state.parent,state.sort,state.offset,filterBounds,refresh,offlineSnapshot]);
  useEffect(()=>{if(offline)return;const c=new AbortController();setManifestError('');catalogRequest('/v1/explorer/maps',{signal:c.signal}).then(m=>{if(!c.signal.aborted){setManifest(m as MapManifest);setManifestError('');}}).catch(()=>{if(!c.signal.aborted)setManifestError(t('Map layers are unavailable. You can still browse places.'));});return()=>c.abort();},[offline,refresh]);
  const detail=async(id:string,signal?:AbortSignal)=>offlineSnapshot?offlineSnapshot.items.find(i=>i.id===id)??null:ExplorerItemV1Schema.parse(await catalogRequest('/v1/explorer/detail?'+new URLSearchParams({id}),signal?{signal}:{}));
  useEffect(()=>{const c=new AbortController();setSelected(null);if(state.selected)void detail(state.selected,c.signal).then(n=>{if(!c.signal.aborted)setSelected(n);}).catch(e=>{if(!c.signal.aborted)setError(e.message);});return()=>c.abort();},[state.selected,offlineSnapshot,refresh]);
  useEffect(()=>{const c=new AbortController();void(async()=>{const chain:ExplorerItemV1[]=[];let id=state.parent;while(id&&chain.length<34&&!chain.some(n=>n.id===id)){const p=await detail(id,c.signal);if(!p)break;chain.unshift(p);id=p.parentId??'';}if(!c.signal.aborted)setParents(chain);})().catch(()=>undefined);return()=>c.abort();},[state.parent,offlineSnapshot]);
  const select=(id:string)=>{setSearchOpen(false);setInspectionOpen(false);patch({selected:id});};
  const setMobile=(view:'MAP'|'LIST')=>patch({view:view==='MAP'?'map':'list'});
  const geography=useGeographicSearch(input,offline,refresh,offlineSnapshot?.geography);
  useEffect(()=>{try{localStorage.setItem('rockdb-map-presentation-v1',JSON.stringify(appearance));}catch{}},[appearance]);
  return <ExplorerProvider t={t} locale={getPreferences().language==='pt'?'pt-PT':'en-GB'}><div className="rockdb-app"><AppShell title="RockDB" subtitle={t('Climbing places')} userName={session.user.displayName} headerActions={<><Button aria-label={t('Downloads')} icon={<Download size={17}/>} onClick={()=>setDownloads(true)}>{t('Downloads')}</Button><WorkspacePreferences/></>}>
    {offline?<Alert className="explorer-request-error" type="info" message={t('Offline · saved places and map coverage')} description={new Date(offlineSnapshot!.savedAt).toLocaleString()}/>:null}
    <ExplorerWorkspace view={state.view} onView={view=>patch({view})} query={input} onQuery={value=>{setInput(value);setSearchOpen(Boolean(value));}}
      loading={loading} onRefresh={()=>setRefresh(n=>n+1)} filtersOpen={filtersOpen} onFilters={()=>setFiltersOpen(v=>!v)}
      list={<><section className="explorer-list" aria-label={t('Climbing places list')}>
        {state.mode==='TREE'?<Breadcrumb items={[{title:<button className="text-button" onClick={()=>patch({parent:''})}>RockDB</button>},...parents.map(p=>({title:<button className="text-button" onClick={()=>patch({parent:p.id})}>{p.name}</button>}))]}/>:null}
        <div className="explorer-count"><span>{page?`${page.total} ${t('results')}`:t('Loading…')}</span><Checkbox checked={Boolean(filterBounds)} onChange={e=>{setFilterBounds(e.target.checked&&bounds.length===4?bounds:null);patch({offset:0});}}>{t('In map view')}</Checkbox></div>
        {filterBounds?<Button size="small" onClick={()=>{setFilterBounds([...bounds]);patch({offset:0});}}>{t('Search this map')}</Button>:null}
        <ExplorerProvider t={t} locale={getPreferences().language==='pt'?'pt-PT':'en-GB'}><ListView
          nodes={page?.items.map(item=>explorerListNode(item,parents))} loading={loading} selectedId={state.selected}
          mode={state.mode==='TREE'?'tree':'flat'} sort={state.sort==='UPDATED'?'last-edit':'path'} sortOptions={['path','last-edit']}
          onMode={mode=>patch({mode:mode==='tree'?'TREE':'FLAT',parent:''})} onSort={sort=>patch({sort:sort==='last-edit'?'UPDATED':'NAME'})}
          onOpen={node=>select(node.id)} onShowMap={id=>{select(id);setMobile('MAP');}} onShowMedia={select}
          onLoadChildren={node=>patch({parent:node.id})}
          footer={page&&page.total>50?<Pagination simple current={1+state.offset/50} pageSize={50} total={page.total} onChange={p=>patch({offset:(p-1)*50})}/>:null}/></ExplorerProvider>
      </section></>}
      map={<><ExplorerMap items={mapItems} manifest={manifest} selected={selected} onSelect={select} onBounds={setBounds} appearance={appearance} onAppearance={setAppearance}
        {...(camera.current?{initialCamera:camera.current}:{})} onCamera={c=>{camera.current=c;const p=new URLSearchParams(location.search);p.set('lng',c.lng.toFixed(5));p.set('lat',c.lat.toFixed(5));p.set('zoom',c.zoom.toFixed(2));history.replaceState({},'','?'+p);}} offline={offline} active={state.view==='map'} onInspectOpen={setInspectionOpen} geographicSelection={geographicSelection} navigationDatasets={offlineSnapshot?.navigation} savedTrails={offlineSnapshot?.trails} savedParkings={offlineSnapshot?.parkings}/>{manifestError||mapError?<Alert className="rockexplorer-map-message" type="warning" message={manifestError||mapError} action={<Button onClick={()=>setRefresh(n=>n+1)}>{t('Retry')}</Button>}/>:null}</>}
      panels={<aside id="workspace-context" aria-label={t('Workspace context')} hidden={!(selected||inspectionOpen||searchOpen&&state.view==='map')}/>} />
    {error?<Alert className="explorer-request-error" type="warning" message={error} action={<Button onClick={()=>setRefresh(n=>n+1)}>{t('Retry')}</Button>}/>:null}
    <Drawer title={t('Filters')} open={filtersOpen} onClose={()=>setFiltersOpen(false)} width={420}>
      <Space direction="vertical" style={{width:'100%'}}>
        <Select style={{width:'100%'}} aria-label={t('Content type')} value={state.kind} onChange={kind=>patch({kind})} options={['','REGION','AREA','SECTOR','BOULDER','PROBLEM','PARKING','APPROACH'].map(value=>({value,label:value?t(value.charAt(0)+value.slice(1).toLowerCase()):t('All types')}))}/>
        <Select style={{width:'100%'}} aria-label={t('Source')} value={state.source} onChange={source=>patch({source})} options={[{value:'',label:t('All sources')},{value:'ROCKDEV',label:'Rockdev'},{value:'CLIMBING_INGEST',label:'Rockingest'}]}/>
      </Space>
    </Drawer>
    <WorkspacePanel title={t('Search results')} open={searchOpen&&state.view==='map'} onClose={()=>setSearchOpen(false)}>
      <ListView nodes={page?.items.map(item=>explorerListNode(item,parents))} loading={loading} mode="flat" sort="path" onMode={()=>{}} onSort={()=>{}} onOpen={node=>select(node.id)} onShowMap={select} onShowMedia={select}/>
      <GeographicResults group={geography.group} loading={geography.loading} onRetry={geography.retry} onSelect={entry=>{patch({selected:''});setGeographicSelection(entry);setSearchOpen(false);}} footer={geography.next?<Button onClick={geography.more}>{t('More results')}</Button>:null}/>
    </WorkspacePanel>
    <WorkspacePanel title={selected?.name??t('Place details')} open={Boolean(selected)&&!downloads&&!searchOpen&&!inspectionOpen} onClose={()=>patch({selected:''})}>
      {selected?<Space direction="vertical" size="large" style={{width:'100%'}}><Space wrap><Tag color="green">{t(selected.kind.charAt(0)+selected.kind.slice(1).toLowerCase())}</Tag><Tag>{sourceLabel(selected.source)}</Tag>{selected.context?<Tag>{t('Supporting context')}</Tag>:selected.lifecycle?<Tag>{stageLabel(selected)}</Tag>:null}</Space>
        {selected.parentId?<Button type="link" onClick={()=>select(selected.parentId!)}>{t('View parent place')}</Button>:null}
        <section aria-label={t('Description')}><Typography.Title level={5}>{t('Description')}</Typography.Title><Typography.Paragraph style={{whiteSpace:'pre-wrap'}}>{selected.description||t('Not recorded')}</Typography.Paragraph></section>
        <ExplorerCharacteristics item={selected}/>
        {!selected.geometry?<Alert type="info" message={t('This item has no recorded position. Its parent location is not used as its own.')}/>:null}
        <Button onClick={()=>{patch({mode:'TREE',parent:selected.id,selected:''});setMobile('LIST');}}>{t('Explore children')}</Button>
        {!offline?<Button icon={<Download size={17}/>} onClick={()=>setDownloads(true)}>{t('Download this place')}</Button>:null}
        <Descriptions size="small" column={1} items={Object.entries(selected.details).filter(([key,value])=>value!==null&&!/(Id|Ids|sha256|spatial_observation|subject_relation|topoPresentations|topoStates|characteristics|places|sectors)$/u.test(key)).map(([key,value])=>({key,label:t(key.replace(/_/gu,' ')),children:pretty(value)}))}/>
        <ExplorerMedia item={selected} snapshot={offlineSnapshot} onSelect={select}/>
        <ExplorerRelated key={selected.id} item={selected} onSelect={select} offlineItems={offlineSnapshot?.items}/>
        {Array.isArray(selected.provenance.facts)?<section><Typography.Title level={5}>{t('Source evidence')}</Typography.Title>{selected.provenance.facts.map((raw,index)=>{const fact=raw as {field?:string;value?:unknown;citation?:{sourceText?:string;pageNumber?:number}};return <div key={index}>{fact.field&&!['spatial_observation','subject_relation'].includes(fact.field)?<Typography.Paragraph><strong>{t(fact.field.replace(/_/gu,' '))}</strong>: {pretty(fact.value)}</Typography.Paragraph>:null}{fact.citation?.sourceText?<Typography.Paragraph>{fact.citation.sourceText}{fact.citation.pageNumber!==undefined?` · ${t('Page')} ${fact.citation.pageNumber}`:''}</Typography.Paragraph>:null}</div>;})}</section>:null}
        <Typography.Text type="secondary">{t('Updated')} {new Date(selected.updatedAt).toLocaleString()}</Typography.Text>
      </Space>:null}
    </WorkspacePanel>
    <OfflineDownloads open={downloads} onClose={()=>setDownloads(false)} session={session} selected={selected} bounds={bounds} maps={manifest} appearance={appearance} offline={offline}/>
  </AppShell></div></ExplorerProvider>;
}
