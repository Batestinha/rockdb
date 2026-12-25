import {climbPendingLines,pendingLinesForPhoto} from '@topomare/rockexplorer/climbing/line-presentation';
import type {MarkableField} from '@topomare/rockexplorer/climbing/unverified';
import {guideMark,guideMarkReason,guidePendingLines} from './guide-readings.js';
import {ropedGuide} from './roped-guide.js';
import {ClimbDetailsSchema} from '@topomare/rockexplorer/climbing/climb-details';
import {explorerReference} from '@topomare/rockexplorer/climbing/explorer';
import {frenchRouteRank} from '@topomare/rockexplorer/climbing/route-grades';
import {readFile} from 'node:fs/promises';
import {PROJECT_GRADE_VALUE,gradeLower,isProjectGrade} from '@topomare/rockexplorer/climbing/grade-normalize';
import {documentaryPhotoForMedia,presentationForMedia,type TopoPresentation} from '@topomare/rockexplorer/model';
import {CollectionIndex,collectionApproachRatings,directCharacteristics,fontGradeRank,type CollectionEditionManifest,type CollectionFilter,type ExplorerItemV1} from '@topomare/rockdb-contracts';
import type {GuideMapPlan} from './guidebook-maps.js';
export const escapeHtml=(v:unknown)=>String(v??'').replace(/[&<>"']/gu,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const object=(v:unknown):Record<string,any>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,any>:{};
const dictionary:Record<string,string>={'Field guide':'Guia de campo','Unlocated':'Por localizar','Contents':'Índice','Overview':'Visão geral','Access':'Acesso','Parking':'Estacionamento','Approaches':'Aproximações','Boulders':'Blocos','Problems':'Escaladas','French grade':'Grau francês','Pitches':'Largos','Problem index':'Índice de problemas','Grade index':'Índice por grau','Credits':'Créditos','Reference photo — no verified topo':'Fotografia de referência — sem croqui verificado','Documentary photo':'Fotografia documental','No verified topo or reference photo available':'Sem croqui verificado ou fotografia de referência disponível','Not selected':'Não selecionado','Selected':'Selecionado','Recorded characteristics':'Características registadas','Tide dependent':'Dependente da maré','No direct tide dependency recorded':'Sem dependência direta da maré registada','Landing':'Queda','Highball':'Highball','Not recorded':'Não registado','Distance':'Distância','Steepness':'Inclinação','Safety':'Segurança','Matching approach':'Aproximação correspondente','Continued':'Continuação','Edition':'Edição','Page':'Página','Selection':'Seleção','All':'Todas','Any':'Qualquer','Not':'Não','Within':'Dentro de','Problem text':'Texto do problema','Source':'Fonte','Ancestor':'Antepassado','Font grade':'Grau Font','Present':'Presente','Absent':'Ausente','Restrictions':'Restrições','Coordinate map':'Mapa de coordenadas','North':'Norte','Unlocated problems':'Problemas sem localização','Ready topo':'Croqui verificado','Unavailable problem':'Problema indisponível','p.':'p.','Unnamed boulder':'Bloco sem nome','Other problems':'Outros problemas','Ungraded':'Sem grau','Map data':'Dados do mapa','Imagery was unavailable; vector map shown.':'Ortofotos indisponíveis; mostrado o mapa vetorial.'};
export const guideLabel=(language:'en'|'pt',s:string)=>language==='pt'?dictionary[s]??s:s;
const tagNames:Record<string,string>={LANDING:'Landing',HIGHBALL:'Highball',TIDE_DEPENDENT:'Tide dependent',APPROACH_SAFETY:'Safety',APPROACH_STEEPNESS:'Steepness'};
export function describeCollectionFilter(f:CollectionFilter,language:'en'|'pt',index?:CollectionIndex):string{
 const t=(s:string)=>guideLabel(language,s),name=(id:string)=>index?.items.get(id)?.name??id;
 if(f.type==='ALL'||f.type==='ANY')return f.children.length?`${t(f.type==='ALL'?'All':'Any')}: (${f.children.map(c=>describeCollectionFilter(c,language,index)).join('; ')})`:t(f.type==='ALL'?'All':'Not');
 if(f.type==='NOT')return `${t('Not')}: (${describeCollectionFilter(f.child,language,index)})`;
 if(f.type==='GRADE')return `${t(f.scale==='FRENCH'?'French grade':'Font grade')} ${f.minimum?`${f.minimum.inclusive?'≥':'>'} ${f.minimum.value}`:''} ${f.maximum?`${f.maximum.inclusive?'≤':'<'} ${f.maximum.value}`:''}`.trim();
 if(f.type==='CLIMB_KIND')return f.values.map(t).join(' / ');
 if(f.type==='PROTECTION')return f.values.map(t).join(' / ');
 if(f.type==='PITCH_COUNT')return `${t('Pitches')}: ${f.minimum??1}–${f.maximum??'∞'}`;
 if(f.type==='TAG')return `${t(tagNames[f.key]!)}: ${t(f.present?'Present':'Absent')}${f.stars?' '+f.stars.map(n=>'★'.repeat(n)).join('/') :''}${f.minimumHeightMetres!==undefined?' ≥'+f.minimumHeightMetres+'m':''}`;
 if(f.type==='ANCESTOR_TAG')return `${t('Ancestor')} (${f.kinds.join('/')}): ${describeCollectionFilter(f.criterion,language,index)}`;
 if(f.type==='TEXT')return `${t('Problem text')}: ${f.value}`;
 if(f.type==='SOURCE')return `${t('Source')}: ${f.values.map(v=>v==='ROCKDEV'?'Rockdev':'Rockingest').join(', ')}`;
 if(f.type==='PLACE')return `${t('Within')}: ${f.ids.map(name).join(', ')}`;
 const describe=(w:any):string=>w.type==='ALL'||w.type==='ANY'?`${t(w.type==='ALL'?'All':'Any')} (${w.children.map(describe).join('; ')})`:w.type==='NOT'?`${t('Not')} (${describe(w.child)})`:w.type==='RATING'?`${t(w.field[0].toUpperCase()+w.field.slice(1))} ${w.stars.map((n:number)=>'★'.repeat(n)).join('/')}`:w.type==='DISTANCE'?`${t('Distance')} ${w.minimumMetres??0}–${w.maximumMetres??'∞'}m`:w.value;
 return f.type==='APPROACH'?`${t('Matching approach')}: ${describe(f.where)}`:'';
}
export function verifiedGuideTopo(item:ExplorerItemV1,media:ExplorerItemV1['media'][number],problems:ExplorerItemV1[]):TopoPresentation|undefined{
 // A guide's drawn topo (core 2.7.1) has no drawn routes of its own: it is never a verified guide topo.
 if(media.status!=='READY'||media.kind==='GUIDE_DRAWING'||documentaryPhotoForMedia(item,media))return;const presentation=presentationForMedia({...media,kind:media.kind},object(item.details.topoPresentations)[media.id]);if(!presentation||!presentation.routes.length)return;
 const bySubject=new Map(problems.map(p=>[p.subjectId,p]));
 // Numbers are meaningful only inside this exact document, rendered revision and hash.
 if(presentation.routes.some(route=>{const problem=bySubject.get(route.problemId);
  const original=('publication' in media?media.publication?.originalSha256:undefined)??
    ('imageView' in media?media.imageView?.originalSha256:undefined)??('preparation' in media?media.preparation?.originalSha256:undefined);
  return !problem||pendingLinesForPhoto(climbPendingLines(problem.details.climb),original).length>0||problem.details.topoId!==media.id||problem.details.number!==route.number;}))return;
 return presentation;
}
const anchor=(id:string)=>'p-'+Buffer.from(id).toString('base64url');
/** Whole metres below 1 km, one decimal above. */
export const guideDistance=(metres:number)=>metres<1000?`${Math.round(metres)} m`:`${(metres/1000).toFixed(1)} km`;
// Older Portuguese/French boulder grades sit below 6A; ungraded problems sort last.
const romanGrades:Record<string,string>={'III':'3','III+':'3+','IV-':'4','IV':'4','IV+':'4+','V-':'4+','V':'5','V+':'5+','VI-':'5+'};
/** A project ("Proj", user 2026-11-10) sorts after every ranked grade and before ungraded problems. */
export const PROJECT_GRADE_RANK=Number.MAX_SAFE_INTEGER;
const exactGradeRank=(value:string):number|undefined=>{const rank=fontGradeRank(value);if(rank!==null)return rank;
 const roman=romanGrades[value.trim().toUpperCase()];return roman?fontGradeRank(roman)!:undefined;};
export function guideGradeRank(value:unknown):number{
 if(typeof value!=='string')return Infinity;
 if(isProjectGrade(value))return PROJECT_GRADE_RANK;
 // A range ("3/4", "7C/8A") ranks by its lower grade, as the shared explorer sort does (Rockexplorer gradeLower).
 return exactGradeRank(value)??exactGradeRank(gradeLower(value))??Infinity;
}
/** Rockdev names unnamed places after their coordinates; maps number named places only. */
export const unnamedPlace=(name:string)=>/^\S+ -?\d+\.\d+, ?-?\d+\.\d+$/u.test(name.trim());
const problemToken=/\[\[problem:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]\]/giu;
function coordinate(item:ExplorerItemV1){const g=object(item.geometry);return g.type==='Point'&&Array.isArray(g.coordinates)?g.coordinates as number[]:null;}
export function guideMap(items:ExplorerItemV1[],caption:string,language:'en'|'pt'='en'):string{
 const located=items.flatMap(i=>{const p=coordinate(i);return p&&Number.isFinite(p[0])&&Number.isFinite(p[1])?[{i,p}]:[];});if(!located.length)return '';
 if(located.length>40)return Array.from({length:Math.ceil(located.length/40)},(_,i)=>guideMap([...located.slice(i*40,(i+1)*40).map(p=>p.i),...items.filter(p=>p.kind==='APPROACH')],caption+' · '+(i+1))).join('');
 const west=Math.min(...located.map(n=>n.p[0]!)),east=Math.max(...located.map(n=>n.p[0]!)),south=Math.min(...located.map(n=>n.p[1]!)),north=Math.max(...located.map(n=>n.p[1]!)),mid=(north+south)/2;
 const ratio=Math.max(.15,Math.cos(mid*Math.PI/180)),dx=Math.max(.002,(east-west)*ratio),dy=Math.max(.002,north-south),scale=Math.min(520/dx,260/dy),x=(lon:number)=>40+(lon-west)*ratio*scale,y=(lat:number)=>300-(lat-south)*scale;
 const paths=items.filter(i=>i.kind==='APPROACH').flatMap(i=>{const g=object(i.geometry),lines=g.type==='LineString'?[g.coordinates]:g.type==='MultiLineString'?g.coordinates:[];return Array.isArray(lines)?lines.map(line=>Array.isArray(line)?`<polyline fill="none" stroke="#38493e" stroke-width="1.5" stroke-dasharray="5 2" points="${line.filter(p=>Array.isArray(p)&&p.length>=2).map(p=>`${x(Number(p[0])).toFixed(2)},${y(Number(p[1])).toFixed(2)}`).join(' ')}"/>`:''):[];}).join('');
 let number=0;const keys=new Map(located.filter(({i})=>i.kind==='PARKING'||!unnamedPlace(i.name)).map(({i})=>[i,i.kind==='PARKING'?'P':String(++number)] as const));
 const metresPerPixel=111320/scale,bar=10**Math.floor(Math.log10(150*metresPerPixel)),barPixels=bar/metresPerPixel;
 return `<figure class="map block keep"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 350" role="img" aria-label="${escapeHtml(caption)}"><rect x="1" y="1" width="598" height="348" fill="white" stroke="#b1b7b1"/>${paths}${located.map(({i,p})=>{const key=keys.get(i);return key?`<circle cx="${x(p[0]!)}" cy="${y(p[1]!)}" r="7" fill="white" stroke="#182e20"/><text x="${x(p[0]!)}" y="${y(p[1]!)+3}" text-anchor="middle" font-size="9">${key}</text>`:`<circle cx="${x(p[0]!)}" cy="${y(p[1]!)}" r="2.5" fill="#182e20"/>`;}).join('')}<path d="M560 45V15l-5 9m5-9 5 9" fill="none" stroke="black"/><text x="551" y="59" font-size="11">N</text><path d="M25 327h${barPixels.toFixed(1)}" stroke="black" stroke-width="2"/><text x="25" y="321" font-size="10">${bar>=1000?bar/1000+' km':bar+' m'}</text><text x="590" y="338" text-anchor="end" font-size="9">WGS84 · ${mid.toFixed(4)}°, ${((west+east)/2).toFixed(4)}°</text></svg><figcaption>${escapeHtml(caption)}${keys.size?' · '+[...keys].map(([i,key])=>`${key} ${escapeHtml(i.name)}${guideMark(i,'name',language)}`).join(' · '):''}</figcaption></figure>`;
}
/** Photos are served to the renderer by request routing, not inlined as data URIs, so a guidebook's
 * HTML stays small however many photos it holds. */
export const GUIDEBOOK_MEDIA_ORIGIN='https://guidebook-media.invalid/';
const pointOf=(item:ExplorerItemV1):[number,number]|null=>{const c=coordinate(item);return c&&Number.isFinite(c[0])&&Number.isFinite(c[1])?[c[0]!,c[1]!]:null;};
const approachLines=(item:ExplorerItemV1):[number,number][][]=>{const g=object(item.geometry),lines=g.type==='LineString'?[g.coordinates]:g.type==='MultiLineString'?g.coordinates:[];
 return (Array.isArray(lines)?lines:[]).map(line=>(Array.isArray(line)?line:[]).flatMap((p:unknown)=>Array.isArray(p)&&p.length>=2&&Number.isFinite(Number(p[0]))&&Number.isFinite(Number(p[1]))?[[Number(p[0]),Number(p[1])] as [number,number]]:[])).filter(line=>line.length>1);};
const extentOf=(item:ExplorerItemV1)=>{const e=object(item.extent);return e.type==='Polygon'||e.type==='MultiPolygon'?e as unknown as GuideMapPlan['footprints'][number]['geometry']:undefined;};
function walk(value:unknown,visit:(point:[number,number])=>void){if(!Array.isArray(value))return;if(typeof value[0]==='number'){visit([Number(value[0]),Number(value[1])]);return;}for(const child of value)walk(child,visit);}
/** Which maps a guidebook carries: one per opened sector and one per larger selected place. A map's
 * frame covers everything it shows, the same rule as opening that sector in the app. */
export function guideMapPlans(manifest:CollectionEditionManifest,items:ExplorerItemV1[]):GuideMapPlan[]{
 const index=new CollectionIndex(items),selection=index.evaluate(manifest.definition),selected=new Set(selection.matches.map(m=>m.problemId)),byId=index.items;
 const ancestors=new Set(items.filter(i=>selected.has(i.id)).flatMap(i=>index.ancestors(i).map(a=>a.id)));
 const boulders=items.filter(i=>['BOULDER','CLIFF'].includes(i.kind)&&ancestors.has(i.id)),sectors=items.filter(i=>i.kind==='SECTOR'&&ancestors.has(i.id)),plans:GuideMapPlan[]=[];
 const plan=(key:string,focus:ExplorerItemV1|undefined,shown:ExplorerItemV1[],approaches:ExplorerItemV1[],parkings:ExplorerItemV1[]):void=>{
  let west=Infinity,south=Infinity,east=-Infinity,north=-Infinity;const add=([x,y]:[number,number])=>{west=Math.min(west,x);east=Math.max(east,x);south=Math.min(south,y);north=Math.max(north,y);};
  const siblings=focus?items.filter(i=>i.kind==='SECTOR'&&i.id!==focus.id&&i.parentId===focus.parentId&&extentOf(i)):[];
  const lines=approaches.flatMap(a=>approachLines(a).map((coordinates,n)=>({id:a.id+':'+n,name:a.name,coordinates,connectorRanges:a.details.connectorRanges,
    reconstructedRanges:a.details.reconstructedRanges,unverifiedRanges:a.details.unverifiedRanges,preferred:a.details.preferred===true})));
  const stops=parkings.flatMap(p=>{const at=pointOf(p);return at?[{name:p.name,coordinate:at}]:[];});
  let number=0;const markers=shown.flatMap(i=>{const at=pointOf(i);return at?[unnamedPlace(i.name)?{coordinate:at}:{label:String(++number),coordinate:at}]:[];});
  for(const m of markers)add(m.coordinate);for(const p of stops)add(p.coordinate);for(const l of lines)l.coordinates.forEach(add);
  const footprints=[...(focus&&extentOf(focus)?[focus]:shown.filter(i=>i.kind==='SECTOR'&&extentOf(i))),...siblings].map(i=>({id:i.id,name:i.name,kind:i.kind,geometry:extentOf(i)!,active:i.id===focus?.id,faded:Boolean(focus&&i.id!==focus.id)}));
  if(focus&&extentOf(focus))walk(extentOf(focus)!.coordinates,add);
  if(!Number.isFinite(west))return;
  if(east-west<.0008){east+=.0004;west-=.0004;}if(north-south<.0006){north+=.0003;south-=.0003;}
  plans.push({key,bounds:[west,south,east,north],footprints,lines,parkings:stops,markers});};
 const parkingFor=(approaches:ExplorerItemV1[],scope:ExplorerItemV1[])=>[...new Map([...scope.filter(i=>i.kind==='PARKING'),...approaches.flatMap(r=>{const ref=r.details.parkingId,id=typeof ref==='string'?(ref.includes(':')?ref:explorerReference(r,ref)):null,p=id?byId.get(id):undefined;return p?.kind==='PARKING'?[p]:[];})].map(p=>[p.id,p])).values()];
 for(const id of manifest.definition.places){const root=byId.get(id);if(!root||root.kind==='SECTOR')continue;const scope=index.scope([id]).items,within=sectors.filter(s=>scope.includes(s)),approaches=scope.filter(i=>i.kind==='APPROACH');
  plan('root:'+id,undefined,within.length?within:boulders.filter(b=>scope.includes(b)),approaches,parkingFor(approaches,scope));}
 for(const sector of sectors){const approaches=index.linkedApproaches(sector);plan('sector:'+sector.id,sector,boulders.filter(b=>index.ancestors(b).some(a=>a.id===sector.id)),approaches,parkingFor(approaches,index.scope([sector.id]).items));}
 return plans;
}
export const guideMapMediaKey=(key:string)=>'map-'+Buffer.from(key).toString('base64url');
/** The same accepted photo/line association used by the shared detail view. */
export function guideClimbDrawings(climb:ExplorerItemV1){
 const parsed=ClimbDetailsSchema.safeParse(climb.details.climb);if(!parsed.success)return [];
 return climb.media.filter(m=>m.kind==='PHOTO'&&m.status==='READY'&&m.sha256&&!documentaryPhotoForMedia(climb,m)).flatMap(photo=>{
  const original=('preparation' in photo?photo.preparation?.originalSha256:undefined)??
    ('imageView' in photo?photo.imageView?.originalSha256:undefined)??photo.sha256??undefined;
  const drawings=pendingLinesForPhoto(climbPendingLines(parsed.data),original).length?[]:
    parsed.data.drawings.filter(d=>d.photoId===photo.id&&d.photoSha256===photo.sha256);
  return drawings.length?[{photo,drawings}]:[];});
}
export type GuideMapNotes=ReadonlyMap<string,{fellBackToVector:boolean}>;
export async function guidebookHtml(manifest:CollectionEditionManifest,items:ExplorerItemV1[],media:Map<string,{bytes:Buffer;type:string}>,format:'A4'|'A5',language:'en'|'pt',maps:{plans?:readonly GuideMapPlan[];notes?:GuideMapNotes;attribution?:string}={}){
 const t=(s:string)=>guideLabel(language,s),e=escapeHtml,index=new CollectionIndex(items),selection=index.evaluate(manifest.definition),selectedIds=new Set(selection.matches.map(m=>m.problemId)),selected=items.filter(i=>selectedIds.has(i.id)),routes=new Map(selection.matches.map(m=>[m.problemId,m.approachIds])),byId=index.items;
 const ancestors=new Set(selected.flatMap(i=>index.ancestors(i).map(a=>a.id))),boulders=items.filter(i=>['BOULDER','CLIFF'].includes(i.kind)&&ancestors.has(i.id)),sectors=items.filter(i=>i.kind==='SECTOR'&&ancestors.has(i.id));
 const gradeOf=(i:ExplorerItemV1)=>{const g=i.details.gradeValue??i.details.grade;return typeof g==='string'&&g!=='?'?g:'';};
 const placeName=(i:ExplorerItemV1)=>i.kind==='BOULDER'&&unnamedPlace(i.name)?t('Unnamed boulder'):i.name;
 const marked=(i:ExplorerItemV1,field:MarkableField,key?:string)=>guideMark(i,field,language,key);
 const accessiblePlace=(i:ExplorerItemV1)=>e([placeName(i),guideMarkReason(i,'name',language)].filter(Boolean).join(' · '));
 const label=(i:ExplorerItemV1)=>`${e(placeName(i))}${marked(i,'name')}${['PROBLEM','ROUTE','PITCH'].includes(i.kind)&&gradeOf(i)?' · '+e(gradeOf(i))+marked(i,'grade'):''}`;
 const link=(i:ExplorerItemV1)=>`<a href="#${anchor(i.id)}">${label(i)}</a><span class="page-ref" data-target="${anchor(i.id)}"></span>`;
 const mention=(s:string)=>s.replace(problemToken,(_,id:string)=>{const target=items.find(i=>i.kind==='PROBLEM'&&(i.sourceId.toLowerCase()===id.toLowerCase()||i.subjectId.toLowerCase()===id.toLowerCase()||i.id.toLowerCase().endsWith(id.toLowerCase())));
  return target?`\u0000${target.id}\u0001`:t('Unavailable problem');});
 const text=(s:string,section:string,extra='')=>mention(s).split(/\n\s*\n/u).filter(Boolean).map(p=>`<div class="block prose ${extra}" data-section="${e(section)}"><p>${e(p).replace(/\n/gu,'<br>').replace(/\u0000([^\u0001]+)\u0001/gu,(_,id:string)=>{const target=byId.get(id)!;return selectedIds.has(id)?`<a href="#${anchor(id)}">${e(target.name)}${marked(target,'name')}</a> (${t('p.')} <span class="page-ref" data-target="${anchor(id)}"></span>)`:e(target.name)+marked(target,'name');})}</p></div>`).join('');
 const owner=(p:ExplorerItemV1)=>{const parent=p.parentId?byId.get(p.parentId):undefined;return parent?placeName(parent):'';};
 const indexLink=(p:ExplorerItemV1)=>{const container=p.parentId?byId.get(p.parentId):undefined;return `<a href="#${anchor(p.id)}">${label(p)}${owner(p)?` <span class="owner">— ${e(owner(p))}${container?marked(container,'name'):''}${marked(p,'climb','rockId')}</span>`:''}</a><span class="page-ref" data-target="${anchor(p.id)}"></span>`;};
 const tide=(i:ExplorerItemV1)=>directCharacteristics(i).has('TIDE_DEPENDENT');
 /** Recorded traits only: absent facts stay silent, and a problem states the tide only when it differs from its boulder. */
 const traits=(i:ExplorerItemV1,parent?:ExplorerItemV1)=>{const tags=directCharacteristics(i),parts=[...tags].filter(([key])=>key!=='TIDE_DEPENDENT').map(([key,v])=>`${e(t(tagNames[key]??key.replaceAll('_',' ')))}${typeof v.stars==='number'?' '+e('★'.repeat(v.stars)):''}${typeof v.heightMetres==='number'?' '+v.heightMetres+' m':''}${marked(i,'characteristics',key)}`);
  if(tags.has('TIDE_DEPENDENT')&&(!parent||!tide(parent)))parts.unshift(`<span class="tide">${e(t('Tide dependent'))}</span>${marked(i,'characteristics','TIDE_DEPENDENT')}`);if(parent&&tide(parent)&&!tags.has('TIDE_DEPENDENT'))parts.unshift(e(t('No direct tide dependency recorded')));return parts.length?`<p class="traits">${parts.join(' · ')}</p>`:'';};
 const image=(hash:string)=>media.has(hash)?GUIDEBOOK_MEDIA_ORIGIN+hash:'';
 const originals=(place:ExplorerItemV1)=>place.media.filter(m=>m.kind==='SOURCE_MAP'&&m.status==='READY'&&m.sha256&&media.has(m.sha256)).map(m=>
  `<figure class="block topo keep" data-section="${e(place.name)}"><img src="${image(m.sha256!)}" alt="${accessiblePlace(place)}"/><figcaption class="small">${e(m.attribution)}</figcaption></figure>`).join('');
 const planFor=(key:string)=>maps.plans?.find(p=>p.key===key);
 /** The drawn map, or the coordinate map when this one could not be drawn. */
 const mapBlock=(key:string,shown:ExplorerItemV1[],caption:string,fallback:ExplorerItemV1[])=>{const mediaKey=guideMapMediaKey(key);if(!planFor(key)||!media.has(mediaKey))return guideMap(fallback,caption,language);
  let number=0;const keyed=shown.filter(i=>pointOf(i)&&!unnamedPlace(i.name)).map(i=>`<li><b>${++number}</b><a href="#${anchor(i.id)}">${e(i.name)}${marked(i,'name')}</a><span class="page-ref" data-target="${anchor(i.id)}"></span></li>`).join('');
  const note=maps.notes?.get(key)?.fellBackToVector?`<p class="small">${e(t('Imagery was unavailable; vector map shown.'))}</p>`:'';
  return `<figure class="block map keep"><img src="${GUIDEBOOK_MEDIA_ORIGIN+mediaKey}" alt="${e(caption)}"/>${keyed?`<ol class="map-key">${keyed}</ol>`:''}${note}</figure>`;};
 const blocks:string[]=[];
 const grades=new Map<string,number>();for(const p of selected){const g=gradeOf(p),rank=p.kind==='PROBLEM'?guideGradeRank(g):frenchRouteRank(g)??Infinity,band=guideMarkReason(p,'grade',language)?(language==='pt'?'Grau não verificado':'Unverified grade'):g&&isProjectGrade(g)?PROJECT_GRADE_VALUE:g&&Number.isFinite(rank)?(/^\d/u.test(g)?g[0]!:'≤5'):t('Ungraded');const key=(p.kind==='PROBLEM'?'Font ':'French ')+band;grades.set(key,(grades.get(key)??0)+1);}
 const firstMap=maps.plans?.[0],filterText=manifest.definition.filter.type==='ALL'&&!manifest.definition.filter.children.length?'':describeCollectionFilter(manifest.definition.filter,language,index);
 blocks.push(`<section class="block cover" data-page-start="true"><p class="eyebrow">RockDB · ${t('Field guide')}</p><h1>${e(manifest.definition.name)}</h1>${firstMap&&media.has(guideMapMediaKey(firstMap.key))?`<img class="cover-map" src="${GUIDEBOOK_MEDIA_ORIGIN+guideMapMediaKey(firstMap.key)}" alt=""/>`:''}<p class="cover-stats"><b>${selection.problemCount}</b> ${t('Problems').toLowerCase()} · <b>${boulders.length}</b> ${t('Boulders').toLowerCase()}</p><p class="grades">${[...grades].sort(([a],[b])=>a.localeCompare(b)).map(([band,n])=>`<span><b>${e(band)}</b> ${n}</span>`).join('')}</p><p class="cover-meta">${e(manifest.definition.places.map(id=>byId.get(id)?.name??id).join(' · '))}${filterText?'<br>'+e(filterText):''}<br>${t('Edition')} ${e(new Date(manifest.createdAt).toLocaleDateString(language==='pt'?'pt-PT':'en-GB'))} · ${format}</p></section>`);
 blocks.push(`<div class="block heading" data-page-start="true" data-section="${e(t('Contents'))}"><h1 id="contents">${t('Contents')}</h1></div>`);
 for(const item of [...sectors,...boulders])blocks.push(`<p class="block toc ${item.kind==='SECTOR'?'toc-major':''}">${link(item)}</p>`);
 blocks.push(`<p class="block toc toc-major"><a href="#problem-index">${t('Problem index')}</a><span class="page-ref" data-target="problem-index"></span></p><p class="block toc toc-major"><a href="#grade-index">${t('Grade index')}</a><span class="page-ref" data-target="grade-index"></span></p>`);
 const overviews=manifest.definition.places.flatMap(id=>{const root=byId.get(id);return root&&root.kind!=='SECTOR'?[root]:[];});
 if(overviews.length)blocks.push(`<div class="block heading" data-page-start="true" data-section="${e(t('Overview'))}"><h1>${t('Overview')}</h1></div>`);
 for(const root of overviews){blocks.push(`<div class="block heading"><h2>${e(root.name)}</h2></div>`,text(root.description,root.name),originals(root));const scope=index.scope([root.id]).items,own=sectors.filter(s=>scope.includes(s)),shown=own.length?own:boulders.filter(b=>scope.includes(b));blocks.push(mapBlock('root:'+root.id,shown,root.name,scope.filter(i=>['REGION','AREA','SECTOR','BOULDER','CLIFF','PARKING','APPROACH'].includes(i.kind))));}
 const done=new Set<string>();
 const access=(owner:ExplorerItemV1)=>{const found=index.linkedApproaches(owner),parking=new Map(found.flatMap(r=>{const id=typeof r.details.parkingId==='string'?`rockdev:${r.sourceId}:${r.details.parkingId}`:null,p=id?byId.get(id):null;return p?[[p.id,p] as const]:[]}));
  if(!found.length&&!parking.size)return '';const parts:string[]=[`<div class="block heading access-head" data-section="${e(owner.name)}"><h3>${t('Access')}</h3></div>`];
  for(const p of parking.values()){const c=coordinate(p);parts.push(`<div class="block access-row keep"><span class="badge parking">P</span><div><b>${e(p.name)}${marked(p,'name')}</b>${c?` <span class="coord">${c[1]!.toFixed(5)}, ${c[0]!.toFixed(5)}</span>`:''}</div></div>`,p.description?text(p.description,owner.name,'indent')+marked(p,'description'):'');}
  for(const r of found){const ratings=collectionApproachRatings(r),facts=[...(ratings.distanceMetres?[guideDistance(ratings.distanceMetres)]:[]),...['distance','steepness','safety'].flatMap(key=>ratings[key as 'distance']?[`${t(key[0]!.toUpperCase()+key.slice(1))} ${'★'.repeat(ratings[key as 'distance']!)}`]:[])];
   parts.push(`<div class="block access-row keep" id="${anchor(r.id)}"><span class="badge route">→</span><div><b>${e(r.name||t('Approaches'))}${marked(r,'name')}</b>${facts.length?`<br><span class="facts">${e(facts.join(' · '))}</span>`:''}</div></div>`,r.description?text(r.description,owner.name,'indent')+marked(r,'description'):'');}
  return parts.join('');};
 const problemHead=(p:ExplorerItemV1,b:ExplorerItemV1,number:string,picked:boolean)=>`<div class="block heading problem ${picked?'':'unselected'}" data-section="${e(placeName(b))}"><span class="badge num">${e(number)}</span><div class="problem-title"><h3 id="${picked?anchor(p.id):''}">${e(p.name)}${marked(p,'name')}${gradeOf(p)?` <span class="grade">${e(gradeOf(p))}</span>${marked(p,'grade')}`:''}</h3>${picked?traits(p,b):`<p class="traits">${t('Not selected')}</p>`}</div></div>`;
 // Captioned documentary source photos are independently displayed with their original credit;
 // they are never a verified topo, reference photo of the containing rock, or route ink.
 const documentaryPhotos=(p:ExplorerItemV1,section:string)=>{
  const shown=new Set<string>();
  return p.media.filter(m=>m.kind==='PHOTO'&&m.status==='READY'&&m.sha256&&media.has(m.sha256)&&Boolean(documentaryPhotoForMedia(p,m)))
   .filter(m=>{if(shown.has(m.id))return false;shown.add(m.id);return true;})
   .map(m=>`<figure class="block topo documentary keep" data-section="${e(section)}"><img src="${image(m.sha256!)}" alt="${e(p.name+' · '+t('Documentary photo'))}"/><figcaption class="small">${e(t('Documentary photo'))} · ${e(m.attribution)}</figcaption></figure>`).join('');
 };
 const problemBlock=(p:ExplorerItemV1,b:ExplorerItemV1,number:string)=>{const ids=routes.get(p.id)??[];return problemHead(p,b,number,true)+guidePendingLines(p,language)+
 (p.parentId===b.id?marked(p,'climb','rockId'):'')+(p.description?text(p.description,placeName(b),'indent')+marked(p,'description'):'')+ropedGuide(p,items,language)+documentaryPhotos(p,placeName(b))+(ids.length>1?`<p class="block indent small">${t('Matching approach')}: ${ids.map(id=>{const r=byId.get(id);return r?`<a href="#${anchor(id)}">${e(r.name||t('Approaches'))}</a>`:'';}).join(' · ')}</p>`:'');};
 const renderBoulder=(b:ExplorerItemV1)=>{done.add(b.id);const problems=items.filter(i=>['PROBLEM','ROUTE','PITCH'].includes(i.kind)&&i.parentId===b.id),chosen=problems.filter(i=>selectedIds.has(i.id)),shown=new Set<string>();
  const coords=unnamedPlace(b.name)?pointOf(b):null;let html=`<div class="block heading boulder" data-section="${e(placeName(b))}"><h2 id="${anchor(b.id)}">${e(placeName(b))}${marked(b,'name')}${coords?` <span class="coord">${coords[1].toFixed(5)}, ${coords[0].toFixed(5)}</span>`:''}</h2>${traits(b)}</div>`+text(b.description,placeName(b))+marked(b,'description');
  const verified=b.media.flatMap(m=>{const p=verifiedGuideTopo(b,m,problems);return p&&m.sha256&&media.has(m.sha256)?[{m,p}]:[];});
  const prepared=chosen.flatMap(climb=>guideClimbDrawings(climb).filter(p=>media.has(p.photo.sha256!)).map(p=>({...p,climb})));
  if(verified.length)for(const {m,p} of verified){const external=/^Rockdev\b/u.test(m.attribution)?'':m.attribution,unlabelled=p.routes.some(r=>!r.labelDrawn);
   html+=`<figure class="block topo keep" data-section="${e(placeName(b))}"><img src="${image(m.sha256!)}" alt="${accessiblePlace(b)}"/>${external?`<figcaption class="small">${e(external)}</figcaption>`:''}</figure>`;
   for(const route of p.routes){const problem=problems.find(i=>i.subjectId===route.problemId)!;shown.add(problem.id);const number=`${route.number}${route.labelDrawn?'':'*'}`;html+=selectedIds.has(problem.id)?problemBlock(problem,b,number):problemHead(problem,b,number,false);}
   if(unlabelled)html+=`<p class="block small">* ${language==='pt'?'Número na legenda; sem etiqueta desenhada na imagem.':'Legend number; no number label drawn in the image.'}</p>`;}
  else if(prepared.length){
   const hashes=[...new Set(prepared.map(p=>p.photo.sha256!))];
   for(const hash of hashes){const lines=prepared.filter(p=>p.photo.sha256===hash);
    html+=`<figure class="block topo keep" data-section="${e(placeName(b))}"><div class="prepared-topo"><img src="${image(hash)}" alt="${accessiblePlace(b)}"/><svg viewBox="0 0 1 1" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%" aria-label="Topo">${lines.flatMap(({drawings},i)=>drawings.map(d=>`<polyline points="${d.points.map(p=>`${p.x},${p.y}`).join(' ')}" fill="none" stroke="#ffd700" stroke-width=".004"/><text x="${d.points[0]!.x}" y="${d.points[0]!.y}" fill="#ffd700" stroke="#17201b" stroke-width=".001" font-size=".025">${i+1}</text>`)).join('')}</svg></div><figcaption class="small">${e(lines[0]!.photo.attribution)}</figcaption></figure>`;
    for(const [i,{climb}] of lines.entries())if(!shown.has(climb.id)){shown.add(climb.id);html+=problemBlock(climb,b,String(i+1));}
   }
  }
  else {const photo=b.media.find(m=>m.kind==='PHOTO'&&m.status==='READY'&&m.sha256&&media.has(m.sha256)&&!documentaryPhotoForMedia(b,m));html+=photo?`<figure class="block topo keep" data-section="${e(placeName(b))}"><img src="${image(photo.sha256!)}" alt="${accessiblePlace(b)}"/><figcaption class="small">${t('Reference photo — no verified topo')}</figcaption></figure>`:`<p class="block small">${t('No verified topo or reference photo available')}</p>`;}
  for(const p of chosen.filter(i=>!shown.has(i.id)).sort((x,y)=>Number(x.details.number??Infinity)-Number(y.details.number??Infinity)||x.name.localeCompare(y.name)))html+=problemBlock(p,b,String(p.details.number??'·'));
  return html;};
 for(const sector of sectors){const own=boulders.filter(b=>index.ancestors(b).some(a=>a.id===sector.id));
  blocks.push(`<div class="block heading sector-open" data-page-start="true" data-section="${e(sector.name)}"><h1 id="${anchor(sector.id)}">${e(sector.name)}${marked(sector,'name')}</h1>${traits(sector)}</div>`,text(sector.description,sector.name)+marked(sector,'description'),originals(sector),mapBlock('sector:'+sector.id,own,sector.name,[...own,...index.linkedApproaches(sector),...index.scope([sector.id]).items.filter(i=>i.kind==='PARKING')]),access(sector));
  for(const b of own)if(!done.has(b.id))blocks.push(renderBoulder(b));
  // Core 2.9.0 "Por localizar": the sector's own climbs (on no rock) that have no point of their own stand under their sector,
  // marked as unlocated, instead of after the whole guide with nothing saying where they are.
  const unlocated=selected.filter(p=>p.parentId===sector.id&&!pointOf(p)).sort((a,b)=>a.name.localeCompare(b.name));
  if(unlocated.length){blocks.push(`<div class="block heading unlocated" data-section="${e(sector.name)}"><h2>${e(t('Unlocated'))}</h2></div>`);
   for(const p of unlocated){done.add(p.id);blocks.push(`<div class="block heading problem" data-section="${e(sector.name)}"><div class="problem-title"><h3 id="${anchor(p.id)}">${label(p)}</h3></div>${traits(p)}</div>`,
    text(p.description,sector.name,'indent')+marked(p,'description'),guidePendingLines(p,language),ropedGuide(p,items,language),documentaryPhotos(p,sector.name));}}}
 for(const b of boulders)if(!done.has(b.id))blocks.push(access(b),renderBoulder(b));
 for(const p of selected.filter(p=>!done.has(p.id)&&!index.ancestors(p).some(a=>done.has(a.id))))blocks.push(`<div class="block heading" data-section="${e(p.name)}"><h2 id="${anchor(p.id)}">${label(p)}</h2>${traits(p)}</div>`,text(p.description,p.name)+marked(p,'description'),guidePendingLines(p,language),ropedGuide(p,items,language),documentaryPhotos(p,p.name));
 blocks.push(`<div class="block heading" data-page-start="true" data-section="${e(t('Problem index'))}"><h1 id="problem-index">${t('Problem index')}</h1></div>`);
 for(const p of [...selected].sort((a,b)=>a.name.localeCompare(b.name)||owner(a).localeCompare(owner(b))))blocks.push(`<p class="block toc">${indexLink(p)}</p>`);
 blocks.push(`<div class="block heading" data-page-start="true" data-section="${e(t('Grade index'))}"><h1 id="grade-index">${t('Grade index')}</h1></div>`);
 const grade=(p:ExplorerItemV1)=>guideMarkReason(p,'grade',language)?Infinity:p.kind==='PROBLEM'?guideGradeRank(p.details.gradeValue??p.details.grade):frenchRouteRank(gradeOf(p))??Infinity;let lastGrade:string|undefined;
 for(const p of [...selected].sort((a,b)=>Number(a.kind!=='PROBLEM')-Number(b.kind!=='PROBLEM')||(grade(a)===grade(b)?0:grade(a)<grade(b)?-1:1)||a.name.localeCompare(b.name)||owner(a).localeCompare(owner(b)))){const g=(p.kind==='PROBLEM'?'Font ':'French ')+(guideMarkReason(p,'grade',language)?(language==='pt'?'Grau não verificado':'Unverified grade'):gradeOf(p)||t('Ungraded'));if(g!==lastGrade){lastGrade=g;blocks.push(`<div class="block heading grade-head" data-section="${e(t('Grade index'))}"><h3>${e(g)}</h3></div>`);}blocks.push(`<p class="block toc">${indexLink(p)}</p>`);}
 blocks.push(`<div class="block heading" data-page-start="true" data-section="${e(t('Credits'))}"><h1>${t('Credits')}</h1></div>`);
 const credits=new Set(items.flatMap(i=>[...i.media.map(m=>m.attribution),...((Array.isArray(i.provenance.facts)?i.provenance.facts:[]) as any[]).flatMap(f=>{const c=object(f.citation);return [c.sourceTitle,c.sourceUrl].filter((v):v is string=>typeof v==='string');})]).filter(Boolean));
 // Rockdev's own attributions ("Rockdev · DIRECT · <date>", drawing revisions) collapse into one readable line.
 const dateText=(value:string)=>new Date(value+'T12:00:00Z').toLocaleDateString(language==='pt'?'pt-PT':'en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
 const rockdev=[...credits].filter(c=>/^Rockdev\b/u.test(c)),latest=rockdev.flatMap(c=>c.match(/\d{4}-\d{2}-\d{2}/u)??[]).sort().at(-1);
 if(rockdev.length)blocks.push(`<p class="block">${e(language==='pt'?'Croquis, fotografias e dados: Rockdev':'Topos, photos and data: Rockdev')}${latest?e((language==='pt'?', atualizado a ':', last updated ')+dateText(latest)):''}</p>`);
 for(const credit of credits)if(!rockdev.includes(credit))blocks.push(`<p class="block">${e(credit)}</p>`);
 if(maps.attribution)blocks.push(`<p class="block">${e(t('Map data'))}: ${e(maps.attribution)}</p>`);
 blocks.push(`<p class="block small">RockDB · Topo &amp; Maré · ${t('Edition')} ${e(new Date(manifest.createdAt).toLocaleString(language==='pt'?'pt-PT':'en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/Lisbon'}))} · ${e(manifest.id.slice(0,8))}<br>Noto Sans · Apache License 2.0.</p>`);
 const fonts=await Promise.all(['Regular','Bold'].map(weight=>readFile(new URL(`../assets/guidebook/NotoSans-${weight}.ttf`,import.meta.url))));
 const pageWidth=format==='A5'?148:210,pageHeight=format==='A5'?210:297,side=12,bodyWidth=pageWidth-2*side;
 return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><title>${e(manifest.definition.name)}</title><style>
 @font-face{font-family:Guide;src:url(data:font/ttf;base64,${fonts[0]!.toString('base64')})} @font-face{font-family:Guide;src:url(data:font/ttf;base64,${fonts[1]!.toString('base64')});font-weight:700}
 @page{size:${format} portrait;margin:0}*{box-sizing:border-box}:root{--ink:#17201b;--muted:#5b665f;--rule:#d5dbd6;--accent:#1f4d36;--paper:#f3f5f1}
 html,body{margin:0;color:var(--ink);background:white;font-family:Guide,sans-serif;font-size:${format==='A5'?10:11}pt;line-height:1.36}a{color:inherit;text-decoration:none}
 h1,h2,h3{color:var(--accent);line-height:1.15;margin:0}h1{font-size:${format==='A5'?20:24}pt}h2{font-size:${format==='A5'?14:16}pt}h3{font-size:${format==='A5'?10.5:11.5}pt;color:var(--ink)}p{margin:0 0 1.6mm;overflow-wrap:anywhere}
 .page{width:${pageWidth}mm;height:${pageHeight}mm;padding:14mm ${side}mm 13mm;position:relative;page-break-after:always;overflow:hidden}.page:last-child{page-break-after:auto}.page-body{height:100%;overflow:hidden}
 .running{position:absolute;top:6.5mm;left:${side}mm;right:${side}mm;display:flex;justify-content:space-between;gap:6mm;font-size:7.5pt;color:var(--muted);white-space:nowrap;overflow:hidden}.running span:last-child{color:var(--accent);font-weight:700}
 .footer{position:absolute;bottom:6mm;left:${side}mm;right:${side}mm;display:flex;justify-content:space-between;font-size:7.5pt;color:var(--muted)}.footer span:last-child{font-weight:700;color:var(--ink);font-size:9pt}
 .block{margin-bottom:2mm}.keep{break-inside:avoid}.heading{break-after:avoid}.small{font-size:7.5pt;color:var(--muted)}.indent{margin-left:8.2mm}.coord{font-size:7.5pt;font-weight:400;color:var(--muted);font-variant-numeric:tabular-nums}
 .eyebrow{text-transform:uppercase;letter-spacing:1.2pt;font-size:7.5pt;color:var(--muted);margin:2mm 0 3mm}.cover h1{font-size:${format==='A5'?26:34}pt;margin-bottom:6mm}.cover-map{display:block;width:100%;border-radius:1.5mm;margin-bottom:6mm}.cover-stats{font-size:${format==='A5'?12:14}pt;margin-bottom:3mm}
 .grades{display:flex;flex-wrap:wrap;gap:1.5mm;margin-bottom:5mm}.grades span{background:var(--paper);border-radius:1mm;padding:.6mm 2mm;font-size:8.5pt}.grades b{color:var(--accent)}.cover-meta{font-size:8.5pt;color:var(--muted)}
 .sector-open{border-bottom:.7mm solid var(--accent);padding-bottom:2mm;margin-bottom:3mm}.sector-open .traits{margin:1.2mm 0 0}
 .boulder{margin-top:4mm;padding-top:2mm;border-top:.25mm solid var(--rule)}.boulder .traits{margin:.8mm 0 0}.traits{font-size:8pt;color:var(--muted);margin:.3mm 0 0}.tide{color:#0b5d8f;font-weight:700}
 .topo{margin:1.5mm 0 2.5mm}.topo img{display:block;width:100%;max-height:${format==='A5'?105:165}mm;object-fit:contain;border-radius:1mm}figcaption{margin-top:.8mm}.prepared-topo{position:relative;display:table;margin:auto;max-width:100%}.prepared-topo img{width:auto;max-width:100%}
 .map{margin:0 0 3mm}.map img{display:block;width:100%;border-radius:1mm;border:.2mm solid var(--rule)}.map svg{width:100%;max-height:90mm}.map figcaption{font-size:8pt;font-weight:700}
 .map-key{list-style:none;margin:1.5mm 0 0;padding:0;columns:2;column-gap:5mm;font-size:8pt}.map-key li{display:flex;gap:1.5mm;break-inside:avoid;margin-bottom:.5mm}.map-key b{width:4mm;text-align:right;color:var(--accent);flex:none}.map-key a{flex:1}.map-key .page-ref{color:var(--muted)}
 .badge{flex:none;display:inline-flex;align-items:center;justify-content:center;width:5.6mm;height:5.6mm;border-radius:50%;font-size:8pt;font-weight:700;margin-top:-.2mm}.badge.num{background:var(--accent);color:white}.badge.parking{background:#1d4ed8;color:white}.badge.route{background:var(--paper);color:var(--accent)}
 .access-head{margin:2mm 0 1.2mm}.access-row{display:flex;gap:2.6mm;margin-bottom:1.4mm;font-size:9pt}.facts{font-size:8pt;color:var(--muted)}
 .problem{display:flex;gap:2.6mm;margin:1.8mm 0 .6mm}.problem-title{flex:1;min-width:0}.grade{display:inline-block;background:var(--ink);color:white;border-radius:.8mm;padding:0 1.2mm;font-size:8pt;margin-left:.6mm;vertical-align:.3mm}.unselected{opacity:.55}.unselected .badge.num{background:var(--muted)}.prose p{margin-bottom:1.4mm}.prose.indent{margin-bottom:.8mm}
 .toc{display:flex;justify-content:space-between;gap:4mm;margin-bottom:.9mm;font-size:9pt}.toc-major{font-weight:700;color:var(--accent);margin-top:2mm}.toc .owner{color:var(--muted)}.page-ref{font-variant-numeric:tabular-nums}.page-ref:before{content:attr(data-page)}.grade-head{margin:2.5mm 0 .8mm;border-bottom:.2mm solid var(--rule)}
 .continued{font-size:8pt;color:var(--muted);border-bottom:.2mm solid var(--rule);margin-bottom:2.5mm}.source-blocks{width:${bodyWidth}mm}
 </style></head><body><main class="source-blocks">${blocks.join('')}</main></body></html>`;
}
