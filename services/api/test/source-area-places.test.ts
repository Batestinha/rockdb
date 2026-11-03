import {describe,expect,it,vi} from 'vitest';
import {SourceAreaPlacesService} from '../src/source-area-places.js';

const rockdev='11111111-1111-4111-8111-111111111111',source='22222222-2222-4222-8222-222222222222';
const body={schemaVersion:1,contract:'rockdev.source-area-places.v1',rockdevSourceId:rockdev,items:[
  {sourceId:source,sourceSubjectId:'area',region:{id:'33333333-3333-4333-8333-333333333333',name:'Cascais',geometry:{type:'Point',coordinates:[-9.4,38.7]},extent:null},sameAs:null}]};
describe('source area places',()=>{
  it('replaces the whole picture from Rockdev in one transaction',async()=>{
    const query=vi.fn(async()=>({rows:[]})),release=vi.fn();
    const service=new SourceAreaPlacesService({connect:async()=>({query,release})} as never);
    await expect(service.replace(body)).resolves.toEqual({items:1});
    expect(query.mock.calls.map(call=>String(call[0]).trim().split(/\s+/u).slice(0,3).join(' '))).toEqual(['BEGIN','DELETE FROM catalog.source_area_places','INSERT INTO catalog.source_area_places','COMMIT']);
    expect(release).toHaveBeenCalled();
  });
  it('rolls back when a row fails, so the earlier picture stays',async()=>{
    const query=vi.fn(async(sql:string)=>{if(sql.includes('INSERT'))throw new Error('bad');return {rows:[]};}),release=vi.fn();
    const service=new SourceAreaPlacesService({connect:async()=>({query,release})} as never);
    await expect(service.replace(body)).rejects.toThrow('bad');
    expect(query.mock.calls.map(call=>call[0])).toContain('ROLLBACK');
    expect(release).toHaveBeenCalled();
  });
  it('refuses an unknown contract',async()=>{
    const service=new SourceAreaPlacesService({connect:vi.fn()} as never);
    await expect(service.replace({...body,contract:'x'})).rejects.toThrow();
  });
});
