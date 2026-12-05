import {describe,it,expect} from 'vitest';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {ExplorerItemV1Schema,publicExplorerItems} from '@topomare/rockdb-contracts';
import {explorerSourceAssessments,geographicSelectionGeometry,ancestorFrames} from '../src/explorer-hierarchy.js';

const source={sourceDocumentId:'00000000-0000-4000-8000-000000000011',sourceSha256:'a'.repeat(64),scopeSha256:'b'.repeat(64),
 questionKey:'c'.repeat(64),originalsSha256:'d'.repeat(64),sectorId:'sector',evidenceIds:['e']};
const location={key:'loc',element:'location' as const,status:'PENDING' as const,reason:'Current cliff position awaiting review',sourceAssessment:source};
const map={status:'PENDING' as const,reason:'Current guide map awaiting review',source:{...source,questionKey:'e'.repeat(64)}};
const mk=(id:string,kind:ClimbingRecord['kind'],parentId:string|null=null)=>ClimbingRecordSchema.parse({
 id,kind,parentId,revision:1,name:id,description:'',visibility:'PUBLIC',stage:'DEVELOPMENT_ADVANCED',generated:false,
 spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},sources:[],characteristics:[],
 media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
describe('owner scoped pending source geography in Catalog',()=>{
 it('survives real transport and offline cached view; adjacent route has only sector map status, no fake location',()=>{
  const region=mk('region','REGION'),area=mk('area','AREA','region'),sector=mk('sector','SECTOR','area'),cliff=mk('cliff','CLIFF','sector'),
    route=mk('route','ROUTE','cliff'),adjacent=mk('adjacent','ROUTE','cliff'),parking=mk('parking','PARKING');
  sector.container={schemaVersion:1,neighbourEvidenceIds:['e'],boundary:{basis:'UNKNOWN',evidenceIds:[]},guideMaps:map};
  parking.spatial={point:{type:'Point',coordinates:[-9,38]},footprint:null,precision:'PRECISE',horizontalUncertaintyMetres:1,evidenceIds:['p']};
  parking.sectorIds=['sector'];
  route.climb={schemaVersion:1,sectorId:'sector',areaId:'area',regionId:'region',rockId:'cliff',routeId:null,drawings:[],omissions:[],processing:[location]};
  adjacent.climb={...route.climb,processing:[]};
  const index=new ClimbingExplorerIndex([region,area,sector,cliff,route,adjacent,parking].map(record=>({record,updatedAt:'2026-12-05T00:00:00Z'})),new Map(),'1');
  const rows=publicExplorerItems([route,adjacent,sector,cliff,parking].map(r=>ExplorerItemV1Schema.parse(JSON.parse(JSON.stringify(index.item(r.id))))));
  const found=(id:string)=>rows.find(r=>r.id===id)!;
  expect(explorerSourceAssessments(found('route')).map(p=>p.element)).toEqual(['location','container_maps']);
  expect(explorerSourceAssessments(found('adjacent')).map(p=>p.element)).toEqual(['container_maps']);
  expect(explorerSourceAssessments(found('sector')).map(p=>p.element)).toEqual(['container_maps']);
  expect(geographicSelectionGeometry(found('route'))).toBeUndefined();
  expect(ancestorFrames(found('cliff'))).toBe(false);
  expect(found('parking').geometry).toEqual(parking.spatial.point);
 });
});
