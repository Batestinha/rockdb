import {join} from 'node:path';
import {save} from './core.mjs';
/** One diagnostic gesture after the unprofiled samples, only when they miss the
 * frame budget. Never include this instrumented gesture in acceptance timings. */
export async function profileSlowPan(context,page,output,app){
  const cdp=await context.newCDPSession(page),box=await page.locator('canvas.maplibregl-canvas').boundingBox();
  try{
    await cdp.send('Profiler.enable');await cdp.send('Profiler.start');
    await page.mouse.move(box.x+box.width*.6,box.y+box.height*.65);await page.mouse.down();
    for(let step=1;step<=30;step++){await page.mouse.move(box.x+box.width*(.6-.3*step/30),box.y+box.height*.65);await page.waitForTimeout(16);}
    await page.mouse.up();const {profile}=await cdp.send('Profiler.stop');await save(join(output,app+'-pan-diagnostic.cpuprofile'),profile);
  }finally{await cdp.detach();}
}
