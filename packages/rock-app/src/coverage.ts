interface Source {
  id:string; revision:string; role:string; kind:string; offlineAllowed:boolean
  minzoom:number; maxzoom:number; vectorSchema?:string
}
// A pack's save time can be later than the owner observation it contains.
// Prefer one complete revision, never merge old geometry into a new detail.
export function currentFormation<T extends {id:string;kind:string;revision?:number}>(preferred:T,other?:T):T {
  if(!other||preferred.id!==other.id||preferred.kind!==other.kind||
      !['BOULDER','CLIFF'].includes(preferred.kind))return preferred
  const revision=(row:T)=>typeof row.revision==='number'&&Number.isSafeInteger(row.revision)&&row.revision>=0?row.revision:-1
  return revision(other)>revision(preferred)?other:preferred
}
export interface Maps { sources:Source[]; geography?:Record<string,unknown> }
interface Area {
  id:string; parentId?:string
  extent?:{coordinates:unknown}; geometry?:{coordinates:unknown}
  media?:{kind:string;status:string;sha256:string;revisionId?:string;publication?:{imageSha256:string;revisionId:string}}[]
}
function bounds(items:Area[]) {
  const parents=new Set<string>()
  const rows=new Map(items.map(item=>[item.id,item]))
  let parent=items[0]?.parentId
  while(parent && !parents.has(parent)){parents.add(parent);parent=rows.get(parent)?.parentId}
  let west=180,east=-180,south=90,north=-90
  function include(coords:unknown,level=0){
    if(!Array.isArray(coords)||level>5)return
    if(Array.isArray(coords[0])){for(const child of coords)include(child,level+1);return}
    const [lon,lat]=coords
    if(!Number.isFinite(lon)||!Number.isFinite(lat)||Math.abs(lat)>85.05||Math.abs(lon)>180)return
    west=Math.min(west,lon);east=Math.max(east,lon);south=Math.min(south,lat);north=Math.max(north,lat)
  }
  for(const item of items){
    if(!parents.has(item.id)){
      include(item.extent?.coordinates)
      include(item.geometry?.coordinates)
    }
  }
  return {west,east,south,north}
}

// A different pack or recent detail can supersede the point used to
// center this pack. Recompute just its camera, without fetching tiles.
export function savedMaps<T extends Area & {kind:string;revision?:number}>(
  items:T[], current:ReadonlyMap<string,T>, maps:Maps
):Maps {
  if(!maps?.geography?.initialCamera)return maps
  const rows=items.map(row=>currentFormation(row,current.get(row.id)))
  if(!rows.some((row,i)=>row!==items[i] && (items[i]?.geometry||items[i]?.extent)))return maps
  const {west,east,south,north}=bounds(rows)
  const {initialCamera,...rest}=maps.geography
  if(west>east)return {...maps,geography:rest}
  return {...maps,geography:{...rest,initialCamera:{...initialCamera as object,center:[(west+east)/2,(north+south)/2]}}}
}

export function coverage(items:Area[],maps:Maps,recent=false) {
  const sources=maps.sources.filter(s=>s.offlineAllowed===true&&s.kind==='vector'&&s.role==='VECTOR_BASEMAP')
    .sort((a,b)=>Number(b.vectorSchema==='PROTOMAPS')-Number(a.vectorSchema==='PROTOMAPS'))
  const source=sources[0]
  if(!source || ![source.id,source.revision].every(s=>/^[\w.-]{1,240}$/.test(s)&&s!=='.'&&s!=='..') ||
     !Number.isInteger(source.minzoom)||!Number.isInteger(source.maxzoom)||source.minzoom<0||
     source.maxzoom<source.minzoom||source.minzoom>17)throw Error('Offline basemap unavailable')
  const urls=new Set<string>()
  for(const item of items){
    for(const media of item.media??[]){
      if(media.status!=='READY'||!/^[a-f0-9]{64}$/.test(media.sha256))continue
      if(media.kind==='TOPO'&&(!media.publication || media.publication.revisionId!==media.revisionId ||
          media.publication.imageSha256!==media.sha256))continue
      if(['TOPO','PHOTO','IMAGE','SOURCE_MAP','GUIDE_DRAWING'].includes(media.kind))urls.add('/api/v1/explorer/media/'+media.sha256)
    }
  }
  if(urls.size>800)throw Error('Choose a smaller area')
  let {west,east,south,north}=bounds(items)
  // An unlocated selection can still have guide pages, climbs and notices.
  // Never borrow a camera or a tile footprint from its ancestors.
  if(west>east)return {urls,maps:{sources:[],geography:undefined}}
  const maxzoom=Math.min(17,source.maxzoom)
  // Automatic storage follows a visit. Keep tiles close to the opening
  // camera, even for an object with a large outline or shared approach.
  const center:[number,number]=[(west+east)/2,(north+south)/2]
  const zoom=Math.max(source.minzoom,Math.min(14,maxzoom))
  const levels=Array.from({length:maxzoom-source.minzoom+1},(_,i)=>source.minzoom+i)
  if(recent){
    levels.sort((a,b)=>Math.abs(a-zoom)-Math.abs(b-zoom))
    levels.splice(4)
    west=east=center[0]
    south=north=center[1]
  }
  for(const z of levels){
    const n=2**z
    const x=(lon:number)=>Math.floor(n*(lon+180)/360)
    const y=(lat:number)=>Math.floor(n*(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2)
    for(let i=Math.max(0,x(west)-1);i<=Math.min(n-1,x(east)+1);i++){
      for(let j=Math.max(0,y(north)-1);j<=Math.min(n-1,y(south)+1);j++){
        urls.add('/api/v1/explorer/tiles/'+[source.id,source.revision,z,i,j].join('/'))
        if(urls.size>800)throw Error('Choose a smaller area')
      }
    }
  }
  const initialCamera={center,zoom}
  return {urls,maps:{...maps,sources:[{...source,maxzoom}],geography:{...maps.geography,initialCamera}}}
}
