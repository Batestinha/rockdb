import {z} from 'zod';
const Sha256Schema=z.string().regex(/^[a-f0-9]{64}$/u),NonEmptyIdentifierSchema=z.string().min(1).max(255),IsoDateTimeSchema=z.string().datetime({offset:true});

export const NavigationCoordinateSchema=z.tuple([z.number().min(-180).max(180),z.number().min(-85).max(85)]);
export const NavigationModeSchema=z.enum(['car','walking','cycling']);
export const NavigationRequestSchema=z.object({origin:NavigationCoordinateSchema,destination:NavigationCoordinateSchema,
  mode:NavigationModeSchema,language:z.enum(['pt-PT','en-US']).default('pt-PT')}).strict();
export type NavigationRequest=z.infer<typeof NavigationRequestSchema>;
export function valhallaRequest(request:NavigationRequest){return {
  locations:[request.origin,request.destination].map(([lon,lat])=>({lon,lat})),
  costing:{car:'auto',walking:'pedestrian',cycling:'bicycle'}[request.mode],
  costing_options:{pedestrian:{max_hiking_difficulty:1}},language:request.language,units:'kilometers',
  format:'osrm',shape_format:'polyline6',banner_instructions:true,voice_instructions:true,
};}
export const NavigationBoundsSchema=z.object({west:z.number().min(-180).max(180),south:z.number().min(-85).max(85),
  east:z.number().min(-180).max(180),north:z.number().min(-85).max(85)}).strict().refine(b=>b.west<b.east&&b.south<b.north);
export const NavigationAssetSchema=z.object({path:z.string().regex(/^(?:[012]\/\d{3}\/\d{3}(?:\/\d{3})?\.gph|config\.json|locales\/(?:en-US|pt-PT)\.json)$/u),
  sha256:Sha256Schema,byteSize:z.number().int().positive().max(64*1024**2)}).strict();
export const NavigationDatasetSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.navigation-dataset.v1'),
  datasetId:NonEmptyIdentifierSchema,engineVersion:z.string().min(1).max(120),
  graphBuilderVersion:z.string().min(1).max(120),graphBuilderImageDigest:z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  runtimeSha256:Sha256Schema,osmTimestamp:IsoDateTimeSchema,coverage:NavigationBoundsSchema,
  graphBounds:NavigationBoundsSchema,baseUrl:z.string().url().refine(value=>{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash;}),
  bundle:z.object({url:z.string().url().refine(value=>{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&/^navigation-[a-f0-9]{64}\.nav$/u.test(u.pathname.split('/').pop()??'');}),sha256:Sha256Schema,byteSize:z.number().int().positive().max(1024**3)}).strict(),
  assets:z.array(NavigationAssetSchema).min(4).max(8192),
}).strict().superRefine((value,context)=>{
  if(new Set(value.assets.map(asset=>asset.path)).size!==value.assets.length||
    !['config.json','locales/en-US.json','locales/pt-PT.json'].every(path=>value.assets.some(asset=>asset.path===path)))
    context.addIssue({code:'custom',message:'Navigation inventory must uniquely include configuration and both locales'});
  if(value.assets.reduce((sum,asset)=>sum+asset.byteSize,0)>1024**3)context.addIssue({code:'custom',message:'Navigation area exceeds the 1 GiB storage bound'});
  if(![0,1,2].every(level=>value.assets.some(asset=>asset.path.startsWith(level+'/'))))
    context.addIssue({code:'custom',message:'Navigation inventory requires every Valhalla hierarchy level'});
  if(value.bundle.byteSize!==value.assets.reduce((n,asset)=>n+asset.byteSize,0)||!value.bundle.url.endsWith('navigation-'+value.bundle.sha256+'.nav'))context.addIssue({code:'custom',message:'Navigation bundle must exactly bind its ordered assets'});
  const a=value.coverage,b=value.graphBounds;
  if(a.west<b.west||a.east>b.east||a.south<b.south||a.north>b.north)context.addIssue({code:'custom',message:'Routing coverage must be contained in the downloaded graph'});
});
export type NavigationDataset=z.infer<typeof NavigationDatasetSchema>;
