import {join} from 'node:path';
import {save} from './core.mjs';
/** One diagnostic gesture after the unprofiled samples, only when they miss the
 * frame budget. Never include this instrumented gesture in acceptance timings. */
export async function profileSlowPan(context,page,output,app){
  const state=await page.evaluate(async()=>{
    let map;
    for(let node=document.querySelector('canvas.maplibregl-canvas');node&&!map;node=node.parentElement){
      const key=Object.keys(node).find(k=>k.startsWith('__reactFiber$'));let fiber=key&&node[key];
      for(;fiber&&!map;fiber=fiber.return)for(let hook=fiber.memoizedState;hook;hook=hook.next){
        const value=hook.memoizedState?.current;if(value?.getStyle&&value?.getSource){map=value;break;}
      }
    }
    if(!map)return {mapFound:false};
    const style=map.getStyle(),updates={},restore=[];let renders=0;
    const rendered=()=>{renders++;};map.on('render',rendered);
    for(const id of Object.keys(style.sources)){
      const source=map.getSource(id);if(!source?.setData)continue;const original=source.setData;
      source.setData=function(...args){updates[id]=(updates[id]??0)+1;return original.apply(this,args);};restore.push(()=>{source.setData=original;});
    }
    try{
      await new Promise(resolve=>setTimeout(resolve,1000));
      return {mapFound:true,zoom:map.getZoom(),canvas:{width:map.getCanvas().width,height:map.getCanvas().height},idleRenders:renders,idleSourceUpdates:updates,
        layers:style.layers.filter(layer=>layer.layout?.visibility!=='none').map(layer=>({id:layer.id,type:layer.type,source:layer.source})),
        sources:Object.entries(style.sources).map(([id,s])=>({id,type:s.type,features:s.type==='geojson'&&s.data?.features?.length,
          tiles:Object.keys(map.style.sourceCaches?.[id]?._tiles??{}).length}))};
    }finally{restore.forEach(action=>action());map.off('render',rendered);}
  });
  await save(join(output,app+'-map-diagnostic.json'),state);
  const cdp=await context.newCDPSession(page),box=await page.locator('canvas.maplibregl-canvas').boundingBox();
  try{
    await cdp.send('Profiler.enable');await cdp.send('Profiler.start');
    await page.mouse.move(box.x+box.width*.6,box.y+box.height*.65);await page.mouse.down();
    for(let step=1;step<=30;step++){await page.mouse.move(box.x+box.width*(.6-.3*step/30),box.y+box.height*.65);await page.waitForTimeout(16);}
    await page.mouse.up();const {profile}=await cdp.send('Profiler.stop');await save(join(output,app+'-pan-diagnostic.cpuprofile'),profile);
  }finally{await cdp.detach();}
}
