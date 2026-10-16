import {mkdir,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {zodToJsonSchema} from 'zod-to-json-schema';
import * as contracts from '../packages/contracts/dist/index.js';

const directory=new URL('../packages/contracts/schemas/',import.meta.url);
await mkdir(directory,{recursive:true});
for(const [name,key] of Object.entries({
  'source.spatial-observation.v1':'SourceSpatialObservationV1Schema',
  'source.subject-relation.v1':'SourceSubjectRelationV1Schema',
  'rockingest.approved-facts.v2':'ApprovedFactsEnvelopeV2Schema',
  'catalog.approved-delivery.v2':'ApprovedFactsDeliveryV2Schema',
  'rockingest.approval-seal.v2':'RockingestApprovalSealV2Schema',
  'catalog.approved-delivery.receipt.v2':'ApprovedDeliveryReceiptV2Schema',
  'rockdev.review-seal.v1':'RockdevReviewSealV1Schema',
  'rockdev.review-seal.request.v1':'RockdevReviewSealRequestV1Schema',
  'platform.reviewed-delivery.v1':'RockdevDeliveryAuthorizationV1Schema',
  'rockdev.reviewed-facts.v1':'RockdevReviewedFactsV1Schema',
  'catalog.reviewed-delivery.v1':'ReviewedFactsDeliveryV1Schema',
  'catalog.spatial-facts.v1':'SpatialFactFeedV1Schema',
})){
  const schema=zodToJsonSchema(contracts[key],{$refStrategy:'none',effectStrategy:'input'});
  schema.$id=`https://contracts.topomare.invalid/${name}.schema.json`;
  schema.$comment='Generated from RockDB Zod schemas. Consumers must also validate revision lineage, subject binding, explicit unknowns, approval hashes and canonical RFC 8785 bytes.';
  await writeFile(new URL(`${name}.schema.json`,directory),JSON.stringify(schema,null,2)+'\n');
}
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const hash=value=>createHash('sha256').update(contracts.canonicalFactsJson(value)).digest('hex');
const observation={schemaVersion:1,contract:'source.spatial-observation.v1',
  subject:{sourceSubjectId:'sector:california',kind:'sector',parentSourceSubjectId:'area:sesimbra'},role:'area_reference',
  raw:{basis:'printed_coordinates',coordinateText:'38.443000, -9.094000',geometryText:null,precisionText:'6 decimal places',
    uncertaintyText:null,extentText:null,relativeLocation:null,crs:'EPSG:4326',datum:'WGS84',axisOrder:'latitude_longitude'},
  normalized:{crs:'EPSG:4326',geometry:{type:'Point',coordinates:[-9.094,38.443]}},
  sourcePrecision:{value:6,unit:'decimal_places',description:'Printed decimal places; not horizontal accuracy'},
  positionalUncertainty:null,extent:null,
  normalization:{recipeVersion:'explicit-wgs84-v1',software:'fixture',softwareVersion:'1',operation:'Swap documented latitude/longitude order',grids:[],warnings:[]},
  unknownReasons:{crs:null,datum:null,axisOrder:null,sourcePrecision:null,positionalUncertainty:'Source does not state accuracy',normalization:null,extent:'No geographic field boundary in source'}};
contracts.SourceSpatialObservationV1Schema.parse(observation);
const unsigned={sourceSubjectId:'sector:california',subjectKind:'sector',observationId:'sector:california:location',
  revisionId:id(4),revision:1,previousRevisionId:null,sourceVersionId:id(2),operation:'upsert',field:'spatial_observation',value:observation,
  retractionReason:null,visibility:'PRIVATE',uncertain:false,verificationNote:null,
  derivation:{origin:'SOURCE',recipe:'source-location-v1',inputs:[],scannerDerived:false},
  citation:{sourceDocumentId:id(2),pageId:id(5),pageNumber:1,sourceText:'Fixture only; not geographic ground truth',imageUrl:null,locator:{},evidenceSha256:'b'.repeat(64)}};
const factSha256=hash(unsigned),fact={...unsigned,factSha256,approval:{id:id(6),actorUserId:id(7),documentId:id(2),factSha256,evidenceSha256:'b'.repeat(64),kind:'fact_decision'}};
const payload=contracts.ApprovedFactsEnvelopeV2Schema.parse({schemaVersion:2,contract:'rockingest.approved-facts.v2',sourceSystem:'CLIMBING_INGEST',
  sourceId:id(1),sourceDocumentId:id(2),ingestionRunId:id(3),sourceSha256:'a'.repeat(64),idempotencyKey:id(8),submittedByUserId:id(7),facts:[fact]});
const wire={schemaVersion:2,contract:'catalog.approved-delivery.v2',authorizationId:id(9),payload};
const numeric={wholeFloat:38.0,small:1e-7,large:1e21,negativeZero:-0,'\ue000':'bmp','😀':'astral',fraction:38.443};
await writeFile(new URL('spatial-facts.fixtures.v1.json',directory),JSON.stringify({
  description:'Synthetic protocol examples only, not field observations or approved production facts',
  observation,wire,factCanonical:contracts.canonicalFactsJson(unsigned),factSha256,payloadCanonical:contracts.canonicalFactsJson(payload),payloadSha256:hash(payload),
  canonicalCases:[{value:numeric,canonical:contracts.canonicalFactsJson(numeric),sha256:hash(numeric)}],
},null,2)+'\n');
