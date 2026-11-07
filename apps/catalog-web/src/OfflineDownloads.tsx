import {readCollectionItems} from './collection-client.js';
import type {CollectionDefinition,CollectionEdition,CollectionRecord} from '@topomare/rockdb-contracts';
import {OfflineAreaPanel} from '@topomare/rockexplorer';
import {assertOfflineCapacity,downloadOfflineAssets,offlineDownloadBytes,planOfflineTiles,type OfflineAsset} from '@topomare/rockexplorer/map/offline-area';
import {mapSourceIntersectsViewport} from '@topomare/rockexplorer/map/coverage';
import {geographyContains} from '@topomare/rockdb-contracts';
import {prepareOfflineApplication} from './application-shell.js';
import {loadExplorerAccess} from './explorer-access.js';
import {navigationCovers} from '@topomare/rockexplorer/map/offline-navigation';
import {navigationAssetUrl,setNavigationPack} from './offline-navigation.js';
import {useEffect,useState} from 'react';
import {Alert,Button,Drawer,Input,Select,Space,Typography} from 'antd';
import {LockKeyhole} from 'lucide-react';
import type {BrowserSession} from '@topomare/rockdb-web-ui';
import {platformRequest} from '@topomare/rockdb-web-ui';
import {ExplorerTrailSchema,ExplorerParkingSchema,type ExplorerTrail,type ExplorerParking,GeographicOfflineRegionSchema,NavigationDatasetSchema,type GeographicOfflineRegion,type NavigationDataset,ExplorerItemV1Schema,type ExplorerItemV1} from '@topomare/rockdb-contracts';
import {Explorer} from './Explorer.js';
import {catalogRequest} from './catalog-request.js';
import {selectedMapSources,tileUrl,type MapManifest,type MapAppearance} from './ExplorerMap.js';
import {activateOffline,checkDevice,createVault,currentVault,deletePrefix,deviceNeedsPin,digest,lockVault,record,records,removeVaultPin,requireVaultPin,saveRecord,unlockVault,vaultGet,vaultPut,type Device,type SavedPack,type Vault} from './offline-vault.js';
import {t} from './i18n.js';
import {downloadBounds,displayedMinimumZoom} from './offline-coverage.js';
export type OfflineSnapshot={collection?:CollectionDefinition;editionId?:string;coverageParts?:number[][];omittedRegionalDatasets?:string[];trails?:ExplorerTrail[];parkings?:ExplorerParking[];geography?:GeographicOfflineRegion;geographyRegions?:GeographicOfflineRegion[];navigation?:NavigationDataset[];items:ExplorerItemV1[];maps:MapManifest;revision:string;savedAt:string;appearance?:MapAppearance;coverage?:number[];savedMediaSha256?:string[];mediaUrls?:Record<string,string>};
const encoder=new TextEncoder(),size=(bytes:number)=>`${(bytes/1024/1024).toFixed(1)} MB`;
export function OfflineDownloads({open,onClose,session,selected,bounds,maps,appearance,offline,onSelect,offlineSnapshot}:{open:boolean;onClose:()=>void;session:BrowserSession;selected:ExplorerItemV1|null;bounds:number[];maps:MapManifest|null;appearance:MapAppearance;offline:boolean;onSelect:(id:string)=>void;offlineSnapshot?:OfflineSnapshot|undefined}){
  const [devices,setDevices]=useState<Device[]>([]),[packs,setPacks]=useState<SavedPack[]>([]),[pin,setPin]=useState(''),[photos,setPhotos]=useState(true),[detail,setDetail]=useState(15),
    [geography,setGeography]=useState(true),[navigation,setNavigation]=useState(false),[scope,setScope]=useState<'VIEW'|'PLACE'>('VIEW'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[progress,setProgress]=useState(0),[vault,setVault]=useState<Vault|null>(currentVault()),[estimate,setEstimate]=useState('');
  const [edition,setEdition]=useState<CollectionEdition|null>(null),[editions,setEditions]=useState<{edition:CollectionEdition;name:string}[]>([]);
  useEffect(()=>{if(!open||offline)return;let stopped=false;(async()=>{const collections=await catalogRequest('/v1/collections') as CollectionRecord[];
    const all=await Promise.all(collections.map(async c=>((await catalogRequest(`/v1/collections/${c.id}/editions`)) as CollectionEdition[]).filter(e=>e.state==='READY'&&e.manifest).map(edition=>({edition,name:c.definition.name}))));
    if(!stopped)setEditions(all.flat());})().catch(()=>{if(!stopped)setEditions([]);});return()=>{stopped=true;};},[open,offline]);
  const [imagery,setImagery]=useState(true);
  const [omitted,setOmitted]=useState<string[]>([]);
  const reload=async()=>{setDevices((await records<Device>('device:')).filter(d=>d.userId===session.user.id&&!d.revoked));setPacks((await records<SavedPack>('pack:')).filter(p=>p.userId===session.user.id));};
  useEffect(()=>{if(open){void reload();setScope(selected?'PLACE':'VIEW');}},[open,session.user.id,selected?.id]);
  useEffect(()=>{if(vault?.device.userId!==session.user.id){lockVault();setVault(null);}if(vault&&!offline)void checkDevice(vault).catch(e=>{setError(e.message);setVault(null);});},[session.user.id,open]);
  // Rockexplorer's offline key policy: the device key opens saved data without a PIN; a PIN is a choice.
  const needsPin=devices[0]?deviceNeedsPin(devices[0]):false;
  const unlock=async(entered?:string)=>{setBusy(true);setError('');try{const v=devices[0]?await unlockVault(devices[0],entered):await createVault(session);if(!offline)await checkDevice(v);setVault(v);setPin('');await reload();}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
  useEffect(()=>{if(open&&!vault&&!busy&&devices[0]&&!needsPin)void unlock();},[open,devices,needsPin]);
  const changePin=async(require:boolean)=>{if(!vault)return;setBusy(true);setError('');try{if(require)await requireVaultPin(vault,pin);else await removeVaultPin(vault,pin);setVault({...vault});setPin('');await reload();}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
  const plan=async()=>{if(!maps)throw Error('Map layers are unavailable');const query=scope==='PLACE'&&selected?new URLSearchParams({within:selected.id}):new URLSearchParams({bounds:bounds.join(',')});
    const raw=edition?.manifest?{items:await readCollectionItems(edition.manifest,vault,setProgress),revision:edition.manifest.revision}:await catalogRequest('/v1/explorer/offline-manifest?'+query) as {items:unknown[];revision:string};
    const items=raw.items.map(i=>ExplorerItemV1Schema.parse(i));
    const parts=edition?.manifest?.coverageParts??[downloadBounds(items,scope==='PLACE'?selected:null,bounds)];
    if(!parts.length)throw Error('The selected places have no recorded map coverage');
    const coverage=[Math.min(...parts.map(p=>p[0]!)),Math.min(...parts.map(p=>p[1]!)),Math.max(...parts.map(p=>p[2]!)),Math.max(...parts.map(p=>p[3]!))];
    // The saved renderer must overzoom downloaded tiles at higher camera zooms,
    // rather than request detail levels that this pack deliberately excludes.
    const sources=selectedMapSources(maps,appearance).filter(s=>s.offlineAllowed&&(imagery||s.role!=='IMAGERY_BASEMAP')&&parts.some(p=>!s.coverage||mapSourceIntersectsViewport({coverage:s.coverage as GeoJSON.MultiPolygon},{west:p[0],south:p[1],east:p[2],north:p[3]})))
      .map(s=>({...s,minzoom:displayedMinimumZoom(s),maxzoom:Math.min(detail,s.maxzoom)})).filter(s=>s.minzoom<=s.maxzoom);
    const assets:OfflineAsset[]=planOfflineTiles(sources,parts,detail,(s,z,x,y)=>tileUrl(s,z,x,y));
    if(photos)for(const m of items.flatMap<import('@topomare/rockdb-contracts').ExplorerItemV1['media'][number]>(i=>i.media))if(m.status==='READY'&&m.sha256&&!assets.some(a=>a.sha===m.sha256))assets.push({url:'/api/v1/explorer/media/'+m.sha256,...(edition?{fetchUrl:`/api/v1/collection-editions/${edition.id}/media/${m.sha256}`}:{}) ,sha:m.sha256,bytes:m.byteSize!});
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
    const bytes=offlineDownloadBytes(assets);await assertOfflineCapacity(bytes);
    return {collection:edition?.manifest?.definition,editionId:edition?.id,parts,omissions,trails:trails.records,parkings:parkings.records,items,coverage,search,searchRegions,navigation:routeDatasets,maps:{...maps,sources},revision:raw.revision,assets,bytes,fingerprint:await digest(encoder.encode(JSON.stringify({trails:trails.records.map(t=>[t.id,t.revision]),parkings:parkings.records.map(p=>[p.id,p.revision]),query:edition?.id??String(query),sources,detail,photos,imagery,geography,navigation,searchSnapshots:searchRegions.map(r=>r.snapshot.snapshotId),navigationHashes:routeDatasets.map(d=>d.bundle.sha256),revision:raw.revision})))};
  };
  const download=async(resume?:SavedPack)=>{if(!vault)return;setBusy(true);setError('');setProgress(0);try{await checkDevice(vault);const saved=resume?await vaultGet(vault,'download-plan:'+resume.id):null;const p=saved?JSON.parse(new TextDecoder().decode(saved)) as Awaited<ReturnType<typeof plan>>:await plan();setEstimate(`${p.assets.length} ${t('files')} · ~${size(p.bytes)}`);
    const previous=(await records<SavedPack>('pack:')).find(x=>x.userId===session.user.id&&x.deviceId===vault.device.id&&x.fingerprint===p.fingerprint&&!x.complete);
    const pack:SavedPack=resume??previous??{id:crypto.randomUUID(),name:(p.collection?.name??t('Saved map area'))+' · '+new Date().toLocaleString(),userId:session.user.id,deviceId:vault.device.id,complete:false,savedAt:new Date().toISOString(),bytes:0,total:p.assets.length,done:0,fingerprint:p.fingerprint};
    await saveRecord('pack:'+pack.id,pack);
    await vaultPut(vault,'download-plan:'+pack.id,encoder.encode(JSON.stringify(p)));
    await navigator.locks.request('rockdb-download:'+pack.id,async()=>{
      const key=(url:string)=>'asset:'+pack.id+':'+url;
      await downloadOfflineAssets(p.assets,{has:async url=>Boolean(await vaultGet(vault,key(url))),put:async(url,response)=>{
        const meta=encoder.encode(JSON.stringify({status:response.status,type:response.type})),combined=new Uint8Array(4+meta.length+response.bytes.length);
        new DataView(combined.buffer).setUint32(0,meta.length);combined.set(meta,4);combined.set(response.bytes,4+meta.length);await vaultPut(vault,key(url),combined);}},
        {start:{done:pack.done,total:pack.total,bytes:pack.bytes},onProgress:async progress=>{pack.done=progress.done;pack.bytes=progress.bytes;if(progress.done%10===0)await saveRecord('pack:'+pack.id,pack);setProgress(Math.round(progress.done/Math.max(1,progress.total)*100));}});
      const snapshot:OfflineSnapshot={...(p.collection?{collection:p.collection}:{}),...(p.editionId?{editionId:p.editionId}:{}),coverageParts:p.parts,omittedRegionalDatasets:p.omissions,trails:p.trails,parkings:p.parkings,...(p.search?{geography:p.search}:{}),geographyRegions:p.searchRegions,navigation:p.navigation,items:p.items,maps:p.maps,appearance,coverage:p.coverage,savedMediaSha256:p.assets.flatMap(a=>a.sha?[a.sha]:[]),revision:p.revision,savedAt:new Date().toISOString()};await vaultPut(vault,'snapshot:'+pack.id,encoder.encode(JSON.stringify(snapshot)));
      await prepareOfflineApplication();pack.complete=true;pack.savedAt=snapshot.savedAt;await saveRecord('pack:'+pack.id,pack);
    });await reload();
    // A browser permission prompt may remain unanswered after the pack is saved.
    // Keep completed downloads usable while persistence is decided separately.
    void navigator.storage.persist().catch(()=>undefined);
  }catch(e){setError(e instanceof Error?e.message:String(e));await reload();}finally{setBusy(false);}};
  return <Drawer title={t('RockDB downloads')} open={open} onClose={onClose} width={Math.min(520,window.innerWidth)}><Space direction="vertical" size="large" style={{width:'100%'}}>
    <Typography.Paragraph>{t('Save places, their access information and selected map layers for this device. Saved data opens on this device without a PIN; you can require one. Offline access lasts up to 30 days.')}</Typography.Paragraph>
    {error?<Alert type="error" message={error}/>:null}
    {omitted.length?<Alert type="info" message={t("Unavailable regional data excluded: {0}",omitted.map(value=>t(value)).join(", "))}/>:null}
    {!vault?<>{needsPin?<Input.Password autoComplete="off" inputMode="numeric" aria-label={t('Device PIN')} placeholder={t('Device PIN · 6–12 digits')} value={pin} onChange={e=>setPin(e.target.value)} onPressEnter={()=>void unlock(pin)}/>:null}<Button icon={<LockKeyhole size={17}/>} loading={busy} onClick={()=>void unlock(needsPin?pin:undefined)}>{devices.length?t('Unlock downloads'):t('Enable offline access')}</Button></>:<>
      <Typography.Text type="secondary">{t('Offline access until')} {new Date(vault.expiry).toLocaleDateString()}</Typography.Text>
      {!offline&&editions.length?<Select aria-label={t('Prepared edition')} value={edition?.id??''} onChange={id=>setEdition(editions.find(e=>e.edition.id===id)?.edition??null)} style={{width:'100%'}}
        options={[{value:'',label:t('Map area')},...editions.map(e=>({value:e.edition.id,label:`${e.name} · ${new Date(e.edition.createdAt).toLocaleString()}`}))]}/>:null}
      {edition?.manifest?<Alert type="info" message={t('Download all places in edition: {0}',edition.manifest.definition.name)}/>:null}
      <Space wrap><Input.Password autoComplete="off" inputMode="numeric" aria-label={t('Device PIN')} placeholder={t('Device PIN · 6–12 digits')} value={pin} onChange={e=>setPin(e.target.value)} style={{width:200}}/>
        {vault.device.keyMode==='PIN'?<Button disabled={busy||!pin} onClick={()=>void changePin(false)}>{t('Remove PIN')}</Button>:<Button disabled={busy||!pin} onClick={()=>void changePin(true)}>{t('Require a PIN')}</Button>}</Space>
      <Typography.Text type="secondary">{t(vault.device.keyMode==='PIN'?'This device asks for its PIN before opening saved data.':'Saved data opens on this device without a PIN.')}</Typography.Text>
      <Button onClick={()=>{lockVault();setVault(null);}}>{t('Lock downloads')}</Button>
      {!offline?<Button danger onClick={()=>{void platformRequest(`/v1/rockdb/offline/devices/${vault.device.id}/revoke`,{method:'POST'}).then(async r=>{if(!r.ok)throw Error('Could not revoke device');vault.device.revoked=true;await saveRecord('device:'+vault.device.id,vault.device);lockVault();setVault(null);await reload();}).catch(e=>setError(e.message));}}>{t('Revoke this device')}</Button>:null}
    </>}
    <OfflineAreaPanel busy={busy} packs={packs} canResume={Boolean(vault&&!offline)} onResume={p=>void download(packs.find(x=>x.id===p.id))}
      onDelete={summary=>{const p=packs.find(x=>x.id===summary.id);if(!p)return;void(async()=>{await deletePrefix(p.userId+':'+p.deviceId+':asset:'+p.id+':');await deletePrefix(p.userId+':'+p.deviceId+':snapshot:'+p.id);await deletePrefix(p.userId+':'+p.deviceId+':download-plan:'+p.id);await deletePrefix('pack:'+p.id);await reload();})();}}
      {...(vault&&!offline?{area:{
        scope:{value:scope,disabled:Boolean(edition),onChange:value=>setScope(value as 'VIEW'|'PLACE'),options:[{value:'VIEW',label:t('Current map area')},{value:'PLACE',label:selected?selected.name:t('Select a place first'),disabled:!selected}]},
        detail:{value:detail,options:[12,14,15,16],onChange:setDetail},
        includes:[{key:'photos',label:t('Include photos and topos'),checked:photos,onChange:setPhotos},{key:'imagery',label:t('Include imagery'),checked:imagery,onChange:setImagery},
          {key:'geography',label:t('Include geographic search (up to 500 km²)'),checked:geography,onChange:setGeography},{key:'navigation',label:t('Include offline navigation'),checked:navigation,onChange:setNavigation}],
        notice:maps&&selectedMapSources(maps,appearance).some(s=>!s.offlineAllowed)?<Alert type="info" message={t('Some selected layers are available online only and will be excluded.')}/>:null,
        estimate,progress,onEstimate:()=>{void plan().then(p=>setEstimate(`${p.assets.length} ${t('files')} · ~${size(p.bytes)}`)).catch(e=>setError(e.message));},onDownload:()=>void download()}}:{})}/>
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
  const chosenDevice=devices.find(d=>d.id===packs.find(p=>p.id===chosen)?.deviceId),needsPin=chosenDevice?deviceNeedsPin(chosenDevice):false;
  const unlock=async(entered?:string)=>{setBusy(true);setError('');try{const pack=packs.find(p=>p.id===chosen),device=devices.find(d=>d.id===pack?.deviceId);if(!pack||!device)throw Error('Choose a saved area');
    const v=await unlockVault(device,entered),bytes=await vaultGet(v,'snapshot:'+pack.id);if(!bytes)throw Error('Saved area is incomplete');
    const snapshot=JSON.parse(new TextDecoder().decode(bytes)) as OfflineSnapshot;snapshot.items=snapshot.items.map(i=>ExplorerItemV1Schema.parse(i));
    if(snapshot.trails)snapshot.trails=ExplorerTrailSchema.array().max(50000).parse(snapshot.trails);
    if(snapshot.parkings)snapshot.parkings=ExplorerParkingSchema.array().max(50000).parse(snapshot.parkings);
    if(snapshot.geography)snapshot.geography=GeographicOfflineRegionSchema.parse(snapshot.geography);
    if(snapshot.geographyRegions)snapshot.geographyRegions=GeographicOfflineRegionSchema.array().max(1000).parse(snapshot.geographyRegions);
    if(snapshot.navigation)snapshot.navigation=NavigationDatasetSchema.array().max(128).parse(snapshot.navigation);
    await activateOffline(v,pack.id);setNavigationPack(pack.id);
    setOpened({session:{authenticated:true,user:{id:device.userId,displayName:device.displayName}},snapshot});setPin('');
  }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
  useEffect(()=>{if(chosenDevice&&!needsPin&&!opened&&!busy&&!error)void unlock();},[chosenDevice?.id,needsPin]);
  if(opened)return <Explorer session={opened.session} offlineSnapshot={opened.snapshot}/>;
  return <div className="offline-unlock"><Typography.Title level={2}>RockDB</Typography.Title><Typography.Paragraph>{t('Unlock a saved area to explore offline.')}</Typography.Paragraph><Space direction="vertical" size="large" style={{width:'100%'}}>
    {error?<Alert type="error" message={error}/>:null}<Select aria-label={t('Saved area')} value={chosen} onChange={setChosen} options={packs.filter(p=>devices.some(d=>d.id===p.deviceId)).map(p=>({value:p.id,label:p.name+' · '+devices.find(d=>d.id===p.deviceId)?.displayName}))}/>
    {needsPin?<Input.Password inputMode="numeric" autoComplete="off" aria-label={t('Device PIN')} value={pin} onChange={e=>setPin(e.target.value)} onPressEnter={()=>void unlock(pin)}/>:null}<Button type="primary" loading={busy} onClick={()=>void unlock(needsPin?pin:undefined)}>{t(needsPin?'Unlock downloads':'Open saved area')}</Button>
    <Button onClick={()=>location.reload()}>{t('Reconnect')}</Button></Space></div>;
}
