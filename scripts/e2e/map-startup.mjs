import assert from 'node:assert/strict';
import {ORIGIN} from './core.mjs';
import {api,poll,screenshot} from './browser.mjs';

/** Real session, RockDB authorization, provider validation, tiles and rendered
 * pixels. A direct provider probe alone cannot qualify this boundary. */
export async function mapStartup(ctx){
  const {page}=ctx;
  const bounds='bbox=-9.2,38.3,-8.9,38.6&limit=100';
  const maps=await api(page,'/api/v1/explorer/maps');
  const capabilities=await api(page,'/api/v1/explorer/tools');
  // Parkings are owner PARKING records, read like every other explorer item.
  const parkings=await api(page,'/api/v1/explorer/items?kind=PARKING&mode=FLAT&limit=5');
  const trails=await api(page,'/api/v1/explorer/trails?'+bounds);
  const search=await api(page,'/api/v1/explorer/search?q=Sesimbra&limit=5');
  const navigation=await api(page,'/api/v1/explorer/navigation');
  assert(capabilities.search&&capabilities.inspect);
  assert(parkings.items.length&&trails.records.length&&search.entries.length&&navigation.length);
  for(const key of ['geology.rock-types','land.classification','land.ownership'])assert(maps.sources.some(s=>s.overlay?.key===key));
  const tileStart=ctx.network.length;
  const target=ORIGIN+'/?view=map&mode=FLAT&lng=-9.10&lat=38.44&zoom=12';
  const ready=async()=>{
    await poll(()=>ctx.network.slice(tileStart).some(n=>n.status===200&&n.path.startsWith('/api/v1/explorer/tiles/portugal-vector/')),'No real basemap tile returned',{timeout:120000});
    await page.locator('.rockexplorer-map-composition[hidden]').waitFor({state:'attached',timeout:120000});
    const pixels=await page.locator('.rockexplorer-map-composition-frame').evaluate(canvas=>{
      const {width,height}=canvas;const data=canvas.getContext('2d').getImageData(0,0,width,height).data,colors=new Map();let samples=0;
      for(let y=0;y<height;y+=Math.max(1,Math.floor(height/64)))for(let x=0;x<width;x+=Math.max(1,Math.floor(width/64))){
        const i=(y*width+x)*4,key=(data[i]<<16)|(data[i+1]<<8)|data[i+2];colors.set(key,(colors.get(key)??0)+1);samples++;
      }
      return {width,height,colors:colors.size,largestColorFraction:Math.max(...colors.values())/samples};
    });
    assert(pixels.colors>50&&pixels.largestColorFraction<.85,'The basemap is blank despite available place markers');
    assert.equal(await page.getByText('Map layers are loading. Places remain available in the list.',{exact:true}).count(),0);
    assert.equal(await page.locator('.rockexplorer-map-composition-status').isVisible(),false);
    ctx.report.mapPixels=pixels;
  };
  await page.goto(target,{waitUntil:'domcontentloaded'});await ready();
  await screenshot(ctx,'map-ready');
  const layers=page.locator('.rockexplorer-disclosure > summary').filter({hasText:/^Layers$/u});
  await layers.click();
  for(const name of ['Show parking','Show approach paths','Show Rockdev trails'])assert.equal(await page.getByRole('switch',{name,exact:true}).isChecked(),true);
  const panel=await page.locator('.rockdev-map-legend[open]').boundingBox(),viewport=page.viewportSize();
  assert(panel&&panel.x>=0&&panel.x+panel.width<=viewport.width+1);
  await screenshot(ctx,'map-layers');await layers.click();

  ctx.phase='manifest-recovery';ctx.expectedFault='/api/v1/explorer/maps';
  const pattern='**/api/v1/explorer/maps',abort=route=>route.abort('failed');
  await ctx.context.route(pattern,abort);
  try{
    await page.goto(target,{waitUntil:'domcontentloaded'});
    const error=page.locator('.rockexplorer-map-message').filter({hasText:'Map layers are unavailable. You can still browse places.'});
    await error.waitFor();await api(page,'/api/v1/explorer/items?limit=1');
    assert.equal(await error.isVisible(),true,'A successful places request must not clear a manifest failure');
    assert.equal(await page.getByText('Map layers are loading. Places remain available in the list.',{exact:true}).count(),0);
    await ctx.context.unroute(pattern,abort);ctx.expectedFault=null;
    await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/explorer/maps'&&r.status()===200),
      error.getByRole('button',{name:'Retry',exact:true}).click(),
    ]);
    await error.waitFor({state:'hidden'});await ready();await screenshot(ctx,'map-recovered');
  }finally{await ctx.context.unroute(pattern,abort);ctx.expectedFault=null;}
  ctx.report.mapBoundary={sources:maps.sources.length,parkings:parkings.records.length,trails:trails.records.length,geographicResults:search.entries.length,navigationDatasets:navigation.length,recovered:true};
}
