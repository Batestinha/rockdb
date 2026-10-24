import {Collections} from './Collections.js';
import {readCollectionItems} from './collection-client.js';
import type {CollectionDefinition,CollectionEdition} from '@topomare/rockdb-contracts';
import {mapSourceIntersectsViewport} from '@topomare/rockexplorer/map/coverage';
import {geographyContains} from '@topomare/rockdb-contracts';
import {prepareOfflineApplication} from './application-shell.js';
import {loadExplorerAccess} from './explorer-access.js';
import {navigationCovers} from '@topomare/rockexplorer/map/offline-navigation';
import {navigationAssetUrl,setNavigationPack} from './offline-navigation.js';
import {useEffect,useState} from 'react';
import {Alert,Button,Checkbox,Collapse,Drawer,Empty,Input,List,Progress,Select,Space,Typography} from 'antd';
import {Download,LockKeyhole,Trash2} from 'lucide-react';
import type {BrowserSession} from '@topomare/rockdb-web-ui';
import {platformRequest} from '@topomare/rockdb-web-ui';
import {ExplorerTrailSchema,ExplorerParkingSchema,type ExplorerTrail,type ExplorerParking,GeographicOfflineRegionSchema,NavigationDatasetSchema,type GeographicOfflineRegion,type NavigationDataset,ExplorerItemV1Schema,type ExplorerItemV1} from '@topomare/rockdb-contracts';
import {planTiles} from '@topomare/rockexplorer/map/primitives';
import {Explorer} from './Explorer.js';
import {catalogRequest} from './catalog-request.js';
import {selectedMapSources,tileUrl,type MapManifest,type MapAppearance} from './ExplorerMap.js';
import {activateOffline,checkDevice,createVault,currentVault,deletePrefix,digest,lockVault,record,records,saveRecord,unlockVault,vaultGet,vaultPut,type Device,type SavedPack,type Vault} from './offline-vault.js';
import {t} from './i18n.js';
import {downloadBounds,displayedMinimumZoom} from './offline-coverage.js';
export type OfflineSnapshot={collection?:CollectionDefinition;editionId?:string;coverageParts?:number[][];omittedRegionalDatasets?:string[];trails?:ExplorerTrail[];parkings?:ExplorerParking[];geography?:GeographicOfflineRegion;geographyRegions?:GeographicOfflineRegion[];navigation?:NavigationDataset[];items:ExplorerItemV1[];maps:MapManifest;revision:string;savedAt:string;appearance?:MapAppearance;coverage?:number[];savedMediaSha256?:string[];mediaUrls?:Record<string,string>};
const encoder=new TextEncoder(),size=(bytes:number)=>`${(bytes/1024/1024).toFixed(1)} MB`;
export function OfflineDownloads({open,onClose,session,selected,bounds,maps,appearance,offline,onSelect,offlineSnapshot}:{open:boolean;onClose:()=>void;session:BrowserSession;selected:ExplorerItemV1|null;bounds:number[];maps:MapManifest|null;appearance:MapAppearance;offline:boolean;onSelect:(id:string)=>void;offlineSnapshot?:OfflineSnapshot|undefined}){
  const [devices,setDevices]=useState<Device[]>([]),[packs,setPacks]=useState<SavedPack[]>([]),[pin,setPin]=useState(''),[photos,setPhotos]=useState(true),[detail,setDetail]=useState(15),
    [geography,setGeography]=useState(true),[navigation,setNavigation]=useState(false),[scope,setScope]=useState<'VIEW'|'PLACE'>('VIEW'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[progress,setProgress]=useState(0),[vault,setVault]=useState<Vault|null>(currentVault()),[estimate,setEstimate]=useState('');
  const [edition,setEdition]=useState<CollectionEdition|null>(null);
  const [imagery,setImagery]=useState(true);
  const [omitted,setOmitted]=useState<string[]>([]);
  const reload=async()=>{setDevices((await records<Device>('device:')).filter(d=>d.userId===session.user.id&&!d.revoked));setPacks((await records<SavedPack>('pack:')).filter(p=>p.userId===session.user.id));};
  useEffect(()=>{if(open){void reload();setScope(selected?'PLACE':'VIEW');}},[open,session.user.id,selected?.id]);
  useEffect(()=>{if(vault?.device.userId!==session.user.id){lockVault();setVault(null);}if(vault&&!offline)void checkDevice(vault).catch(e=>{setError(e.message);setVault(null);});},[session.user.id,open]);
  const unlock=async()=>{setBusy(true);setError('');try{const v=devices[0]?await unlockVault(devices[0],pin):await createVault(session,pin);if(!offline)await checkDevice(v);setVault(v);setPin('');await reload();}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
  const plan=async()=>{if(!maps)throw Error('Map layers are unavailable');const query=scope==='PLACE'&&selected?new URLSearchParams({within:selected.id}):new URLSearchParams({bounds:bounds.join(',')});
    const raw=edition?.manifest?{items:await readCollectionItems(edition.manifest,vault,setProgress),revision:edition.manifest.revision}:await catalogRequest('/v1/explorer/offline-manifest?'+query) as {items:unknown[];revision:string};
    const items=raw.items.map(i=>ExplorerItemV1Schema.parse(i));
    const parts=edition?.manifest?.coverageParts??[downloadBounds(items,scope==='PLACE'?selected:null,bounds)];
    if(!parts.length)throw Error('The selected places have no recorded map coverage');
    const coverage=[Math.min(...parts.map(p=>p[0]!)),Math.min(...parts.map(p=>p[1]!)),Math.max(...parts.map(p=>p[2]!)),Math.max(...parts.map(p=>p[3]!))];
    // The saved renderer must overzoom downloaded tiles at higher camera zooms,
    // rather than request detail levels that this pack deliberately excludes.
    const sources=selectedMapSources(maps,appearance).filter(s=>s.offlineAllowed&&(imagery||s.role!=='IMAGERY_BASEMAP')&&parts.some(p=>!s.coverage||mapSourceIntersectsViewport({coverage:s.coverage as GeoJSON.MultiPolygon},{west:p[0],south:p[1],east:p[2],north:p[3]})))
      .map(s=>({...s,minzoom:displayedMinimumZoom(s),maxzoom:Math.min(detail,s.maxzoom)})).filter(s=>s.minzoom<=s.maxzoom),assets:Array<{url:string;fetchUrl?:string;sha?:string;bytes?:number}>=[];
    for(const s of sources)for(const part of parts)for(const tile of planTiles(part,Math.max(0,s.minzoom),Math.min(detail,s.maxzoom),12000)){const url=tileUrl(s,tile.z,tile.x,tile.y);if(!assets.some(a=>a.url===url))assets.push({url});}
    if(assets.length>12000)throw Error('Choose a smaller area or lower detail');
    if(photos)for(const m of items.flatMap(i=>i.media))if(m.status==='READY'&&m.sha256&&!assets.some(a=>a.sha===m.sha256))assets.push({url:'/api/v1/explorer/media/'+m.sha256,...(edition?{fetchUrl:`/api/v1/collection-editions/${edition.id}/media/${m.sha256}`}:{}) ,sha:m.sha256,bytes:m.byteSize!});
    const [west,south,east,north]=coverage;
    const regional=maps.geography?.regional;
    const isRegional=(part:number[])=>!maps.geography||Boolean(regional&&[[part[0],part[1]],[part[0],part[3]],[part[2],part[1]],[part[2],part[3]]].every(p=>geographyContains(regional.coverage,p as [number,number])));
    const regionalArea=parts.every(isRegional);
    const omissions:string[]=[];
    const optional=async<T,>(label:string,requested:boolean,available:boolean,read:()=>Promise<T>,fallback:T):Promise<T>=>{
      if(!requested)return fallback;
      if(available)try{return await read();}catch(error){if([401,403].includes((error as {status?:number}).status??0))throw error;}
      omissions.push(label);return fallback;
    };
    const [trails,parkings]=await Promise.all([
      optional('Trails',appearance.rockdevTrails!==false,regionalArea&&(!maps.geography||regional?.access===true),async()=>{const results=await Promise.all(parts.map(p=>loadExplorerAccess('trails',p.join(','),AbortSignal.timeout(8000))));return {records:[...new Map(results.flatMap(r=>r.records).map(r=>[r.id,r])).values()],limited:results.some(r=>r.limited)};},{records:[] as ExplorerTrail[],limited:false}),
      optional('Parking',appearance.parking!==false,regionalArea&&(!maps.geography||regional?.access===true),async()=>{const results=await Promise.all(parts.map(p=>loadExplorerAccess('parkings',p.join(','),AbortSignal.timeout(8000))));return {records:[...new Map(results.flatMap(r=>r.records).map(r=>[r.id,r])).values()],limited:results.some(r=>r.limited)};},{records:[] as ExplorerParking[],limited:false}),
    ]);
    if(trails.limited||parkings.limited)throw Error('Choose a smaller area to include all parking and Rockdev trails.');
    const searchRegions:GeographicOfflineRegion[]=[];
    for(const [i,part] of parts.entries()){
      const [west,south,east,north]=part;
      const region=await optional(t('Geographic search')+' · '+String(i+1),geography,isRegional(part)&&(!maps.geography||regional?.searchDownloads===true),async()=>GeographicOfflineRegionSchema.parse(await catalogRequest('/v1/explorer/search-region?'+new URLSearchParams({west:String(west),south:String(south),east:String(east),north:String(north)}),{signal:AbortSignal.timeout(8000)})),undefined);
      if(region)searchRegions.push(region);
    }
    const datasets=await optional('Offline navigation',navigation,!maps.geography||regional?.routing===true,async()=>NavigationDatasetSchema.array().max(128).parse(await catalogRequest('/v1/explorer/navigation',{signal:AbortSignal.timeout(8000)})),[]);
    const chosenRoutes=new Map<string,NavigationDataset>();
    for(const [i,part] of parts.entries())if(navigation){const dataset=datasets.filter(d=>navigationCovers(d,[part[0]!,part[1]!])&&navigationCovers(d,[part[2]!,part[3]!])).sort((a,b)=>a.bundle.byteSize-b.bundle.byteSize)[0];
      if(dataset)chosenRoutes.set(dataset.datasetId,dataset);else omissions.push(t('Offline navigation')+' · '+String(i+1));}
    const routeDatasets=[...chosenRoutes.values()];setOmitted(omissions);
    for(const dataset of routeDatasets)for(const [index,asset] of dataset.assets.entries()){const url=navigationAssetUrl(dataset,index);if(!assets.some(a=>a.url===url))assets.push({url,sha:asset.sha256,bytes:asset.byteSize});}
    const search=searchRegions[0];
    const bytes=assets.reduce((n,a)=>n+(a.bytes??80000),0);if(bytes>1024**3)throw Error('Choose a smaller area to keep this download under 1 GB');
    const estimate=await navigator.storage.estimate();if(estimate.quota&&bytes>estimate.quota-(estimate.usage??0))throw Error('Not enough device storage for this area');
    return {collection:edition?.manifest?.definition,editionId:edition?.id,parts,omissions,trails:trails.records,parkings:parkings.records,items,coverage,search,searchRegions,navigation:routeDatasets,maps:{...maps,sources},revision:raw.revision,assets,bytes,fingerprint:await digest(encoder.encode(JSON.stringify({trails:trails.records.map(t=>[t.id,t.revision]),parkings:parkings.records.map(p=>[p.id,p.revision]),query:edition?.id??String(query),sources,detail,photos,imagery,geography,navigation,searchSnapshots:searchRegions.map(r=>r.snapshot.snapshotId),navigationHashes:routeDatasets.map(d=>d.bundle.sha256),revision:raw.revision})))};
  };
  const download=async(resume?:SavedPack)=>{if(!vault)return;setBusy(true);setError('');setProgress(0);try{await checkDevice(vault);const saved=resume?await vaultGet(vault,'download-plan:'+resume.id):null;const p=saved?JSON.parse(new TextDecoder().decode(saved)) as Awaited<ReturnType<typeof plan>>:await plan();setEstimate(`${p.assets.length} ${t('files')} · ~${size(p.bytes)}`);
    const previous=(await records<SavedPack>('pack:')).find(x=>x.userId===session.user.id&&x.deviceId===vault.device.id&&x.fingerprint===p.fingerprint&&!x.complete);
    const pack:SavedPack=resume??previous??{id:crypto.randomUUID(),name:(p.collection?.name??t('Saved map area'))+' · '+new Date().toLocaleString(),userId:session.user.id,deviceId:vault.device.id,complete:false,savedAt:new Date().toISOString(),bytes:0,total:p.assets.length,done:0,fingerprint:p.fingerprint};
    await saveRecord('pack:'+pack.id,pack);
    await vaultPut(vault,'download-plan:'+pack.id,encoder.encode(JSON.stringify(p)));
    await navigator.locks.request('rockdb-download:'+pack.id,async()=>{
      for(let index=0;index<p.assets.length;index++){const a=p.assets[index]!,key='asset:'+pack.id+':'+a.url;
        if(!await vaultGet(vault,key)){const response=await fetch(a.fetchUrl??a.url,{credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(60000),cache:'no-store'});
          if(!response.ok)throw Error(`Download interrupted (${response.status}). Retry to resume.`);
          if(response.headers.get('x-rockdev-imagery')==='partial'){await response.body?.cancel();throw Error('Imagery is incomplete in this area. Retry the download when the source recovers.');}
          const expected=a.sha??response.headers.get('x-content-sha256'),bytes=new Uint8Array(await response.arrayBuffer());
          if(bytes.length>64*1024*1024||a.bytes&&bytes.length!==a.bytes||response.status!==204&&(!expected||await digest(bytes)!==expected))throw Error('Downloaded file integrity check failed');
          const meta=encoder.encode(JSON.stringify({status:response.status,type:response.headers.get('content-type')??'application/octet-stream'})),combined=new Uint8Array(4+meta.length+bytes.length);
          new DataView(combined.buffer).setUint32(0,meta.length);combined.set(meta,4);combined.set(bytes,4+meta.length);await vaultPut(vault,key,combined);pack.bytes+=bytes.length;}
        pack.done=index+1;if(index%10===0)await saveRecord('pack:'+pack.id,pack);setProgress(Math.round(pack.done/Math.max(1,pack.total)*100));
      }
      const snapshot:OfflineSnapshot={...(p.collection?{collection:p.collection}:{}),...(p.editionId?{editionId:p.editionId}:{}),coverageParts:p.parts,omittedRegionalDatasets:p.omissions,trails:p.trails,parkings:p.parkings,...(p.search?{geography:p.search}:{}),geographyRegions:p.searchRegions,navigation:p.navigation,items:p.items,maps:p.maps,appearance,coverage:p.coverage,savedMediaSha256:p.assets.flatMap(a=>a.sha?[a.sha]:[]),revision:p.revision,savedAt:new Date().toISOString()};await vaultPut(vault,'snapshot:'+pack.id,encoder.encode(JSON.stringify(snapshot)));
      await prepareOfflineApplication();pack.complete=true;pack.savedAt=snapshot.savedAt;await saveRecord('pack:'+pack.id,pack);
    });await reload();
    // A browser permission prompt may remain unanswered after the pack is saved.
    // Keep completed downloads usable while persistence is decided separately.
    void navigator.storage.persist().catch(()=>undefined);
  }catch(e){setError(e instanceof Error?e.message:String(e));await reload();}finally{setBusy(false);}};
  return <Drawer title={t('RockDB downloads')} open={open} onClose={onClose} width={Math.min(520,window.innerWidth)}><Space direction="vertical" size="large" style={{width:'100%'}}>
    <Collapse defaultActiveKey={['collections']} items={[{key:'collections',label:t('Collections and guidebooks'),children:<Collections selected={selected} onEdition={setEdition} onSelect={onSelect} {...(offlineSnapshot?{offline:{items:offlineSnapshot.items,...(offlineSnapshot.collection?{definition:offlineSnapshot.collection}:{})}}:{})}/>}]} />
    <Typography.Paragraph>{t('Save places, their access information and selected map layers for this device. Unlock saved data with your device PIN. Offline access lasts up to 30 days.')}</Typography.Paragraph>
    {error?<Alert type="error" message={error}/>:null}
    {omitted.length?<Alert type="info" message={t("Unavailable regional data excluded: {0}",omitted.map(value=>t(value)).join(", "))}/>:null}
    {!vault?<><Input.Password autoComplete="off" inputMode="numeric" aria-label={t('Device PIN')} placeholder={t('Device PIN · 6–12 digits')} value={pin} onChange={e=>setPin(e.target.value)}/><Button icon={<LockKeyhole size={17}/>} loading={busy} onClick={()=>void unlock()}>{devices.length?t('Unlock downloads'):t('Enable offline access')}</Button></>:<>
      <Typography.Text type="secondary">{t('Offline access until')} {new Date(vault.expiry).toLocaleDateString()}</Typography.Text>
      {!offline?<>{edition?.manifest?<Alert type="info" message={t('Download all places in edition: {0}',edition.manifest.definition.name)}/>:null}<Select disabled={Boolean(edition)} aria-label={t('Download area')} value={scope} onChange={setScope} options={[{value:'VIEW',label:t('Current map area')},{value:'PLACE',label:selected?selected.name:t('Select a place first'),disabled:!selected}]}/>
        <Select aria-label={t('Map detail')} value={detail} onChange={setDetail} options={[12,14,15,16].map(value=>({value,label:`${t('Map detail')} ${value}`}))}/><Checkbox checked={photos} onChange={e=>setPhotos(e.target.checked)}>{t('Include photos and topos')}</Checkbox>
        <Checkbox checked={imagery} onChange={e=>setImagery(e.target.checked)}>{t('Include imagery')}</Checkbox>
        <Checkbox checked={geography} onChange={e=>setGeography(e.target.checked)}>{t('Include geographic search (up to 500 km²)')}</Checkbox>
        <Checkbox checked={navigation} onChange={e=>setNavigation(e.target.checked)}>{t('Include offline navigation')}</Checkbox>
        {maps&&selectedMapSources(maps,appearance).some(s=>!s.offlineAllowed)?<Alert type="info" message={t('Some selected layers are available online only and will be excluded.')}/>:null}
        <Space wrap><Button disabled={busy} onClick={()=>{void plan().then(p=>setEstimate(`${p.assets.length} ${t('files')} · ~${size(p.bytes)}`)).catch(e=>setError(e.message));}}>{t('Estimate size')}</Button><Button type="primary" icon={<Download size={17}/>} loading={busy} onClick={()=>void download()}>{t('Download / resume')}</Button></Space>
        {estimate?<Typography.Text>{estimate}</Typography.Text>:null}{busy?<Progress percent={progress}/>:null}</>:null}
      <Button onClick={()=>{lockVault();setVault(null);}}>{t('Lock downloads')}</Button>
      {!offline?<Button danger onClick={()=>{void platformRequest(`/v1/rockdb/offline/devices/${vault.device.id}/revoke`,{method:'POST'}).then(async r=>{if(!r.ok)throw Error('Could not revoke device');vault.device.revoked=true;await saveRecord('device:'+vault.device.id,vault.device);lockVault();setVault(null);await reload();}).catch(e=>setError(e.message));}}>{t('Revoke this device')}</Button>:null}
    </>}
    <List dataSource={packs} locale={{emptyText:<Empty description={t('No saved areas yet.')}/>}} renderItem={p=><List.Item actions={[...(!p.complete&&vault&&!offline?[<Button key="resume" disabled={busy} onClick={()=>void download(p)}>{t('Resume')}</Button>]:[]),<Button key="delete" disabled={busy} icon={<Trash2 size={15}/>} aria-label={t('Delete download {0}',p.name)} onClick={()=>{void(async()=>{await deletePrefix(p.userId+':'+p.deviceId+':asset:'+p.id+':');await deletePrefix(p.userId+':'+p.deviceId+':snapshot:'+p.id);await deletePrefix(p.userId+':'+p.deviceId+':download-plan:'+p.id);await deletePrefix('pack:'+p.id);await reload();})();}}/>]}><List.Item.Meta title={p.name} description={`${p.complete?t('Ready offline'):t('Incomplete · resume download')} · ${size(p.bytes)}`}/></List.Item>}/>
  </Space></Drawer>;
}
export function OfflineUnlock(){
  const [devices,setDevices]=useState<Device[]>([]),[packs,setPacks]=useState<SavedPack[]>([]),[chosen,setChosen]=useState(''),[pin,setPin]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),
    [opened,setOpened]=useState<{session:BrowserSession;snapshot:OfflineSnapshot}|null>(null);
  useEffect(()=>{void Promise.all([records<Device>('device:'),records<SavedPack>('pack:')]).then(([d,p])=>{setDevices(d.filter(v=>!v.revoked));setPacks(p.filter(v=>v.complete));setChosen(p.find(v=>v.complete)?.id??'');});return lockVault;},[]);
  useEffect(()=>{if(!opened)return;const check=async()=>{const vault=currentVault();if(!vault){setOpened(null);setError(t('Offline access expired. Connect to renew it.'));return;}
    try{const r=await platformRequest('/v1/auth/session');if(!r.ok){lockVault();setOpened(null);return;}const session=await r.json() as BrowserSession;
      if(session.user.id!==vault.device.userId){lockVault();setOpened(null);return;}await checkDevice(vault);location.reload();}catch{if(!currentVault()){setOpened(null);setError(t('Offline access expired. Connect to renew it.'));}}};
    const timer=setInterval(()=>{if(!currentVault()){setOpened(null);setError(t('Offline access expired. Connect to renew it.'));}},30000);
    window.addEventListener('online',check);return()=>{clearInterval(timer);window.removeEventListener('online',check);};},[opened]);
  const unlock=async()=>{setBusy(true);setError('');try{const pack=packs.find(p=>p.id===chosen),device=devices.find(d=>d.id===pack?.deviceId);if(!pack||!device)throw Error('Choose a saved area');
    const v=await unlockVault(device,pin),bytes=await vaultGet(v,'snapshot:'+pack.id);if(!bytes)throw Error('Saved area is incomplete');
    const snapshot=JSON.parse(new TextDecoder().decode(bytes)) as OfflineSnapshot;snapshot.items=snapshot.items.map(i=>ExplorerItemV1Schema.parse(i));
    if(snapshot.trails)snapshot.trails=ExplorerTrailSchema.array().max(50000).parse(snapshot.trails);
    if(snapshot.parkings)snapshot.parkings=ExplorerParkingSchema.array().max(50000).parse(snapshot.parkings);
    if(snapshot.geography)snapshot.geography=GeographicOfflineRegionSchema.parse(snapshot.geography);
    if(snapshot.geographyRegions)snapshot.geographyRegions=GeographicOfflineRegionSchema.array().max(1000).parse(snapshot.geographyRegions);
    if(snapshot.navigation)snapshot.navigation=NavigationDatasetSchema.array().max(128).parse(snapshot.navigation);
    await activateOffline(v,pack.id);setNavigationPack(pack.id);
    setOpened({session:{authenticated:true,user:{id:device.userId,displayName:device.displayName}},snapshot});setPin('');
  }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
  if(opened)return <Explorer session={opened.session} offlineSnapshot={opened.snapshot}/>;
  return <div className="offline-unlock"><Typography.Title level={2}>RockDB</Typography.Title><Typography.Paragraph>{t('Unlock a saved area to explore offline.')}</Typography.Paragraph><Space direction="vertical" size="large" style={{width:'100%'}}>
    {error?<Alert type="error" message={error}/>:null}<Select aria-label={t('Saved area')} value={chosen} onChange={setChosen} options={packs.filter(p=>devices.some(d=>d.id===p.deviceId)).map(p=>({value:p.id,label:p.name+' · '+devices.find(d=>d.id===p.deviceId)?.displayName}))}/>
    <Input.Password inputMode="numeric" autoComplete="off" aria-label={t('Device PIN')} value={pin} onChange={e=>setPin(e.target.value)} onPressEnter={()=>void unlock()}/><Button type="primary" loading={busy} onClick={()=>void unlock()}>{t('Unlock downloads')}</Button>
    <Button onClick={()=>location.reload()}>{t('Reconnect')}</Button></Space></div>;
}
