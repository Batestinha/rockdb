import {existsSync, readFileSync} from 'node:fs';
import {z} from 'zod';
import type {FastifyReply} from 'fastify';
import type {DatabasePool} from './database.js';
import {ClimbAssets} from './climb-assets.js';

const key=z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/u);
const position=z.number().int().positive().max(10000);
const page=z.object({
  assetId:z.string().uuid(),sha256:z.string().regex(/^[a-f0-9]{64}$/u),
  part:z.string().max(300),number:position,title:z.string().max(500),
  caption:z.string().max(16000),terms:z.array(z.string().max(300)).max(500),
}).strict();
const edition=z.object({
  id:key,title:z.string().min(1).max(300),web:z.boolean(),
  tables:z.array(z.object({part:z.string().max(300),headers:z.array(z.string().max(120)).max(32),
    rows:z.array(z.array(z.string().max(3000)).max(32)).max(2000)}).strict()).max(100).optional(),
  pages:z.array(page).min(1).max(10000)
}).strict();
const hashes=z.array(z.string().regex(/^[a-f0-9]{64}$/u)).min(1).max(64);
const count=z.number().int().nonnegative();
const coverage=z.object({asOf:z.string().datetime({offset:true}),books:z.array(z.object({
  id:key,listings:count,linked:count,visible:count,unmatched:count,unnamed:count,placement:count,
  photo:count,topo:count,maps:count,checks:z.record(z.string(),count),
}).strict()).max(250)}).strict();
const binding=z.object({
  panels:hashes.optional(),duplicates:hashes.optional(),
  book:key,page:position,exact:z.literal(true).optional(),
  // Approved web gallery crops keyed by the exact visible source digest.
  frames:z.record(z.string().regex(/^[a-f0-9]{64}$/u),position).optional(),
}).strict();
const publication=z.object({
  contract:z.literal('rockdb.private-topos.v1'),books:z.array(edition).max(250),
  coverage:coverage.optional(),links:z.record(z.string().uuid(),z.array(binding).min(1).max(100)),
}).strict();
type Scope={catalogVisibilities:readonly string[]};
type Lookup=(id:string,sha:string)=>ReturnType<ClimbAssets['read']>;

// Only the signed deployment supplies the edition manifest. The general
// media cache, unpublished crops and arbitrary asset IDs are never browsable.
export function privateTopos(pool:DatabasePool) {
  const path=new URL('./private-topos.json',import.meta.url);
  const bytes=existsSync(path)?readFileSync(path):null;
  if(bytes && bytes.length>32*1024*1024)throw Error('Oversize topo manifest');
  const raw:unknown=bytes?JSON.parse(bytes.toString('utf8')):{contract:'rockdb.private-topos.v1',books:[],links:{}};
  const assets=new ClimbAssets(pool);
  return topoLibrary(raw,(id,sha)=>assets.read(id,sha));
}

export function topoLibrary(raw:unknown,read:Lookup) {
  const data=publication.parse(raw);
  const books=new Map(data.books.map(b=>[b.id,b]));
  if(books.size!==data.books.length)throw Error('Duplicate edition');
  for(const links of Object.values(data.links))for(const link of links){
    const book=books.get(link.book);
    const target=book?.pages[link.page-1];
    if(link.duplicates&&!link.panels)throw Error('Missing replacement panels');
    if(!book||!target)throw Error('Unknown topo page');
    for(const n of Object.values(link.frames??{})){
      if(!book.web||book.pages[n-1]?.part!==target.part)throw Error('Unknown gallery frame');
    }
  }
  // Stable presentation IDs are separate from internal RockDB asset IDs.
  const rasterId=(sha:string)=>[sha.slice(0,8),sha.slice(8,12),'5'+sha.slice(13,16),
    'a'+sha.slice(17,20),sha.slice(20,32)].join('-');
  const rasters=new Map<string,z.infer<typeof page>>();
  for(const book of data.books)for(const p of book.pages){
    const id=rasterId(p.sha256);
    const prev=rasters.get(id);
    if(prev&&(prev.assetId!==p.assetId||prev.sha256!==p.sha256))throw Error('Ambiguous source raster');
    rasters.set(id,p);
  }
  const visible=(scope:Scope)=>scope.catalogVisibilities.includes('MEMBERS');
  const list=data.books.map(({id,title,web,pages})=>({id,title,web,count:pages.length}));
  return {
    // Called only on an authorized, current Explorer detail.
    links(id:string,scope:Scope) {
      if(!visible(scope))return;
      return data.links[id]?.map(l=>{
        const book=books.get(l.book)!;
        const sheet=book.pages[l.page-1]!;
        // A web reference can identify a sector instead of an individual route.
        const frames=l.frames&&Object.fromEntries(Object.entries(l.frames).map(([hash,n])=>{
          const frame=book.pages[n-1]!;
          return [hash,{raster:rasterId(frame.sha256),title:frame.title}];
        }));
        return {book:l.book,page:l.page,title:book.title,raster:rasterId(sheet.sha256),
          ...(l.panels?{panels:l.panels,duplicates:l.duplicates}:{}),
          ...(book.web&&!l.exact?{section:sheet.part}:{}),...(frames?{frames}:{})};
      });
    },
    index(query:unknown,scope:Scope,reply:FastifyReply) {
      reply.header('Cache-Control','private, no-store');
      if(!visible(scope))return reply.code(403).send();
      if((query as {coverage?:unknown})?.coverage==='1'){
        z.object({collection:z.literal('original-topos'),coverage:z.literal('1')}).strict().parse(query);
        if(!data.coverage)return reply.code(404).send();
        return {asOf:data.coverage.asOf,books:data.coverage.books.map(row=>({...row,title:books.get(row.id)?.title}))};
      }
      const {book:id}=z.object({collection:z.literal('original-topos'),book:key.optional()}).strict().parse(query);
      if(!id)return list;
      const book=books.get(id);
      if(!book)return reply.code(404).send();
      return {id:book.id,title:book.title,web:book.web,tables:book.tables,
        pages:book.pages.map(({part,number,title,caption,terms,sha256})=>({
          part,number,title,caption,terms,raster:rasterId(sha256)
        }))};
    },
    async raster(id:string,scope:Scope,reply:FastifyReply) {
      reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff')
        .header('Cross-Origin-Resource-Policy','same-origin');
      if(!visible(scope))return reply.code(403).send();
      const entry=rasters.get(id);
      if(!entry)return reply.code(404).send();
      const asset=await read(entry.assetId,entry.sha256);
      if(!asset||asset.type!=='image/jpeg')return reply.code(404).send();
      return reply.type('image/jpeg').send(asset.bytes);
    }
  };
}
