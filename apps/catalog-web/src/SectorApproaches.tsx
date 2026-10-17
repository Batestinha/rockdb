import { t } from "./i18n.js";
import { getPreferences } from "./workspace-preferences.js";
import { useWorkspacePreferences } from "./use-workspace-preferences.js";
import {useEffect,useState} from 'react';
import {Alert,Card,Space,Tag,Typography} from 'antd';
import {CatalogSectorAccessV5Schema,type CatalogSectorAccessV5} from '@topomare/rockdb-contracts';
import {catalogRequest} from './catalog-request.js';

export function SectorApproaches({sectorId}:{sectorId:string}){
  useWorkspacePreferences();
  const [access,setAccess]=useState<CatalogSectorAccessV5>(),[error,setError]=useState<string>();
  useEffect(()=>{const controller=new AbortController();setAccess(undefined);setError(undefined);
    void catalogRequest(`/v6/catalog/sectors/${encodeURIComponent(sectorId)}/access`,{signal:controller.signal})
      .then(raw=>{const next=CatalogSectorAccessV5Schema.parse(raw);if(next.sectorId!==sectorId)throw Error('Sector approach identity mismatch');
        if(!controller.signal.aborted)setAccess(next);})
      .catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Sector approaches unavailable');});
    return()=>controller.abort();},[sectorId]);
  if(error)return <Alert type="warning" message={error}/>;
  if(!access?.approaches.length)return null;
  return <section><Typography.Title level={3}>{t("Sector approaches")}</Typography.Title><Space direction="vertical" style={{width:'100%'}}>
    {access.approaches.flatMap(record=>record.approach.owners
      .filter(owner=>owner.sector.kind==='CATALOG'&&owner.sector.catalogEntityId===sectorId)
      .map(owner=>{const path=record.approach.paths.find(item=>item.pathId===owner.pathId)!,arrival=path.coordinates.at(-1)!;
      const preferred=record.preferredPaths.some(item=>item.sectorId===sectorId&&item.pathId===path.pathId);
      const sharedSectors=new Set(record.approach.owners.filter(item=>item.pathId===path.pathId&&item.sector.kind==='CATALOG')
        .map(item=>item.sector.kind==='CATALOG'?item.sector.catalogEntityId:'')).size;
      return <Card key={`${record.entityId}:${path.pathId}`} size="small" title={record.approach.name??t('Unnamed approach')}>
        <Space wrap>{preferred?<Tag color="green">{t("Preferred")}</Tag>:null}
          <Tag>{owner.preferenceTier===null?t("Unranked"):t("Tier {0}", owner.preferenceTier)}</Tag><Tag>{Math.round(path.distanceMetres)} m</Tag>
          {path.characteristics.map(c=><Tag key={c.key}>{c.key==='APPROACH_STEEPNESS'?t("Steepness"):t("Safety")}: {c.value.stars}/3{c.status==='NEEDS_REVIEW'?t(" · Review needed"):''}{'legacyPublication' in c?t(" · Historical rating; observer and observation time unavailable"):''}</Tag>)}
        </Space><Typography.Paragraph>{record.parking.name} → {arrival[1].toFixed(6)}, {arrival[0].toFixed(6)}</Typography.Paragraph>
        {path.notes?<Typography.Paragraph style={{whiteSpace:'pre-wrap'}}>{path.notes}</Typography.Paragraph>:null}
        <Typography.Text type="secondary">{t("Shared with")}{" "}{sharedSectors} {t("Sector")}{sharedSectors===1?'':'s'}</Typography.Text>
      </Card>;}))}
  </Space></section>;
}
