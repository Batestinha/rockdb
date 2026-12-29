import {afterEach,describe,expect,it,vi} from 'vitest';
import {claimImageryWarm,startImageryWarm,warmAreas,WARM_MARGIN_METRES} from '../src/imagery-warm.js';

afterEach(()=>{vi.useRealTimers();});

describe('warmAreas',()=>{
  it('pads each place and uses zooms suited to its kind',()=>{
    const [boulder,region]=warmAreas([{kind:'BOULDER',west:-8.92,south:38.53,east:-8.92,north:38.53},{kind:'REGION',west:-9.1,south:38.4,east:-8.8,north:38.6}]);
    expect(boulder).toMatchObject({minimumZoom:14,maximumZoom:19});
    expect((boulder!.north-boulder!.south)*111_320).toBeCloseTo(2*WARM_MARGIN_METRES,-1);
    expect(boulder!.west).toBeLessThan(-8.92);expect(boulder!.east).toBeGreaterThan(-8.92);
    expect(region).toMatchObject({minimumZoom:10,maximumZoom:16});
  });
  it('skips problems, unknown kinds, invalid bounds and duplicates',()=>{
    const place={kind:'sector',west:-8.9,south:38.5,east:-8.89,north:38.51};
    expect(warmAreas([place,place,{kind:'PROBLEM',west:0,south:0,east:0,north:0},{kind:'BOULDER',west:Number.NaN,south:0,east:0,north:0}])).toHaveLength(1);
  });
});

describe('startImageryWarm',()=>{
  it('sends areas in bounded requests on each scheduled pass',async()=>{
    const places=Array.from({length:2500},(_,i)=>({kind:'BOULDER',west:-8+i*0.01,south:38,east:-8+i*0.01,north:38}));
    const rpc=vi.fn(async(_operation:string,args:unknown[]=[])=>({accepted:(args[0] as {areas:unknown[]}).areas.length}));
    const requested=vi.fn();
    const stop=startImageryWarm({extents:async()=>places,geography:{rpc} as never,onError:e=>{throw e;},onRequested:requested,intervalMs:10_000});
    expect(rpc).not.toHaveBeenCalled();
    expect(await stop.run('first')).toEqual({wait:10_000});
    expect(rpc.mock.calls.map(c=>[c[0],(c[1]![0] as {areas:unknown[]}).areas.length])).toEqual([['national.warm',2000],['national.warm',500]]);
    expect(requested).toHaveBeenCalledWith({areas:2500,accepted:2500});
    await stop.run('next');expect(rpc).toHaveBeenCalledTimes(4);
    await stop();
  });
  it('reports failures without stopping later runs',async()=>{
    const errors:unknown[]=[];let calls=0;
    const stop=startImageryWarm({extents:async()=>{calls++;throw Error('database unavailable');},geography:{rpc:vi.fn()} as never,onError:e=>errors.push(e),intervalMs:5});
    await stop.run('first');await stop.run('next');
    expect(calls).toBeGreaterThanOrEqual(2);expect(errors).toHaveLength(calls);
    await stop();
  });
});

describe('imagery warm claim',()=>{
  it('does nothing on a pass the claim refuses, and warms on one it allows',async()=>{
    const rpc=vi.fn(async()=>({accepted:1}));let allowed=false;
    const stop=startImageryWarm({extents:async()=>[{kind:'BOULDER',west:-8,south:38,east:-8,north:38}],geography:{rpc} as never,onError:e=>{throw e;},
      intervalMs:10_000,claim:async()=>allowed});
    expect(await stop.run('first')).toEqual({wait:10_000});expect(rpc).not.toHaveBeenCalled();
    allowed=true;await stop.run('next');expect(rpc).toHaveBeenCalledTimes(1);
    await stop();
  });
  it('claims only when one row was updated',async()=>{
    expect(await claimImageryWarm({query:async()=>({rowCount:1})})).toBe(true);
    expect(await claimImageryWarm({query:async()=>({rowCount:0})})).toBe(false);
  });
});

