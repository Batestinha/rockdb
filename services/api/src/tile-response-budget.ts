import type {ServerResponse} from 'node:http';
import {ProjectionError} from './rockdev-projection-service.js';

/** Reading and caching are bounded separately. Slow clients must also have a
 * bounded share of outgoing buffers, including when they request cached bytes. */
export class TileResponseBudget {
  private bytes=0;
  private responses=0;
  constructor(private readonly maximumBytes=16*1024**2,private readonly maximumResponses=128){}
  retain(response:ServerResponse,bytes:number):()=>void {
    if(response.destroyed)throw new ProjectionError('map_tile_cancelled',503);
    if(this.bytes+bytes>this.maximumBytes||this.responses>=this.maximumResponses)throw new ProjectionError('map_tile_busy',429);
    this.bytes+=bytes;this.responses++;
    let released=false;
    const release=()=>{
      if(released)return;released=true;clearTimeout(timer);
      response.off('finish',release);response.off('close',release);
      this.bytes-=bytes;this.responses--;
    };
    const timer=setTimeout(()=>response.destroy(),20000);timer.unref();
    response.once('finish',release);response.once('close',release);
    return release;
  }
}
