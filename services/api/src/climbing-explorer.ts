import {ClimbingClient,ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';
import type {ClimbingExplorerItem} from '@topomare/rockexplorer/climbing/explorer';
import {ExplorerQueryV1Schema,ExplorerItemV1Schema,ExplorerPageV1Schema,type ExplorerItemV1} from '@topomare/rockdb-contracts';
import type {DatabasePool} from './database.js';
import {ProjectionError} from './rockdev-projection-service.js';

/** Compatibility transport for the viewer. The owner resolves identities,
 * hierarchy, evidence and geometry; only community annotations live here. */
export class ClimbingExplorer{
  constructor(private readonly client:ClimbingClient,private readonly credential:string|undefined,
    private readonly community:Pick<DatabasePool,'query'>){}
  private async read<T>(operation:(credential:string)=>Promise<T>):Promise<T>{
    if(!this.credential)throw new ProjectionError('climbing_authorization_required',401);
    try{return await operation(this.credential);}catch(error){
      if(error instanceof ClimbingTransportError)throw new ProjectionError(error.code,error.status);throw error;
    }
  }
  private async annotate(items:ClimbingExplorerItem[]):Promise<ExplorerItemV1[]>{
    const keys=[...new Set(items.filter(i=>['PROBLEM','ROUTE','PITCH'].includes(i.kind)).map(item=>item.id))];
    const grades=keys.length?(await this.community.query(`SELECT climb_id,grade,source,vote_count FROM community.displayed_grades
      WHERE climb_id=ANY($1::text[]) AND source IN('CONSENSUS','LOCKED') AND grade IS NOT NULL`,[keys])).rows:[];
    const byId=new Map(grades.map(row=>[row.climb_id,row]));
    return items.map(item=>{
      // Consensus gathers retained votes and controls through owner aliases.
      // Never pick an arbitrary old displayed grade when identities converge.
      const grade=byId.get(item.id);
      return ExplorerItemV1Schema.parse({...item,...(grade?{details:{...item.details,officialGradeValue:item.details.gradeValue,
        grade:grade.grade,gradeValue:grade.grade,gradeSource:grade.source,communityVotes:grade.vote_count}}:{})});
    });
  }
  async page(query:unknown){return this.read(async credential=>{
    const page=await this.client.explorerPage(credential,query);
    return ExplorerPageV1Schema.parse({...page,contract:'rockdb.explorer-page.v1',items:await this.annotate(page.items)});
  });}
  async map(query:unknown){
    const q=ExplorerQueryV1Schema.parse(query);
    if(!q.discipline&&!q.protectionStyle&&!q.minimumGrade&&!q.maximumGrade&&!q.minimumPitches&&!q.maximumPitches&&!['ROUTE','PITCH'].includes(q.kind??''))return this.page(q);
    const snapshot=await this.snapshot(q);
    return ExplorerPageV1Schema.parse({schemaVersion:1,contract:'rockdb.explorer-page.v1',items:snapshot.items,total:snapshot.items.length,limit:10000,offset:0,revision:snapshot.revision,unlocated:0});
  }
  async detail(id:string){return this.read(async credential=>{
    for(let attempt=0;attempt<2;attempt++){
      const item=await this.client.explorerDetail(credential,id),evidence=await this.client.evidence(credential,item.id);
      if(item.revision!==evidence.revision)continue;
      return (await this.annotate([{...item,provenance:{...item.provenance,facts:evidence.facts.map(row=>({
        ...row.fact,sourceSystem:row.sourceSystem,sourceId:row.sourceId,sequence:row.sequence,receivedAt:row.receivedAt,
      }))}}]))[0]!;
    }
    throw new ProjectionError('climbing_changed_during_read',409);
  });}
  async snapshot(query:unknown){return this.read(async credential=>{
    const snapshot=await this.client.explorerSnapshot(credential,query);
    return {...snapshot,contract:'rockdb.offline-manifest.v1' as const,items:await this.annotate(snapshot.items)};
  });}
  async exportPage(query:unknown){return this.read(async credential=>{
    const page=await this.client.explorerExportPage(credential,query);return {...page,items:await this.annotate(page.items)};
  });}
  async aliases(id:string){return this.read(credential=>this.client.aliases(credential,id));}
  async media(sha:string){return this.read(async credential=>{const media=await this.client.media(credential,sha);
    if(media.sha256!==sha)throw new ProjectionError('media_integrity',503);return media;});}
  async resolveVisibleDetails(ids:string[]){
    const values=new Map<string,{canonical:string;grade:string|null;gradeSystem:string|null;kind:string}>();
    if(ids.length>1000)throw new ProjectionError('too_many_climb_references',413);
    const resolved=await this.read(credential=>this.client.resolve(credential,ids)),
      annotated=new Map((await this.annotate(resolved.flatMap(item=>item.record?[item.record]:[]))).map(item=>[item.id,item]));
    for(const {id,record:item} of resolved){if(!item)continue;const shown=annotated.get(item.id)!;
      values.set(id,{canonical:item.id,kind:item.kind,grade:typeof shown.details.gradeValue==='string'?shown.details.gradeValue:null,
        gradeSystem:typeof shown.details.gradeSystem==='string'?shown.details.gradeSystem:null});}
    return values;
  }
  async resolveVisible(ids:string[]){return new Map([...(await this.resolveVisibleDetails(ids))].map(([id,value])=>[id,value.canonical]));}
}
