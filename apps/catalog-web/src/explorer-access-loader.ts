import {ExplorerPageV1Schema,type ExplorerItemV1} from '@topomare/rockdb-contracts';
import {catalogRequest} from './catalog-request.js';

/** Access framing needs every parking, even beyond the related-items page. */
export async function loadSectorAccess(id:string,signal:AbortSignal):Promise<ExplorerItemV1[]>{
  const items:ExplorerItemV1[]=[];
  for(const kind of ['PARKING','APPROACH']){
    let offset=0;
    while(true){
      signal.throwIfAborted();
      const query=new URLSearchParams({related:id,kind,mode:'FLAT',limit:'500',offset:String(offset)});
      const page=ExplorerPageV1Schema.parse(await catalogRequest('/v1/explorer/items?'+query,{signal}));
      signal.throwIfAborted();
      if(page.offset!==offset||!page.items.length&&offset<page.total)throw Error('Access page is incomplete');
      items.push(...page.items);offset+=page.items.length;
      if(offset>=page.total)break;
      if(offset>1_000_000)throw Error('Access page limit exceeded');
    }
  }
  return items;
}
