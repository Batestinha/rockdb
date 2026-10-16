import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {SourceSpatialObservationV1Schema,ApprovedFactsDeliveryV2Schema,ReviewedFactRevisionV1Schema,
  reviewedFactHashInput,SpatialFactFeedQueryV1Schema,canonicalFactsJson} from '../src/index.js';
const fixtures=JSON.parse(readFileSync(new URL('../schemas/spatial-facts.fixtures.v1.json',import.meta.url),'utf8'));
const hash=(value:unknown)=>createHash('sha256').update(canonicalFactsJson(value)).digest('hex');
describe('source-scoped geographic facts',()=>{
  it('accepts a sector reference without boulder GPS, accuracy or a guessed boundary',()=>{
    const v=SourceSpatialObservationV1Schema.parse(fixtures.observation);
    expect(v.subject.kind).toBe('sector');expect(v.positionalUncertainty).toBeNull();expect(v.extent).toBeNull();
    expect(ApprovedFactsDeliveryV2Schema.parse(fixtures.wire).payload.facts).toHaveLength(1);
  });
  it('retains unknown CRS without fabricating normalized geography',()=>{
    const v=structuredClone(fixtures.observation);v.raw.crs=null;v.normalized=null;v.normalization=null;
    v.unknownReasons.crs='Unspecified';v.unknownReasons.normalization='Unknown source CRS';
    expect(SourceSpatialObservationV1Schema.safeParse(v).success).toBe(true);
    v.normalized=fixtures.observation.normalized;
    expect(SourceSpatialObservationV1Schema.safeParse(v).success).toBe(false);
  });
  it('rejects image coordinates, missing unknown reasons, and subject substitution',()=>{
    const v=structuredClone(fixtures.observation);v.normalized.geometry.coordinates=[1200,700];
    expect(SourceSpatialObservationV1Schema.safeParse(v).success).toBe(false);
    v.normalized=fixtures.observation.normalized;v.unknownReasons.positionalUncertainty=null;
    expect(SourceSpatialObservationV1Schema.safeParse(v).success).toBe(false);
    const fact=structuredClone(fixtures.wire.payload.facts[0]);fact.sourceSubjectId='boulder:one';
    expect(ReviewedFactRevisionV1Schema.safeParse(fact).success).toBe(false);
  });
  it('binds revisions, withdrawals and scanner ancestry',()=>{
    const fact=structuredClone(fixtures.wire.payload.facts[0]);fact.revision=2;
    expect(ReviewedFactRevisionV1Schema.safeParse(fact).success).toBe(false);
    fact.revision=1;fact.operation='retract';fact.retractionReason='Source correction';
    expect(ReviewedFactRevisionV1Schema.safeParse(fact).success).toBe(false);
    fact.value=null;expect(ReviewedFactRevisionV1Schema.safeParse(fact).success).toBe(true);
    fact.derivation.origin='SCANNER';expect(ReviewedFactRevisionV1Schema.safeParse(fact).success).toBe(false);
  });
  it('agrees with shared RFC 8785 numeric and Unicode fixtures',()=>{
    for(const test of fixtures.canonicalCases){expect(canonicalFactsJson(test.value)).toBe(test.canonical);expect(hash(test.value)).toBe(test.sha256);}
    expect(hash(reviewedFactHashInput(fixtures.wire.payload.facts[0]))).toBe(fixtures.factSha256);
    expect(hash(fixtures.wire.payload)).toBe(fixtures.payloadSha256);
    expect(()=>canonicalFactsJson('\ud800')).toThrow();expect(()=>canonicalFactsJson(Infinity)).toThrow();
  });
  it('bounds geographic queries and cursors',()=>{
    expect(SpatialFactFeedQueryV1Schema.safeParse({bbox:'-10,37,-8,39'}).success).toBe(true);
    for(const bbox of ['-10,39,-8,37','NaN,0,1,2','0,0,181,20'])expect(SpatialFactFeedQueryV1Schema.safeParse({bbox}).success).toBe(false);
    expect(SpatialFactFeedQueryV1Schema.safeParse({after:5,through:4}).success).toBe(false);
  });
});
