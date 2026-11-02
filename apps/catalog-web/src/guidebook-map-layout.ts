/** Numbered markers keep their place when they fit; crowded ones move apart with a leader line back. */
export function spreadMarkers(points:readonly {x:number;y:number}[],minimum:number,rounds=60){
  const out=points.map(p=>({...p}));
  for(let round=0;round<rounds;round++){let moved=false;
    for(let i=0;i<out.length;i++)for(let j=i+1;j<out.length;j++){
      const a=out[i]!,b=out[j]!,dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy);if(d>=minimum)continue;
      moved=true;const angle=d>.01?Math.atan2(dy,dx):(i+1)*2.399,push=(minimum-d)/2+.5;
      a.x-=Math.cos(angle)*push;a.y-=Math.sin(angle)*push;b.x+=Math.cos(angle)*push;b.y+=Math.sin(angle)*push;}
    if(!moved)break;}
  return out;
}
