import {renderToStaticMarkup} from 'react-dom/server';
import {beforeEach,describe,expect,it} from 'vitest';
import {ExplorerItemV1Schema} from '@topomare/rockdb-contracts';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {CatalogRecordDetail} from '../src/ClimbDetail.js';
import type {OfflineSnapshot} from '../src/OfflineDownloads.js';
import {publishPreferences} from '../src/workspace-preferences.js';

const id=(n:number)=>'40000000-0000-4000-8000-'+String(n).padStart(12,'0');
const original='a'.repeat(64),processed='b'.repeat(64);
const record=(n:number,kind:ClimbingRecord['kind'],name:string,parentId:string|null,extra:Partial<ClimbingRecord>={})=>
  ClimbingRecordSchema.parse({id:id(n),kind,name,parentId,revision:2,description:'',visibility:'PUBLIC',stage:'DEVELOPMENT_ADVANCED',
    generated:false,spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
    grade:null,characteristics:[],sources:[],media:[],establishment:[],sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null,...extra});

function ownerItem(verified=true,host=4){
  const climbs=[record(5,'PROBLEM','Low traverse',id(4),{grade:{system:'Font',value:'6B'}}),
    record(6,'ROUTE','Thin crack',id(4),{grade:{system:'French',value:'6b'}})];
  const common={provider:'ROCKDEV' as const,status:'READY' as const,mimeType:'image/png',byteSize:512,revision:1,problemIds:climbs.map(c=>c.id)};
  const photo={...common,id:id(7),assetId:id(7),kind:'PHOTO' as const,sha256:original};
  const topo={...common,id:id(8),assetId:id(8),versionId:id(9),kind:'TOPO' as const,sha256:processed,
    ...(verified?{publication:{contract:'rocksuite.topo-publication.v2' as const,renderer:'rocksuite.topo-renderer.v2' as const,viewId:photo.id,
      revisionId:id(9),imageSha256:processed,photoSha256:original,originalSha256:original,preparationEvidenceId:null,verificationEvidenceId:id(10),
      expectedClimbIds:climbs.map(c=>c.id),routes:climbs.map((c,i)=>({climbId:c.id,kind:c.kind as 'PROBLEM'|'ROUTE',number:i+1,
        start:[10+i*40,99] as [number,number],color:'#ff5588',inkPixels:16,labelDrawn:true as const}))}}:{})};
  const records=[record(1,'REGION','Region',null),record(2,'AREA','Area',id(1)),record(3,'SECTOR','Sector',id(2)),
    record(4,'CLIFF','Mixed rock',id(3),{media:[photo,{...photo,id:id(11)},topo]}),record(12,'BOULDER','Neighbour',id(3)),...climbs];
  const index=new ClimbingExplorerIndex(records.map(r=>({record:r,updatedAt:'2026-11-01T00:00:00Z'})),new Map(),'v2');
  return ExplorerItemV1Schema.parse(index.item(id(host)));
}
const render=(item:ReturnType<typeof ownerItem>,snapshot?:OfflineSnapshot)=>renderToStaticMarkup(
  <CatalogRecordDetail item={item} section="climbing" snapshot={snapshot} onSelect={()=>{}} onSection={()=>{}}/>);

describe('canonical topo display on the physical rock',()=>{
  beforeEach(()=>publishPreferences({language:'en'}));
  it('renders one owner publication for a problem and route and retains its collapsed original',()=>{
    const html=render(ownerItem());
    expect(html.match(/class="rockexplorer-topo-card"/g)).toHaveLength(1);
    expect(html).toContain('/api/v1/explorer/media/'+processed);
    expect(html).toContain('/api/v1/explorer/media/'+original);
    expect(html).toContain('<details class="rockexplorer-topo-original">');
    expect(html).toContain('Low traverse');expect(html).toContain('Thin crack');
    expect(html).toContain('<li value="1">');expect(html).toContain('<li value="2">');
    expect(html).not.toContain('<polyline ');
  });
  it('keeps an original photo visible while an unverified export is withheld',()=>{
    const html=render(ownerItem(false));
    expect(html).toContain('/api/v1/explorer/media/'+original);
    expect(html).not.toContain(processed);
    expect(html).not.toContain('<polyline ');
  });
  it('does not borrow images or climbs from a neighbour in the same sector',()=>{
    const html=render(ownerItem(true,12));
    expect(html).not.toContain(original);expect(html).not.toContain(processed);expect(html).not.toContain('Thin crack');
  });
  it('fetches only the images included in an offline download',()=>{
    const snapshot={savedMediaSha256:[original],mediaUrls:{[original]:'blob:stored-original'}} as OfflineSnapshot;
    const html=render(ownerItem(),snapshot);
    expect(html).toContain('blob:stored-original');expect(html).not.toContain('/api/v1/explorer/media/');
  });
  it('requests a refresh for a saved item without an owner view',()=>{
    const item={...ownerItem(),view:undefined};
    expect(render(item)).toContain('Refresh this saved place');
  });
});
