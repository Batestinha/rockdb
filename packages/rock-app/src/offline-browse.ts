import {byMatches,byRelevance,compareNames,explorerSearch,isMachinePlace,matchesBySector,placeNotKnown,statedQuality} from '@topomare/rockexplorer/climbing/explorer-browse'
import {gradeRank} from '@topomare/rockexplorer/climbing/grade-normalize'
import {frenchRouteRank} from '@topomare/rockexplorer/climbing/route-grades'

export interface SavedRow {
  id:string; kind:string; name:string; parentId?:string|null; description?:string
  path?:{id:string;name:string;kind:string}[]; details?:Record<string,unknown>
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
  const search=explorerSearch(p.get('q')??''),sort=p.get('sort')??'NAME'
  const found=rows.flatMap(row=>{
    if(p.get('browse')==='true'&&isMachinePlace(row)||p.get('placeUnknown')==='true'&&!placeNotKnown(row)||!filtered(row,p))return []
    const place=search?search(row,row.description??''):0
    return place===null?[]:[{row,rank:place}]
  })
  if(p.get('group')==='SECTOR'){
    const {groups,matches,unplaced}=matchesBySector(found.map(f=>f.row),p.get('kind')??undefined),known=new Map(all.map(row=>[row.id,row]))
    // A saved place may leave out the sector above it. Its climbs are then counted without one.
    const saved=groups.flatMap(g=>{const row=known.get(g.id);return row?[{...g,name:row.name,row}]:[]}).sort(byMatches)
    return {items:saved.map(g=>({...g.row,details:{...g.row.details,matches:g.matches}})),matches,
      unplaced:unplaced+groups.filter(g=>!known.has(g.id)).reduce((n,g)=>n+g.matches,0)}
  }
  const last=Number.MAX_SAFE_INTEGER
  if(search&&sort==='NAME')found.sort((a,b)=>byRelevance({...a.row,rank:a.rank},{...b.row,rank:b.rank}))
  else if(sort==='GRADE')found.sort((a,b)=>(rank(a.row)??last)-(rank(b.row)??last)||compareNames(a.row.name,b.row.name))
  else if(sort==='QUALITY')found.sort((a,b)=>(statedQuality(b.row.details?.characteristics)??-1)-(statedQuality(a.row.details?.characteristics)??-1)||compareNames(a.row.name,b.row.name))
  return {items:found.map(f=>f.row)}
}
