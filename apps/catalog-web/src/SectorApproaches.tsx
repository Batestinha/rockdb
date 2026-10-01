import {useEffect,useState} from 'react';
import {Alert,Card,Space,Tag,Typography} from 'antd';
import {CatalogSectorAccessV4Schema,type CatalogSectorAccessV4} from '@topomare/rockdb-contracts';
import {catalogRequest} from './catalog-request.js';

export function SectorApproaches({sectorId}:{sectorId:string}){
  const [access,setAccess]=useState<CatalogSectorAccessV4>(),[error,setError]=useState<string>();
  useEffect(()=>{const controller=new AbortController();setAccess(undefined);setError(undefined);
    void catalogRequest(`/v5/catalog/sectors/${encodeURIComponent(sectorId)}/access`,{signal:controller.signal})
      .then(raw=>{const next=CatalogSectorAccessV4Schema.parse(raw);if(next.sectorId!==sectorId)throw Error('Sector approach identity mismatch');
        if(!controller.signal.aborted)setAccess(next);})
      .catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Sector approaches unavailable');});
    return()=>controller.abort();},[sectorId]);
  if(error)return <Alert type="warning" message={error}/>;
  if(!access?.approaches.length)return null;
  return <section><Typography.Title level={3}>Sector approaches</Typography.Title><Space direction="vertical" style={{width:'100%'}}>
    {access.approaches.map(record=>{const owner=record.approach.owners.find(o=>o.sector.kind==='CATALOG'&&o.sector.catalogEntityId===sectorId)!;
      const path=record.approach.paths.find(p=>p.pathId===owner.pathId)!,arrival=record.entries.find(e=>path.entryPoint.kind==='CATALOG'&&e.entityId===path.entryPoint.catalogEntityId)!;
      return <Card key={record.entityId} size="small" title={record.approach.name}>
        <Space wrap>{record.preferredSectorIds.includes(sectorId)?<Tag color="green">Preferred</Tag>:null}
          <Tag>{owner.preferenceTier===null?'Unranked':`Tier ${owner.preferenceTier}`}</Tag><Tag>{Math.round(path.distanceMetres)} m</Tag>
          {path.characteristics.map(c=><Tag key={c.key}>{c.key==='APPROACH_STEEPNESS'?'Steepness':'Safety'}: {c.value.stars}/3{c.status==='NEEDS_REVIEW'?' · Review needed':''}{'legacyPublication' in c?' · Historical rating; observer and observation time unavailable':''}</Tag>)}
        </Space><Typography.Paragraph>{record.parking.name} → {arrival.name}</Typography.Paragraph>
        {path.notes?<Typography.Paragraph style={{whiteSpace:'pre-wrap'}}>{path.notes}</Typography.Paragraph>:null}
        <Typography.Text type="secondary">Shared with {record.approach.owners.length} Sector{record.approach.owners.length===1?'':'s'}</Typography.Text>
      </Card>;})}
  </Space></section>;
}
