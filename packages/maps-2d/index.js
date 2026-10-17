import maplibregl from 'maplibre-gl';
/** Shared MapLibre lifecycle boundary. Callers own data, permissions and controls. */
export function createMapRenderer(options){return new maplibregl.Map(options);}
// Extracted from Rockdev's map-way-paint.ts. Keep context and detailed roads on
// the same scale in both applications and in saved maps.
export function mapWayWidth(highway,casing=false){
  const scale=['match',highway,['motorway','motorway_link','trunk','trunk_link','primary','primary_link'],1.6,
    ['secondary','secondary_link','tertiary','tertiary_link'],1.4,'track',1.2,1];
  return ['interpolate',['linear'],['zoom'],...[[6,.75,.6],[8,.95,.7],[12,1.7,1.1],[14,2.5,1.4],[18,5,1.8]].flatMap(([zoom,width,edge])=>[zoom,['+',['*',width,scale],casing?edge:0]])];
}
export function geometryBounds(geometry){
  if(!geometry)return null;const points=[];
  const visit=c=>{if(typeof c[0]==='number')points.push(c);else c.forEach(visit);};visit(geometry.coordinates);
  if(!points.length)return null;return points.reduce((b,p)=>[Math.min(b[0],p[0]),Math.min(b[1],p[1]),Math.max(b[2],p[0]),Math.max(b[3],p[1])],[180,90,-180,-90]);
}
/** Deterministic bounded tile plan, also used to estimate and resume downloads. */
export function planTiles(bounds,minzoom,maxzoom,maximum=12000){
  const [w,s,e,n]=bounds;if(!bounds.every(Number.isFinite)||w< -180||e>180||s< -85.051129||n>85.051129||w>=e||s>=n)throw Error('Invalid map bounds');
  const plan=[];const latitudeY=(lat,count)=>(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*count;
  for(let z=minzoom;z<=maxzoom;z++){const count=2**z,clamp=v=>Math.max(0,Math.min(count-1,Math.floor(v)));
    const x0=clamp((w+180)/360*count),x1=clamp((e+180)/360*count),y0=clamp(latitudeY(n,count)),y1=clamp(latitudeY(s,count));
    if(plan.length+(x1-x0+1)*(y1-y0+1)>maximum)throw Error('Choose a smaller area or a lower detail level');
    for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++)plan.push({z,x,y});
  }return plan;
}
