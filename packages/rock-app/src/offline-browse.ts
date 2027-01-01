import {reviewedDistrict} from '@topomare/rockexplorer/climbing/explorer-administration'
import {facetMatcher,facets,qualityOrder} from '@topomare/rockexplorer/climbing/explorer-filters'
import {includePath,treeLevel} from '@topomare/rockexplorer/climbing/explorer-tree'
import {byMatches,byRelevance,compareNames,explorerSearch,isMachinePlace,matchesBySector,placeNotKnown} from '@topomare/rockexplorer/climbing/explorer-browse'
import {gradeRank} from '@topomare/rockexplorer/climbing/grade-normalize'
import {frenchRouteRank} from '@topomare/rockexplorer/climbing/route-grades'

export interface SavedRow {
  id:string; kind:string; name:string; parentId?:string|null; description?:string; source?:string; hasProblems?:boolean
  provenance?:{aliases?:string[]}; path?:{id:string;name:string;kind:string}[]; details?:Record<string,unknown>
}
// Saved rows already carry the nearest signed decision. Resolve literal
// record paths first, including existing aliases with district-like IDs.
export function withinSaved(rows:SavedRow[],within:string|null){
  if(!within)return ()=>true
  const root=rows.find(row=>row.id===within)??rows.find(row=>{
    const aliases=row.provenance?.aliases
    return Array.isArray(aliases)&&aliases.includes(within)
  })
  if(!root&&/^(country|region):/.test(within))return (row:SavedRow)=>reviewedDistrict(row,within)===true
  const id=root?.id??within
  return (row:SavedRow)=>row.id===id||!!row.path?.some(n=>n.id===id)
}
const roped=(kind:string)=>['ROUTE','PITCH'].includes(kind)
function rank(row:SavedRow){
  const value=row.details?.gradeValue
  return typeof value==='string'?(roped(row.kind)?frenchRouteRank(value):gradeRank(value)):undefined
}
function filtered(row:SavedRow,p:URLSearchParams){
  const discipline=p.get('discipline'),style=p.get('protectionStyle')
  if(discipline==='BOULDERING'&&row.kind!=='PROBLEM'||discipline==='ROPED'&&!roped(row.kind))return false
  if(style&&(row.details?.protectionStyle??(roped(row.kind)?'UNKNOWN':undefined))!==style)return false
  const scale=discipline==='ROPED'?frenchRouteRank:gradeRank,own=rank(row)
  const low=p.get('minimumGrade'),high=p.get('maximumGrade')
  if((low||high)&&(own===undefined||low&&own<(scale(low)??0)||high&&own>(scale(high)??Infinity)))return false
  const few=p.get('minimumPitches'),many=p.get('maximumPitches'),pitches=row.details?.pitchCount
  return !(few||many)||typeof pitches==='number'&&(!few||pitches>=Number(few))&&(!many||pitches<=Number(many))
}
/** A saved area answers with the owner's own search, filters, order and counts by sector. */
export function browseList<T extends SavedRow>(rows:T[],all:T[],p:URLSearchParams):{items:T[];matches?:number;unplaced?:number}{
  const directPlaces=p.get('browse')==='true'&&(p.get('mode')??'FLAT')==='FLAT'&&p.get('outline')!=='true'&&!p.has('related')&&!p.has('group')
  const search=explorerSearch(p.get('q')??'',{directPlaces}),sort=p.get('sort')??'NAME'
  const known=new Map(all.map(row=>[row.id,row]))
  const accepts=facetMatcher(Object.fromEntries(p),id=>known.get(id))
  const found=rows.flatMap(row=>{
    if(row.details?.routeHistory||!includePath(row,!!search,p.get('kind')??undefined))return []
    if(p.get('browse')==='true'&&isMachinePlace(row)||p.get('placeUnknown')==='true'&&!placeNotKnown(row)||!filtered(row,p)||!accepts(row)||p.has('source')&&row.source!==p.get('source'))return []
    const place=search?search(row,row.description??''):0
    return place===null?[]:[{row,rank:place}]
  })
  if(p.get('outline')==='true'){
    const filtered=['q','source','kind','discipline','protectionStyle','minimumGrade','maximumGrade','minimumPitches','maximumPitches','bounds','facilityClimbing','facilityBoard',...facets].some(key=>p.has(key))
    return treeLevel(found.map(f=>f.row),id=>known.get(id),{search:!!search,kind:p.get('kind')??undefined,parent:p.get('parent'),within:p.get('within'),filtered,hideEmpty:p.get('hideEmptyBoulders')==='true'})
  }
  if(p.get('group')==='SECTOR'){
    const {groups,matches,unplaced}=matchesBySector(found.map(f=>f.row),p.get('kind')??undefined)
    // A saved place may leave out the sector above it. Its climbs are then counted without one.
    const saved=groups.flatMap(g=>{const row=known.get(g.id);return row?[{...g,name:row.name,row}]:[]}).sort(byMatches)
    return {items:saved.map(g=>({...g.row,details:{...g.row.details,matches:g.matches}})),matches,
      unplaced:unplaced+groups.filter(g=>!known.has(g.id)).reduce((n,g)=>n+g.matches,0)}
  }
  const last=Number.MAX_SAFE_INTEGER
  if(search&&sort==='NAME')found.sort((a,b)=>byRelevance({...a.row,rank:a.rank},{...b.row,rank:b.rank}))
  else if(sort==='GRADE')found.sort((a,b)=>(rank(a.row)??last)-(rank(b.row)??last)||compareNames(a.row.name,b.row.name))
  else if(sort==='QUALITY')found.sort((a,b)=>qualityOrder(b.row.details)-qualityOrder(a.row.details)||compareNames(a.row.name,b.row.name))
  return {items:found.map(f=>f.row)}
}
