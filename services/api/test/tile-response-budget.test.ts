import {describe,it,expect,vi} from 'vitest';
import {EventEmitter} from 'node:events';
import type {ServerResponse} from 'node:http';
import {TileResponseBudget} from '../src/tile-response-budget.js';
const response=()=>Object.assign(new EventEmitter(),{destroyed:false,destroy(){this.destroyed=true;this.emit('close');}}) as unknown as ServerResponse;
describe('outgoing tile pressure',()=>{
  it('bounds bytes held by slow cached responses and releases each response exactly once',()=>{
    const budget=new TileResponseBudget(16,3),a=response(),b=response();
    budget.retain(a,8);budget.retain(b,8);
    expect(()=>budget.retain(response(),1)).toThrow('map_tile_busy');
    a.emit('finish');a.emit('close');const c=response();budget.retain(c,8);
    expect(()=>budget.retain(response(),1)).toThrow('map_tile_busy');
    b.emit('close');c.emit('finish');
    const d=response();expect(()=>budget.retain(d,16)).not.toThrow();d.emit('finish');
  });
  it('expires a client that never drains and lets subsequent requests recover',()=>{
    vi.useFakeTimers();try{
      const budget=new TileResponseBudget(16,1),a=response();budget.retain(a,1);
      expect(()=>budget.retain(response(),1)).toThrow('map_tile_busy');
      vi.advanceTimersByTime(20000);expect(a.destroyed).toBe(true);
      const b=response();expect(()=>budget.retain(b,16)).not.toThrow();b.emit('finish');
    }finally{vi.useRealTimers();}
  });
});
