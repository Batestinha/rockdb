import {DiscoveryProvenance} from '@topomare/rockexplorer';
import {climbPlaceTrail,ExplorerDetailNavigation} from './ClimbLocation.js';
import {PreparedRockTopos} from './PreparedRockTopos.js';
import {FacilityDetailsSchema,facilityBoardLabels,facilitySearchText,facilityStatusLabels} from '@topomare/rockexplorer/climbing/facility';
import {FacilityDetails} from '@topomare/rockexplorer';
import {ClimbRopedDetails} from './ClimbRopedDetails.js';
import {ClimbDetailsSchema} from '@topomare/rockexplorer/climbing/climb-details';
import {ProtectionStyleSchema} from '@topomare/rockexplorer/climbing/roped-model';
import {matchesClimbingFilters} from '@topomare/rockexplorer/climbing/explorer';
import {frenchRouteRank} from '@topomare/rockexplorer/climbing/route-grades';
import {explorerReference} from '@topomare/rockexplorer/climbing/explorer';
import {placeCredits} from './placeCredits.js';
import {sourceMapUrl} from './source-map-url.js';
import {topoProblemItems} from './topo-problems.js';
import {readProblemFilter,saveProblemFilter,bouldersWithProblems,matchesProblemFilter} from './explorer-problem-filter.js';
import {ExplorerCharacteristics,CatalogApproachRatings,ExplorerRelated,useExplorerRelated} from './ExplorerDetails.js';
import {getPreferences} from './workspace-preferences.js';
import {geographicSearchSource} from './explorer-tools.js';
import {geometryBounds} from '@topomare/rockexplorer/map/primitives';
import {IngestionDetails,ClimbDeliveryDetails,SourceMaps,sourceMapViews,VERY_ROUGH_NOTICE,veryRoughText,BackgroundWorkChip,SearchResults,ListSurface,ListQuickViews,ExplorerProvider,ExplorerWorkspace,ExplorerPanelHost,PanelBackContext,pushPanelSnapshot,useExplorerBrowse,WorkspacePanel,GeographicResults,useGeographicSearch,useExplorerMapItems,type GeographicSearchSource,ListView,TopoViewer,TopoCard,ProblemDescription,MediaGroups,PlaceDetailContent,type GeographicEntry,orderedExplorerMedia,presentationForMedia,type ExplorerNode,type ExplorerDataSource} from '@topomare/rockexplorer';
import '@topomare/rockexplorer/styles.css';
import {useEffect,useRef,useState,useMemo} from 'react';
import {fontGradeRank,CatalogCharacteristicV3Schema,ExplorerPageV1Schema,ExplorerItemV1Schema,type ExplorerItemV1} from '@topomare/rockdb-contracts';
import {AppShell,type BrowserSession} from '@topomare/rockdb-web-ui';
import {Alert,Breadcrumb,Button,Checkbox,Collapse,Descriptions,Drawer,Empty,Input,List,Pagination,Segmented,Select,Space,Tag,Typography} from 'antd';
import {BookOpen,ChevronRight,Download,FileText,ShieldCheck,FolderTree,List as ListIcon,Map as MapIcon,MapPin,Mountain,Search,X} from 'lucide-react';
import {catalogRequest} from './catalog-request.js';
import {WorkspacePreferences} from './WorkspacePreferences.js';
import {t} from './i18n.js';
import {ExplorerMap,readAppearance,defaultAppearance,type MapAppearance,type MapManifest} from './ExplorerMap.js';
import {OfflineDownloads,type OfflineSnapshot} from './OfflineDownloads.js';
import {GuidebookPanel} from './GuidebookPanel.js';
import {ClimbCommunitySection,GradeSummary,isClimb,useClimbCommunity} from './ClimbCommunity.js';
import {Logbook} from './Logbook.js';
import {Curation,useCuratorAccess} from './Curation.js';
import {useLogbookQueue,useLogbookSync} from './logbook-store.js';
type State={facilityClimbing:''|'BOULDERING'|'ROPED'|'BOTH'|'BOARDS';facilityBoard:string;discipline:''|'BOULDERING'|'ROPED';protectionStyle:''|'SPORT'|'TRAD'|'MIXED'|'UNKNOWN';minimumGrade:string;maximumGrade:string;minimumPitches:string;maximumPitches:string;view:'map'|'list';q:string;kind:string;source:string;mode:'TREE'|'FLAT';parent:string;selected:string;sort:'NAME'|'UPDATED'|'GRADE';offset:number};
function readState():State{const q=new URLSearchParams(location.search);return {facilityClimbing:(['BOULDERING','ROPED','BOTH','BOARDS'].includes(q.get('facilityClimbing')??'')?q.get('facilityClimbing'):'') as State['facilityClimbing'],facilityBoard:q.get('facilityBoard')??'',discipline:q.get('discipline')==='ROPED'?'ROPED':q.get('discipline')==='BOULDERING'?'BOULDERING':'',protectionStyle:(['SPORT','TRAD','MIXED','UNKNOWN'].includes(q.get('protectionStyle')??'')?q.get('protectionStyle'):'') as State['protectionStyle'],minimumGrade:q.get('minimumGrade')??'',maximumGrade:q.get('maximumGrade')??'',minimumPitches:q.get('minimumPitches')??'',maximumPitches:q.get('maximumPitches')??'',view:q.get('view')==='list'?'list':'map',q:q.get('q')??'',kind:q.get('kind')??'',source:q.get('source')??'',mode:q.get('mode')==='FLAT'?'FLAT':'TREE',
  parent:q.get('parent')??'',selected:q.get('selected')??'',sort:q.get('sort')==='UPDATED'?'UPDATED':q.get('sort')==='GRADE'?'GRADE':'NAME',offset:Math.max(0,Number(q.get('offset'))||0)};}
/** Shown by GradeSummary with its source, so the raw fields are not repeated. */
function climbingFilters(state:State){const facility={...(state.facilityClimbing?{facilityClimbing:state.facilityClimbing}:{}),...(state.facilityBoard&&Object.hasOwn(facilityBoardLabels,state.facilityBoard)?{facilityBoard:state.facilityBoard as keyof typeof facilityBoardLabels}:{})};if(state.kind==='CLIMBING_FACILITY')return facility;return {...facility,...(state.discipline?{discipline:state.discipline}:{}),...(state.protectionStyle?{protectionStyle:state.protectionStyle}:{}),
 ...(state.minimumGrade?{minimumGrade:state.minimumGrade}:{}),...(state.maximumGrade?{maximumGrade:state.maximumGrade}:{}),
 ...(state.minimumPitches?{minimumPitches:Number(state.minimumPitches)}:{}),...(state.maximumPitches?{maximumPitches:Number(state.maximumPitches)}:{})};}
function appendClimbingFilters(query:URLSearchParams,state:State){for(const [key,value] of Object.entries(climbingFilters(state)))query.set(key,String(value));}
const ropedDetailKeys=new Set(['roped','route','pitch','cliff','gradeConversion','protectionStyle','pitchCount','pitchSequenceComplete','lengthMetres','gradeDerived','lengthDerived']);
const itemGradeRank=(item:ExplorerItemV1)=>['ROUTE','PITCH'].includes(item.kind)?frenchRouteRank(String(item.details.gradeValue??''))??Infinity:fontGradeRank(item.details.gradeValue??item.details.grade)??Infinity;
const sourceLabel=(source:string)=>source==='ROCKDEV'?'Rockdev':source==='CLIMBING_INGEST'?'RockIngest':'Rockexplorer';
// Scouted is retired (user, 2026-11-12): a legacy record reads as Early.
const stages={SCOUTED:'Development started',DEVELOPMENT_STARTED:'Development started',DEVELOPMENT_ADVANCED:'Advanced development',BUSTED:'Not suitable',ARCHIVED:'Archived'} as const;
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
  const path=item.path??[...parents.filter(p=>p.id!==item.id),item].map(p=>({id:p.id,name:p.name,kind:p.kind}));
  const places=isClimb(item)?climbPlaceTrail(path):null;
  return {id:item.id,parentId:places?places.at(-1)?.id??item.parentId:item.parentId,name:item.name,kind:item.kind,
    facility:FacilityDetailsSchema.safeParse(item.details.facility).data,protectionStyle:ProtectionStyleSchema.safeParse(item.details.protectionStyle).data,
    path:places?[...places,{id:item.id,name:item.name,kind:item.kind}]:path,
    updatedAt:item.updatedAt,grade:typeof item.details.grade==='string'?item.details.grade:typeof item.details.gradeValue==='string'?item.details.gradeValue:null,
    mapTargetId:item.geometry?item.id:null,mediaTargetId:item.media.some(m=>m.kind==='TOPO')?item.id:null,
    hasChildren:isClimb(item)?false:item.hasChildren??!['PARKING','APPROACH'].includes(item.kind),matched:true,
    badges:[...placeCredits(item).map(({label})=>({label})),...(!isClimb(item)?[{label:!item.geometry?t('No recorded position'):item.context?t('Supporting context'):item.kind==='CLIMBING_FACILITY'?t(facilityStatusLabels[FacilityDetailsSchema.safeParse(item.details.facility).data?.status??'UNKNOWN']):stageLabel(item)}]:[])]};
}
/** The Media tab shows photos and topos; a guide's own maps are on the Overview. */
type ShownMedia=ExplorerItemV1['media'][number]&{kind:'PHOTO'|'TOPO'};
const isShownMedia=(m:ExplorerItemV1['media'][number]):m is ShownMedia=>m.kind==='PHOTO'||m.kind==='TOPO';
function ExplorerMedia({item,related,snapshot,onSelect}:{item:ExplorerItemV1;related:readonly ExplorerItemV1[];snapshot?:OfflineSnapshot|undefined;onSelect:(id:string)=>void}){
  const [retry,setRetry]=useState(0);
  const references=related.filter(p=>['PROBLEM','ROUTE','PITCH'].includes(p.kind)).map(p=>({id:p.subjectId,name:p.name,number:typeof p.details.number==='number'?p.details.number:undefined}));
  const order=Array.isArray(item.details.mediaOrder)?item.details.mediaOrder.filter((id):id is string=>typeof id==='string'):[];
  const media=orderedExplorerMedia<ShownMedia>((item.media as readonly ExplorerItemV1['media'][number][]).filter(isShownMedia),order),topos=media.filter(m=>m.kind==='TOPO'),photos=media.filter(m=>m.kind==='PHOTO');
  const render=(m:ShownMedia)=>{
    const saved=!snapshot?.savedMediaSha256||snapshot.savedMediaSha256.includes(m.sha256??'');
    const url=saved&&m.status==='READY'&&m.sha256?(snapshot?.mediaUrls?.[m.sha256]??`/api/v1/explorer/media/${m.sha256}`):undefined;
    const presentations=item.details.topoPresentations as Record<string,unknown>|undefined;
    const states=item.details.topoStates as Record<string,unknown>|undefined;
    const presentation=presentationForMedia(m,presentations?.[m.id]);
    const problems=topoProblemItems(related,m.id,new Set((presentation?.routes??[]).map(route=>route.problemId))).map(({item:problem,id,variantOfId})=>{
      const characteristics=CatalogCharacteristicV3Schema.array().max(32).safeParse(problem.details.characteristics??[]);
      return {id,variantOfId,name:problem.name,protectionStyle:['ROUTE','PITCH'].includes(problem.kind)?ProtectionStyleSchema.safeParse(problem.details.protectionStyle).data??'UNKNOWN':undefined,...(typeof problem.details.grade==='string'&&problem.details.topoId!==m.id?{grade:problem.details.grade}:{}),
        number:typeof problem.details.number==='number'?problem.details.number:undefined,
        description:problem.description,references,onReference:(id:string)=>onSelect(explorerReference(item,id)),
        characteristics:characteristics.success?characteristics.data:[],onOpen:()=>onSelect(problem.id)};
    });
    return <TopoCard key={m.id} attribution={m.attribution} preview={<>{!saved?<Alert type="info" message={t('This photo was not included in the download.')}/>:null}
      {m.kind==='TOPO'?<TopoViewer key={`${m.id}:${retry}`} url={url} alt={`${item.name} · ${t('Topo')}`}
        problems={problems} onProblem={id=>onSelect(explorerReference(item,id))} presentation={presentation} pending={m.status==='PENDING'&&states?.[m.id]!=='EMPTY'}
        error={states?.[m.id]==='EMPTY'?t('No route line is visible yet.'):undefined} onRetry={()=>setRetry(n=>n+1)}/>:
      url?<ExplorerPhoto src={url} alt={`${item.name} · ${t('Original photo')}`}/>:<Alert type="info" message={t('Media is still being prepared.')}/>}</>}/>;
  };
  return <ExplorerProvider t={t} locale={getPreferences().language==='pt'?'pt-PT':'en-GB'}><PreparedRockTopos rock={item} related={related} snapshot={snapshot} onSelect={onSelect}/>{media.length?<MediaGroups expanded groups={[{id:item.id,name:item.name,count:topos.length||photos.length,content:<div className="site-detail-stack" style={{display:'grid',gap:16}}>
    {topos.map(render)}{!topos.length&&photos.length?<Alert type="info" message={t('No annotated topo is available yet.')}/>:null}
    {!topos.length?photos.map(render):photos.length?<Collapse items={[{key:'originals',label:t('Original photos'),children:<Space direction="vertical">{photos.map(render)}</Space>}]}/>:null}
  </div>}]} />:null}</ExplorerProvider>;
}
function readCamera(){
  const p=new URLSearchParams(location.search),lng=Number(p.get('lng')),lat=Number(p.get('lat')),zoom=Number(p.get('zoom'));
  return ['lng','lat','zoom'].every(key=>p.has(key))&&Number.isFinite(lng)&&Number.isFinite(lat)&&Number.isFinite(zoom)&&Math.abs(lng)<=180&&Math.abs(lat)<=85&&zoom>=0&&zoom<=22?{lng,lat,zoom}:undefined;
}

export function Explorer({session,offlineSnapshot}:{session:BrowserSession;offlineSnapshot?:OfflineSnapshot}){
  const [state,setState]=useState(readState),[input,setInput]=useState(state.q),
    [manifest,setManifest]=useState<MapManifest|null>(offlineSnapshot?.maps??null),[loadedSelected,setSelected]=useState<ExplorerItemV1|null>(null),
    [error,setError]=useState(''),[filtersOpen,setFiltersOpen]=useState(false),[inspectionOpen,setInspectionOpen]=useState(false),[searchOpen,setSearchOpen]=useState(Boolean(state.q)),[geographicSelection,setGeographicSelection]=useState<GeographicEntry>(),[manifestError,setManifestError]=useState(''),[appearance,setAppearance]=useState<MapAppearance>(offlineSnapshot?.appearance??readAppearance()),
    [bounds,setBounds]=useState<number[]>([]),[filterBounds,setFilterBounds]=useState<number[]|null>(()=>{const q=new URLSearchParams(location.search).get('bounds')?.split(',').map(Number);return q?.length===4&&q.every(Number.isFinite)&&q[0]!<q[2]!&&q[1]!<q[3]!?q:null;}),[downloads,setDownloads]=useState(false),[refresh,setRefresh]=useState(0);
  const [selectedFor,setSelectedFor]=useState(''),[detailError,setDetailError]=useState('');
  const selected=selectedFor===state.selected?loadedSelected:null;
  const detailPending=Boolean(state.selected&&selectedFor!==state.selected);
  const [hideEmptyBoulders,setHideEmptyBoulders]=useState(readProblemFilter);
  const [logbookOpen,setLogbookOpen]=useState(false),[curationOpen,setCurationOpen]=useState(false);
  useLogbookSync(session.user.id);
  const waitingToSync=useLogbookQueue(session.user.id).length;
  const offlineProblemParents=useMemo(()=>bouldersWithProblems(offlineSnapshot?.items??[]),[offlineSnapshot]);
  const camera=useRef(readCamera()),offline=Boolean(offlineSnapshot);
  const community=useClimbCommunity(selected,offline),curator=useCuratorAccess(offline);
  const [routeRequest,setRouteRequest]=useState<{coordinate:[number,number];id:string}>();
  const [highlightedChild,setHighlightedChild]=useState<ExplorerItemV1>();
  useEffect(()=>setHighlightedChild(undefined),[selected?.id]);
  const [placeTab,setPlaceTab]=useState(()=>new URLSearchParams(location.search).get('tab')??'overview');
  const related=useExplorerRelated(selected,offlineSnapshot?.items,hideEmptyBoulders,placeTab==='access');
  const [accessCameraRequest,setAccessCameraRequest]=useState<{placeId:string;key:string}>();
  useEffect(()=>{if(selected&&placeTab==='access'&&!['REGION','AREA','SECTOR'].includes(selected.kind)||selected&&placeTab==='media'&&!['BOULDER','SECTOR','CLIFF','ROUTE'].includes(selected.kind))setPlaceTab('overview');},[selected?.id,selected?.kind]);
  const patch=(p:Partial<State>)=>setState(s=>({...s,...p,...(!('offset' in p)&&!('selected' in p)?{offset:0}:{})}));
  useEffect(()=>{const q=new URLSearchParams();for(const [key,value] of Object.entries(state))if(value!==''&&value!==0)q.set(key,String(value));if(filterBounds)q.set('bounds',filterBounds.join(','));
    if(camera.current){q.set('lng',camera.current.lng.toFixed(5));q.set('lat',camera.current.lat.toFixed(5));q.set('zoom',camera.current.zoom.toFixed(2));}
    history.replaceState({},'',`${location.pathname}?${q}`);
  },[state,filterBounds]);
  useEffect(()=>{const cb=()=>{setState(readState());setInput(new URLSearchParams(location.search).get('q')??'');};window.addEventListener('popstate',cb);return()=>window.removeEventListener('popstate',cb);},[]);
  useEffect(()=>{const timer=setTimeout(()=>{if(state.q!==input)patch({q:input});},250);return()=>clearTimeout(timer);},[input]);
  const offlineFilter=(items:ExplorerItemV1[],tree=true,withQuery=true)=>items.filter(i=>matchesClimbingFilters(i,climbingFilters(state))&&matchesProblemFilter(i,hideEmptyBoulders,offlineProblemParents)&&(!withQuery||!state.q||`${i.name} ${i.description} ${facilitySearchText(FacilityDetailsSchema.safeParse(i.details.facility).data)}`.toLocaleLowerCase().includes(state.q.toLocaleLowerCase()))&&(!state.kind||i.kind===state.kind)&&(!state.source||i.source===state.source)&&
    (!tree||state.mode==='FLAT'||i.parentId===(state.parent||null))&&(!filterBounds||(()=>{const b=geometryBounds(i.extent??i.geometry);return b&&b[0]<=filterBounds[2]!&&b[2]>=filterBounds[0]!&&b[1]<=filterBounds[3]!&&b[3]>=filterBounds[1]!;})()))
    .sort((a,b)=>state.sort==='UPDATED'?b.updatedAt.localeCompare(a.updatedAt):a.name.localeCompare(b.name));
  const dataSource=useMemo<ExplorerDataSource>(()=>({browse:async({query:q,mode,sort,parentId,cursor,signal})=>{
    const offset=cursor?Number(cursor):0;
    if(offlineSnapshot){
      const byId=new Map(offlineSnapshot.items.map(item=>[item.id,item]));
      const values=offlineSnapshot.items.filter(i=>matchesClimbingFilters(i,climbingFilters(state))&&matchesProblemFilter(i,hideEmptyBoulders,offlineProblemParents)&&(!q||`${i.name} ${i.description} ${facilitySearchText(FacilityDetailsSchema.safeParse(i.details.facility).data)}`.toLowerCase().includes(q.toLowerCase()))&&(!state.kind||i.kind===state.kind)&&(!state.source||i.source===state.source)&&
        (!parentId||q||i.parentId===parentId)&&(!filterBounds||(()=>{const b=geometryBounds(i.extent??i.geometry);return b&&b[0]<=filterBounds[2]!&&b[2]>=filterBounds[0]!&&b[1]<=filterBounds[3]!&&b[3]>=filterBounds[1]!;})()))
        .sort((a,b)=>sort==='last-edit'?b.updatedAt.localeCompare(a.updatedAt):sort==='grade'?itemGradeRank(a)-itemGradeRank(b)||a.name.localeCompare(b.name):a.name.localeCompare(b.name));
      const nodes=values.slice(offset,offset+100).map(item=>{const chain:ExplorerItemV1[]=[],seen=new Set<string>();let parent=item.parentId;
        while(parent&&chain.length<34&&!seen.has(parent)){seen.add(parent);const p=byId.get(parent);if(!p)break;chain.unshift(p);parent=p.parentId;}
        return explorerListNode(item,chain);});
      return {nodes,nextCursor:offset+100<values.length?String(offset+100):null,total:values.length};
    }
    const query=new URLSearchParams({hideEmptyBoulders:String(hideEmptyBoulders),q,mode:parentId&&!q?'TREE':'FLAT',sort:sort==='last-edit'?'UPDATED':sort==='grade'?'GRADE':'NAME',limit:'100',offset:String(offset)});
    appendClimbingFilters(query,state);
    if(parentId)query.set('parent',parentId);if(state.kind)query.set('kind',state.kind);if(state.source)query.set('source',state.source);if(filterBounds)query.set('bounds',filterBounds.join(','));
    const result=ExplorerPageV1Schema.parse(await catalogRequest('/v1/explorer/items?'+query,{signal}));
    return {nodes:result.items.map(item=>explorerListNode(item,[])),nextCursor:result.offset+result.items.length<result.total?String(result.offset+result.items.length):null,total:result.total};
  }}),[offlineSnapshot,state.kind,state.source,state.discipline,state.facilityClimbing,state.facilityBoard,state.protectionStyle,state.minimumGrade,state.maximumGrade,state.minimumPitches,state.maximumPitches,filterBounds,hideEmptyBoulders,offlineProblemParents]);
  const browse=useExplorerBrowse(dataSource,{query:state.q,mode:state.mode==='TREE'?'tree':'flat',sort:state.sort==='UPDATED'?'last-edit':state.sort==='GRADE'?'grade':'path'},state.view==='list'||searchOpen,refresh);
  const loading=browse.loading;
  const [pendingChildren,setPendingChildren]=useState<ExplorerNode>();
  useEffect(()=>{if(pendingChildren&&state.mode==='TREE'&&state.view==='list'){browse.loadChildren(pendingChildren);setPendingChildren(undefined);}},[pendingChildren,state.mode,state.view]);
  // The map follows the kind, source and bounds filters, never the search text: searching narrows the
  // list and the results panel while every place stays on the map (Rockexplorer's useExplorerMapItems).
  const mapLoad=useMemo(()=>offlineSnapshot
    ?async()=>{const matched=offlineFilter(offlineSnapshot.items,false,false),wanted=new Set(matched.flatMap(i=>[i.id,...(i.path??[]).map(p=>p.id)])),items=offlineSnapshot.items.filter(i=>wanted.has(i.id));return {items,total:items.length};}
    :async({signal}:{signal:AbortSignal})=>{
      const mq=new URLSearchParams({hideEmptyBoulders:String(hideEmptyBoulders),mode:'FLAT',sort:'NAME',limit:'5000',offset:'0'});
      appendClimbingFilters(mq,state);
      if(state.kind)mq.set('kind',state.kind);if(state.source)mq.set('source',state.source);if(filterBounds)mq.set('bounds',filterBounds.join(','));
      const points=ExplorerPageV1Schema.parse(await catalogRequest('/v1/explorer/map?'+mq,{signal}));return {items:points.items,total:points.total};
    },[state.kind,state.source,state.discipline,state.facilityClimbing,state.facilityBoard,state.protectionStyle,state.minimumGrade,state.maximumGrade,state.minimumPitches,state.maximumPitches,filterBounds,refresh,offlineSnapshot,hideEmptyBoulders,offlineProblemParents]);
  const mapFeed=useExplorerMapItems(mapLoad,[mapLoad],{partial:t('Zoom in or narrow the filters to show every result on the map.'),unavailable:t('Map places are unavailable. You can still browse the list.')});
  const mapItems=useMemo(()=>[...mapFeed.items],[mapFeed.items]),mapError=mapFeed.notice;
  useEffect(()=>{if(offline)return;const c=new AbortController();setManifestError('');catalogRequest('/v2/explorer/maps',{signal:c.signal}).then(m=>{if(!c.signal.aborted){const next=m as MapManifest;if(!camera.current&&next.geography){const c=next.geography.initialCamera;camera.current={lng:c.center[0],lat:c.center[1],zoom:c.zoom};}setManifest(next);setManifestError('');}}).catch(()=>{if(!c.signal.aborted)setManifestError(t('Map layers are unavailable. You can still browse places.'));});return()=>c.abort();},[offline,refresh]);
  const detail=async(id:string,signal?:AbortSignal)=>offlineSnapshot?offlineSnapshot.items.find(i=>i.id===id)??null:ExplorerItemV1Schema.parse(await catalogRequest('/v1/explorer/detail?'+new URLSearchParams({id}),signal?{signal}:{}));
  useEffect(()=>{const c=new AbortController();setDetailError('');setSelectedFor('');
    if(!state.selected){setSelected(null);return;}
    void detail(state.selected,c.signal).then(n=>{if(!c.signal.aborted){setSelected(n);setSelectedFor(state.selected);if(!n)setDetailError(t('Place is unavailable.'));}})
      .catch(e=>{if(!c.signal.aborted){setSelected(null);setSelectedFor(state.selected);setDetailError(e.message);}});
    return()=>c.abort();
  },[state.selected,offlineSnapshot,refresh]);
  useEffect(()=>{if(!state.parent)return;const c=new AbortController();
    void detail(state.parent,c.signal).then(item=>{if(item&&!c.signal.aborted){setPendingChildren(explorerListNode(item,[]));patch({parent:'',view:'list',mode:'TREE'});}}).catch(()=>undefined);
    return()=>c.abort();
  },[state.parent,offlineSnapshot]);
  type PanelEntry={id:string;search:boolean;name?:string;tab:string};
  const [panelStack,setPanelStack]=useState<PanelEntry[]>([]);
  const [closeInspectionRevision,setCloseInspectionRevision]=useState(0);
  const closeSelection=()=>{setCloseInspectionRevision(n=>n+1);setPanelStack([]);setSearchOpen(false);setInspectionOpen(false);patch({selected:''});};
  const [selectionRevision,setSelectionRevision]=useState(0);
  const select=(id:string)=>{
    setAccessCameraRequest(undefined);
    setSelectionRevision(n=>n+1);
    setPanelStack(stack=>pushPanelSnapshot(stack,{id:state.selected,search:searchOpen,tab:placeTab,...(selected?.name?{name:selected.name}:{})},searchOpen?'search':state.selected||undefined,id));
    setSearchOpen(false);setInspectionOpen(false);patch({selected:id});
  };
  const backPanel=()=>{setAccessCameraRequest(undefined);const previous=panelStack.at(-1);if(!previous)return;setPanelStack(stack=>stack.slice(0,-1));setSearchOpen(previous.search);setInspectionOpen(false);setPlaceTab(previous.tab);patch({selected:previous.id});};
  const panelBack=panelStack.length?{label:panelStack.at(-1)?.search?t('Back to results'):t('Previous object'),onBack:backPanel}:undefined;

  const setMobile=(view:'MAP'|'LIST')=>patch({view:view==='MAP'?'map':'list'});
  const [navigating,setNavigating]=useState(false),[guidebooksOpen,setGuidebooksOpen]=useState(false);
  const savedRegions=offlineSnapshot?.geographyRegions??offlineSnapshot?.geography;
  const geographySource=useMemo<GeographicSearchSource>(()=>({...geographicSearchSource,regions:()=>Array.isArray(savedRegions)?savedRegions:savedRegions?[savedRegions]:[]}),[savedRegions]);
  // The map centre when the query changes ranks nearby places first, as in Rockdev.
  const geography=useGeographicSearch(geographySource,{q:input,offline,refresh,...(camera.current?{proximity:{longitude:camera.current.lng,latitude:camera.current.lat}}:{})});
  const geographicResults=<GeographicResults query={input} group={geography.group} loading={geography.loading} onRetry={geography.retry}
    onSelect={entry=>{patch({selected:'',view:'map'});setGeographicSelection(entry);setSearchOpen(false);}}
    footer={<Space><Button disabled={!geography.canPrevious||geography.loading} onClick={geography.previous}>{t('Previous')}</Button>
      <Button disabled={!geography.canNext||geography.loading} onClick={geography.next}>{t('Next')}</Button></Space>}/>;
  const searchResults=<SearchResults geography={geographicResults} records={<ListView nodes={browse.nodes} loading={loading} error={browse.error} onRetry={browse.retry}
    mode="flat" sort="path" onMode={()=>{}} onSort={()=>{}} onOpen={node=>select(node.id)} onShowMap={id=>{select(id);setMobile('MAP');}}
    onShowMedia={id=>{setPlaceTab('media');select(id);}} {...(browse.next?{onLoadMore:browse.loadMore}:{})}/>}/>;
  useEffect(()=>{try{localStorage.setItem('rockdb-map-presentation-v1',JSON.stringify(appearance));}catch{}},[appearance]);
  return <ExplorerProvider t={t} locale={getPreferences().language==='pt'?'pt-PT':'en-GB'}><PanelBackContext.Provider value={panelBack}><div className="rockdb-app"><AppShell title="RockDB" subtitle={t('Climbing places')} userName={session.user.displayName} headerActions={<><Button aria-label={waitingToSync?`${t('Logbook')} · ${t('Waiting to sync')}`:t('Logbook')} icon={<BookOpen size={17}/>} onClick={()=>setLogbookOpen(true)}>{t('Logbook')}{waitingToSync?<Tag color="orange" style={{marginInlineStart:6,marginInlineEnd:0}}>{waitingToSync}</Tag>:null}</Button>
      {curator?<Button aria-label={t('Curation queue')} icon={<ShieldCheck size={17}/>} onClick={()=>setCurationOpen(true)}>{t('Curation')}</Button>:null}<Button aria-label={t('Guidebooks')} icon={<FileText size={17}/>} onClick={()=>setGuidebooksOpen(true)}>{t('Guidebooks')}</Button><Button aria-label={t('Downloads')} icon={<Download size={17}/>} onClick={()=>setDownloads(true)}>{t('Downloads')}</Button>{offline?null:<BackgroundWorkChip source="catalog"/>}<WorkspacePreferences/></>}>
    {offline?<Alert className="explorer-request-error" type="info" message={t('Offline · saved places and map coverage')} description={new Date(offlineSnapshot!.savedAt).toLocaleString()}/>:null}
    <ExplorerWorkspace navigating={navigating} view={state.view} onView={view=>patch({view})} query={input} onQuery={value=>{setInput(value);setSearchOpen(Boolean(value));}}
      loading={loading} onRefresh={()=>setRefresh(n=>n+1)} filtersOpen={filtersOpen} onFilters={()=>setFiltersOpen(v=>!v)}
      list={<ListSurface views={<ListQuickViews value={state.sort==='UPDATED'?'recent':'all'} onChange={view=>patch({sort:view==='recent'?'UPDATED':'NAME'})}/>}>
        {input.trim()?searchResults:<ExplorerProvider t={t} locale={getPreferences().language==='pt'?'pt-PT':'en-GB'}><ListView
          nodes={browse.nodes} loading={loading} error={browse.error} onRetry={browse.retry} selectedId={state.selected}
          mode={state.mode==='TREE'?'tree':'flat'} sort={state.sort==='UPDATED'?'last-edit':state.sort==='GRADE'?'grade':'path'}
          onMode={mode=>patch({mode:mode==='tree'?'TREE':'FLAT',parent:''})} onSort={sort=>patch({sort:sort==='last-edit'?'UPDATED':sort==='grade'?'GRADE':'NAME'})}
          onOpen={node=>select(node.id)} onShowMap={id=>{select(id);setMobile('MAP');}} onShowMedia={id=>{setPlaceTab('media');select(id);}}
          expandedIds={browse.expandedIds} onExpandedIds={browse.setExpandedIds} onLoadChildren={browse.loadChildren} childHasMore={browse.childHasMore}
          {...(browse.next?{onLoadMore:browse.loadMore}:{})}/></ExplorerProvider>}
      </ListSurface>}
      map={<><ExplorerMap accessActive={placeTab==='access'} accessCameraRequest={accessCameraRequest} accessReady={related.ready} routeRequest={routeRequest} onNavigating={setNavigating} highlightedPlaceGeometry={highlightedChild?.extent??highlightedChild?.geometry??undefined} highlightedPlaceKind={highlightedChild?.kind} closeInspectionRevision={closeInspectionRevision} items={mapItems} accessItems={related.items} manifest={manifest} selected={selected} selectionId={state.selected} selectionRevision={selectionRevision} onSelect={select} onBounds={setBounds} appearance={appearance} onAppearance={setAppearance}
        {...(camera.current?{initialCamera:camera.current}:{})} onCamera={c=>{camera.current=c;const p=new URLSearchParams(location.search);p.set('lng',c.lng.toFixed(5));p.set('lat',c.lat.toFixed(5));p.set('zoom',c.zoom.toFixed(2));history.replaceState({},'','?'+p);}} offline={offline} active={state.view==='map'} onInspectOpen={setInspectionOpen} geographicSelection={geographicSelection} navigationDatasets={offlineSnapshot?.navigation} savedTrails={offlineSnapshot?.trails} savedParkings={offlineSnapshot?.parkings}/>{manifestError||mapError?<Alert className="rockexplorer-map-message" type="warning" message={manifestError||mapError} action={<Button onClick={()=>setRefresh(n=>n+1)}>{t('Retry')}</Button>}/>:null}</>}
      panels={<ExplorerPanelHost open={Boolean(state.selected||inspectionOpen||searchOpen&&state.view==='map')} onClose={closeSelection}/>} />
    {error?<Alert className="explorer-request-error" type="warning" message={error} action={<Button onClick={()=>setRefresh(n=>n+1)}>{t('Retry')}</Button>}/>:null}
    <Drawer title={t('Filters')} open={filtersOpen} onClose={()=>setFiltersOpen(false)} width={420}>
      <Space direction="vertical" style={{width:'100%'}}>
        <Checkbox checked={hideEmptyBoulders} onChange={e=>{setHideEmptyBoulders(e.target.checked);saveProblemFilter(e.target.checked);}}>{t('Hide boulders without problems')}</Checkbox>
        <Checkbox checked={Boolean(filterBounds)} onChange={e=>setFilterBounds(e.target.checked&&bounds.length===4?bounds:null)}>{t('In map view')}</Checkbox>
        {state.kind!=='CLIMBING_FACILITY'?<><Select style={{width:'100%'}} aria-label={t('Climbing discipline')} value={state.discipline} onChange={discipline=>patch({discipline,minimumGrade:'',maximumGrade:'',parent:'',mode:'FLAT'})} options={[{value:'',label:t('All climbing')},{value:'BOULDERING',label:t('Bouldering')},{value:'ROPED',label:t('Roped climbing')}]}/>
        {state.discipline==='ROPED'?<><Select style={{width:'100%'}} aria-label={t('Protection')} value={state.protectionStyle} onChange={protectionStyle=>patch({protectionStyle})} options={['','SPORT','TRAD','MIXED','UNKNOWN'].map(value=>({value,label:value?t(value==='SPORT'?'Sport':value==='TRAD'?'Traditional':value==='MIXED'?'Mixed protection':'Not recorded'):t('All protection styles')}))}/>
          <Space><Input aria-label={t('Minimum pitches')} placeholder={t('Minimum pitches')} type="number" min={1} max={100} value={state.minimumPitches} onChange={e=>patch({minimumPitches:e.target.value})}/>
          <Input aria-label={t('Maximum pitches')} placeholder={t('Maximum pitches')} type="number" min={1} max={100} value={state.maximumPitches} onChange={e=>patch({maximumPitches:e.target.value})}/></Space></>:null}
        {state.discipline?<Space><Input aria-label={t('Minimum grade')} placeholder={t('Minimum grade')} value={state.minimumGrade} onChange={e=>patch({minimumGrade:e.target.value})}/>
          <Input aria-label={t('Maximum grade')} placeholder={t('Maximum grade')} value={state.maximumGrade} onChange={e=>patch({maximumGrade:e.target.value})}/></Space>:null}</>:null}
        <Select style={{width:'100%'}} aria-label={t('Content type')} value={state.kind} onChange={kind=>patch({kind,discipline:'',protectionStyle:'',minimumGrade:'',maximumGrade:'',minimumPitches:'',maximumPitches:'',facilityClimbing:'',facilityBoard:'',parent:'',mode:'FLAT'})} options={['','REGION','AREA','SECTOR','BOULDER','PROBLEM','CLIFF','CLIMBING_FACILITY','ROUTE','PITCH','PARKING','APPROACH'].map(value=>({value,label:value?t(value==='CLIMBING_FACILITY'?'Climbing Gym':value.charAt(0)+value.slice(1).toLowerCase()):t('All types')}))}/>
        {state.kind==='CLIMBING_FACILITY'?<><Select style={{width:'100%'}} aria-label={t('Gym climbing')} value={state.facilityClimbing} onChange={facilityClimbing=>patch({facilityClimbing})} options={Object.entries({'':'All gym climbing',BOULDERING:'Bouldering',ROPED:'Roped climbing',BOTH:'Both bouldering and ropes',BOARDS:'Boards'}).map(([value,label])=>({value,label:t(label)}))}/>
        <Select style={{width:'100%'}} aria-label={t('Training boards')} value={state.facilityBoard} onChange={facilityBoard=>patch({facilityBoard})} options={[{value:'',label:t('All boards')},...Object.entries(facilityBoardLabels).map(([value,label])=>({value,label:t(label)}))]}/></>:null}
        <Select style={{width:'100%'}} aria-label={t('Source')} value={state.source} onChange={source=>patch({source})} options={[{value:'',label:t('All sources')},{value:'ROCKDEV',label:'Rockdev'},{value:'CLIMBING_INGEST',label:'RockIngest'},{value:'ROCKEXPLORER',label:'Rockexplorer'}]}/>
      </Space>
    </Drawer>
    <WorkspacePanel title={t('Search results')} open={searchOpen&&state.view==='map'} onClose={()=>setSearchOpen(false)}>
      {searchResults}
    </WorkspacePanel>
    <WorkspacePanel title={selected?.name??t('Place details')} open={Boolean(state.selected)&&!downloads&&!searchOpen&&!inspectionOpen} onClose={closeSelection}>
      {detailPending?<div role="status" aria-live="polite">{t('Loading…')}</div>:detailError?<Alert type="warning" message={detailError}/>:null}
      {selected?<PlaceDetailContent>
        <ExplorerDetailNavigation item={selected} related={related.items} active={placeTab} onSelect={select} onHighlight={setHighlightedChild}
          onChange={tab=>{setPlaceTab(tab);if(tab==='access'&&selected.kind==='SECTOR'){setAppearance(a=>({...a,parking:true,access:true}));setAccessCameraRequest({placeId:selected.id,key:crypto.randomUUID()});}}}/>
        <DiscoveryProvenance origins={selected.provenance.discoveryOrigins}/>
        {isClimb(selected)||placeTab==='overview'?<><Space wrap><Tag color="green">{t(selected.kind==='CLIMBING_FACILITY'?'Climbing Gym':selected.kind.charAt(0)+selected.kind.slice(1).toLowerCase())}</Tag>{placeCredits(selected).map(credit=><Tag key={credit.label}>{credit.url?<a href={credit.url} target="_blank" rel="noreferrer">{credit.label}</a>:credit.label}</Tag>)}{!isClimb(selected)&&(selected.context?<Tag>{t('Supporting context')}</Tag>:selected.lifecycle&&selected.kind!=='CLIMBING_FACILITY'?<Tag>{stageLabel(selected)}</Tag>:null)}</Space>
        {isClimb(selected)?<GradeSummary item={selected} community={community.data} onChanged={()=>{community.reload();setRefresh(n=>n+1);}}/>:null}
        <section aria-label={t('Description')}><Typography.Title level={5}>{t('Description')}</Typography.Title><div style={{whiteSpace:'pre-wrap'}}><ProblemDescription value={selected.description||t('Not recorded')} references={related.items.filter(p=>p.kind==='PROBLEM').map(p=>({id:p.subjectId,name:p.name}))} onReference={id=>select(explorerReference(selected,id))}/></div></section>
        {/* The guide's own maps of this place only, not its sectors' (user, 2026-11-10). */}
        {['REGION','AREA','SECTOR'].includes(selected.kind)?<SourceMaps maps={sourceMapViews<ExplorerItemV1['media'][number]>(selected.media,m=>sourceMapUrl(m,offlineSnapshot))}/>:null}
        {!isClimb(selected)?<IngestionDetails container={selected.details.container} classification={selected.details.classification} topos={selected.details.topoPreparation}/>:null}
        <ClimbDeliveryDetails nameKnown={selected.details.nameKnown===true} name={selected.name} details={selected.details.climb} media={selected.media} sources={selected.provenance.sources} locationKnown={Boolean(selected.geometry&&!selected.details.sketch&&!selected.details.veryRough)}
          lineKnown={selected.media.some(m=>presentationForMedia(m,(selected.details.topoPresentations as Record<string,unknown>|undefined)?.[m.id])?.routes.some(r=>r.problemId===selected.id))}
          imageUrl={photo=>sourceMapUrl({status:'READY',sha256:photo.sha256},offlineSnapshot)}/>
        {isClimb(selected)&&selected.media.length&&!ClimbDetailsSchema.safeParse(selected.details.climb).success?<ExplorerMedia item={selected} related={related.items} snapshot={offlineSnapshot} onSelect={select}/>:null}
        {isClimb(selected)&&Array.isArray(selected.details.topoPreparation)&&selected.details.topoPreparation.length?<details><summary>{t('Source evidence')}</summary><IngestionDetails topos={selected.details.topoPreparation}/></details>:null}
        <FacilityDetails item={selected}/>
        <ClimbRopedDetails item={selected} related={related.items} onSelect={select}/>
        {selected.kind==='APPROACH'?(selected.details.classification?null:<CatalogApproachRatings item={selected}/>):selected.kind==='CLIMBING_FACILITY'?null:<ExplorerCharacteristics item={selected}/>}
        {isClimb(selected)?<ClimbCommunitySection item={selected} community={community.data} communityError={community.error} user={session.user} offline={offline} onChanged={community.reload}/>:null}
        {!isClimb(selected)&&!selected.geometry?<Alert type="info" message={t('This item has no recorded position. Its parent location is not used as its own.')}/>:null}
        {selected.geometry&&selected.details.sketch===true?<Alert type="warning" message={selected.details.veryRough===true?veryRoughText(VERY_ROUGH_NOTICE,t):t('Drawn from the guide\'s sketch: the arrangement is as drawn, but the real position is not known.')}/>:null}
        {!offline&&!isClimb(selected)?<Button icon={<Download size={17}/>} onClick={()=>setDownloads(true)}>{t('Download this place')}</Button>:null}
        {!isClimb(selected)?<Descriptions size="small" column={1} items={Object.entries(selected.details).filter(([key,value])=>value!==null&&key!=='facility'&&key!=='climb'&&key!=='nameKnown'&&!['container','classification','topoPreparation','disciplineMix'].includes(key)&&!ropedDetailKeys.has(key)&&!/(Id|Ids|sha256|spatial_observation|subject_relation|topoPresentations|topoStates|characteristics|places|sectors|photoOrder|mediaOrder|numberingRevision|numberingPending|connectorRanges)$/u.test(key)).map(([key,value])=>({key,label:t(key.replace(/_/gu,' ')),children:pretty(value)}))}/>:null}

        {Array.isArray(selected.provenance.facts)?<section><Typography.Title level={5}>{t('Source evidence')}</Typography.Title>{selected.provenance.facts.map((raw,index)=>{const fact=raw as {field?:string;value?:unknown;citation?:{sourceText?:string;pageNumber?:number}};return <div key={index}>{fact.field&&!['spatial_observation','subject_relation'].includes(fact.field)?<Typography.Paragraph><strong>{t(fact.field.replace(/_/gu,' '))}</strong>: {pretty(fact.value)}</Typography.Paragraph>:null}{fact.citation?.sourceText?<Typography.Paragraph>{fact.citation.sourceText}{fact.citation.pageNumber!==undefined?` · ${t('Page')} ${fact.citation.pageNumber}`:''}</Typography.Paragraph>:null}</div>;})}</section>:null}
        <Typography.Text type="secondary">{t('Updated')} {new Date(selected.updatedAt).toLocaleString()}</Typography.Text>
        </>:null}
        {!isClimb(selected)&&placeTab==='media'?<>{['BOULDER','CLIFF'].includes(selected.kind)?<ExplorerMedia item={selected} related={related.items} snapshot={offlineSnapshot} onSelect={select}/>:null}
          {related.items.filter(i=>['BOULDER','CLIFF'].includes(i.kind)).map(item=><ExplorerMedia key={item.id} item={item} related={mapItems} snapshot={offlineSnapshot} onSelect={select}/>)}</>:null}
        {!isClimb(selected)&&(placeTab==='access'||placeTab==='overview')?<ExplorerRelated item={selected} showAccess={placeTab==='access'} {...related} onSelect={select} onRoute={coordinate=>{patch({view:'map'});setRouteRequest({coordinate,id:crypto.randomUUID()});}}/>:null}
      </PlaceDetailContent>:null}
    </WorkspacePanel>
    {logbookOpen?<Logbook open onClose={()=>setLogbookOpen(false)} user={session.user} offline={offline} onSelect={select}/>:null}
    {curationOpen?<Curation open onClose={()=>setCurationOpen(false)} onSelect={select}/>:null}
    {guidebooksOpen?<GuidebookPanel open onClose={()=>setGuidebooksOpen(false)} selected={selected} onSelect={id=>{setGuidebooksOpen(false);select(id);}} offlineSnapshot={offlineSnapshot}/>:null}
    <OfflineDownloads open={downloads} onClose={()=>setDownloads(false)} session={session} selected={selected} bounds={bounds} maps={manifest} appearance={appearance} offline={offline} onSelect={id=>{setDownloads(false);select(id);}} offlineSnapshot={offlineSnapshot}/>
  </AppShell></div></PanelBackContext.Provider></ExplorerProvider>;
}
