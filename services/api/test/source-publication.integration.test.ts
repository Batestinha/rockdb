import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { decodeImageEvidence } from "@topomare/rockdb-pixel-decoder";
import { describe, test } from "vitest";
import { canonicalJson, CatalogProposalEnvelopeV2Schema, CatalogSourcePresentationPageV2Schema,
  CatalogProposalReviewDetailSchema, CatalogSearchPageSchema, CatalogTreePageSchema, sourceGeometryToWgs84, type CatalogProposalChangeV2 } from "@topomare/rockdb-contracts";
import { createDatabasePool } from "../src/database.js";
import { createServer } from "../src/server.js";
import { HttpRockingestEvidenceProvider } from "../src/rockingest-evidence-provider.js";
import { surveyedAlignment } from "./fixtures/source-geography.js";

const databaseUrl = process.env.ROCKDB_TEST_DATABASE_URL;
const hash = (input: unknown) => createHash("sha256").update(canonicalJson(input)).digest("hex");
describe.skipIf(!databaseUrl)("source publication with real Catalog transactions", () => {
  test("preserves new V1 provenance and publishes member source topography, maps, geography and context with machine evidence", async () => {
    const readUrl = new URL(databaseUrl!), writeUrl = new URL(databaseUrl!);
    readUrl.username = "rockdb_development_read"; readUrl.password = "rockdb-development-read-only";
    writeUrl.username = "rockdb_development_write"; writeUrl.password = "rockdb-development-write-only";
    const readPool = createDatabasePool(readUrl.toString()), writePool = createDatabasePool(writeUrl.toString());
    const fixtureOutput = process.env.ROCKDB_BROWSER_FIXTURE_OUTPUT;
    if (fixtureOutput) assert.match(fixtureOutput, /^\/test-artifacts\/rockdb-browser\/[a-z0-9-]+\.json$/);
    const actorId = randomUUID(), unique = randomUUID(), bytes = fixtureOutput
      ? await readFile(new URL("./fixtures/source-evidence.png", import.meta.url)) : Buffer.from("isolated canonical raster bytes");
    const pixels = fixtureOutput ? await decodeImageEvidence(bytes, 25_000_000) : undefined;
    const browser: Record<string, unknown> = { actorId, unique, before: {}, prepared: {}, publicationResponses: {}, after: {} };
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const headers = { cookie: "topomare-session=source-fixture", host: "catalog.example.invalid", origin: "https://catalog.example.invalid", "x-topomare-csrf": "fixture-csrf" };
    const sources = new Map<string, { change: CatalogProposalChangeV2; snapshotId: string }>();
    let invalidEvidence = false, stale = false, badCopy = false, copies = 0, member = true;
    const provider = new HttpRockingestEvidenceProvider("http://rockingest:3000", "isolated-source-evidence-token-000000000", 1000, async (_url, init) => {
      if (stale) return Response.json({ error: "stale_revision" }, { status: 409 });
      const request = JSON.parse(String(init?.body)), source = sources.get(request.localRef)!;
      assert.ok(source); assert.ok("review" in source.change);
      const change = source.change;
      const rasterSource = "raster" in change ? { ...change.raster, kind: "ROCKINGEST_RASTER", snapshotId: source.snapshotId,
        subjectId: change.review.subjectId, interpretationStampId: change.review.finalStampId,
        proposalPayloadSha256: request.proposalPayloadSha256, sealedEvidenceSha256: hash(source.snapshotId),
        objectKey: `source-assets/${change.raster.assetId}/${change.raster.sha256}` } : undefined;
      const body = { ...request, snapshotId: source.snapshotId, sealedEvidenceSha256: hash(source.snapshotId), review: change.review,
        ...(rasterSource ? { rasterSource } : {}), generatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 120000).toISOString() };
      return Response.json({ ...body, evidenceSha256: invalidEvidence ? "f".repeat(64) : hash(body) });
    });
    const server = createServer({ readPool, writePool, rockingestEvidence: provider,
      enabledSourceFamilies: ["ROCKINGEST_TOPO", "ACCESS_FEATURE", "ACCESS_MAP", "PLACE_CONTEXT"],
      platformAuthorization: { authorize: async request => {
        assert.equal(request.credential.kind, "BROWSER_SESSION");
        const decisionId = randomUUID();
        return { actor: { topomareUserId: actorId, displayName: "Source fixture curator", credentialKind: "BROWSER_SESSION",
          providerDecisionId: decisionId, providerDecisionSha256: hash({ decisionId, request }) }, catalogVisibilities: member ? ["MEMBERS", "PUBLIC"] : ["PUBLIC"],
          ...(request.requestResourceScope ? { scope: { resourceType: "catalog.proposal" as const, allowAll: true, allowedResourceIds: [], deniedResourceIds: [] } } : {}) };
      } }, rockdevEvidence: { load: async () => { throw new Error("source family must not ask Drawpile for evidence"); } },
      catalogMediaReader: { read: async asset => { assert.equal(asset.sha256, sha256); return bytes; } },
      catalogMediaObjectImporter: { copy: async request => {
        assert.equal(request.source.kind, "ROCKINGEST_RASTER"); copies++;
        const source = request.source; assert.ok(source.kind === "ROCKINGEST_RASTER");
        const body = { schemaVersion: 1 as const, requestId: request.requestId, requestSha256: hash(request),
          catalogObjectKey: `catalog/sha256/${source.sha256.slice(0, 2)}/${source.sha256}`, sha256: source.sha256,
          byteSize: source.byteSize + (badCopy ? 1 : 0), mimeType: source.mimeType, width: source.width, height: source.height,
          canonicalPixelSha256: source.canonicalPixelSha256, pixelDecoderSha256: source.pixelDecoderSha256,
          verifierId: "isolated-media-verifier", verifiedAt: new Date().toISOString() };
        return { ...body, receiptSha256: hash(body) };
      } }
    });
    const post = async (url: string, payload: unknown, status = 201) => {
      const response = await server.inject({ method: "POST", url, headers, payload: payload as Record<string, unknown> });
      assert.equal(response.statusCode, status, response.body); return response.json();
    };
    const get = async (url: string, status = 200) => {
      const response = await server.inject({ method: "GET", url, headers }); assert.equal(response.statusCode, status, response.body); return response.json();
    };
    const decision = (localRef: string) => ({ reason: "Curator checked current human source evidence", decisions: [{ localRef, action: "CREATE" }] });
    const envelope = (change: CatalogProposalChangeV2) => CatalogProposalEnvelopeV2Schema.parse({ schemaVersion: 2, contract: "topomare.rockdb.catalog-proposal.v2",
      sourceSystem: "CLIMBING_INGEST", sourceRecordId: change.localRef, sourceVersion: "fixture:1", idempotencyKey: randomUUID(), submittedByUserId: actorId,
      changes: [change], provenance: [{ kind: "SOURCE_DOCUMENT", reference: `fixture:${unique}` }] });
    const submit = async (change: CatalogProposalChangeV2) => {
      if ("review" in change) sources.set(change.localRef, { change, snapshotId: randomUUID() });
      const result = await post("/v2/catalog/proposals", envelope(change));
      if (fixtureOutput && "review" in change) {
        (browser.before as Record<string, unknown>)[result.id] = await get(`/v2/catalog/review/proposals/${result.id}`);
      }
      return result;
    };
    const publish = async (id: string, localRef: string, status = 201) => {
      const result = await post(`/v2/catalog/proposals/${id}/publish`, decision(localRef), status);
      if (fixtureOutput && status < 300) {
        (browser.publicationResponses as Record<string, unknown>)[id] = result;
        (browser.after as Record<string, unknown>)[id] = await get(`/v2/catalog/review/proposals/${id}`);
      }
      return result;
    };
    const review = () => ({ subjectId: randomUUID(), subjectRevision: 1, finalStampId: randomUUID(), reviewerId: actorId,
      dependencySha256: hash(unique), dependencies: [] as { subjectId: string; revision: number; stampId: string }[], sourceDocumentIds: [randomUUID()], citationIds: [`citation:${hash(unique)}`] });
    const raster = { assetId: randomUUID(), assetStampId: randomUUID(), sha256, byteSize: bytes.length, mimeType: "image/png" as const,
      width: 1000, height: 1000, canonicalPixelSha256: pixels?.canonicalPixelSha256 ?? hash("pixels"), pixelDecoderSha256: pixels?.pixelDecoderSha256 ?? hash("decoder") };
    const common = (withRaster = false) => { const r = review(); if (withRaster) r.dependencies.push({ subjectId: randomUUID(), revision: 1, stampId: raster.assetStampId });
      return { review: r, localRef: `subject:${r.subjectId}`, visibility: "MEMBERS" as const }; };
    try {
      const legacyRef = `cluster:${randomUUID()}`;
      const legacy = { schemaVersion: 1, sourceSystem: "CLIMBING_INGEST", sourceRecordId: legacyRef, sourceVersion: "approved:1", idempotencyKey: randomUUID(), submittedByUserId: actorId,
        provenance: [{ kind: "SOURCE_DOCUMENT", reference: `source:${unique}` }, { kind: "SOURCE_DOCUMENT", reference: `other-source:${unique}` },
          { kind: "FIELD_OBSERVATION", reference: `cluster:${unique}/field:name`, citation: "Both confirmed source editions agree" }],
        changes: [{ entityKind: "PLACE", localRef: legacyRef, placeKind: "AREA", name: `Source fixture ${unique}`, aliases: [], visibility: "MEMBERS" }] };
      const v1 = await post("/v1/catalog/proposals", legacy);
      assert.equal(v1.payloadSha256, hash(legacy));
      assert.equal((await post("/v1/catalog/proposals", legacy, 200)).id, v1.id);
      const active = CatalogProposalReviewDetailSchema.parse(await get(`/v2/catalog/review/proposals/${v1.id}`));
      assert.equal(active.archivedContract, false); assert.equal(active.activeIntake, "topomare.rockdb.catalog-proposal-envelope.v1");
      assert.deepEqual(active.envelope, legacy);
      const area = await publish(v1.id, legacyRef), areaId = area.entities[0].entityId;
      const stored = (await writePool.query("SELECT snapshot FROM catalog.entity_versions WHERE entity_id=$1 AND version=1", [areaId])).rows[0].snapshot;
      assert.equal(stored.schemaVersion, 1); assert.deepEqual(stored.change, legacy.changes[0]);
      assert.equal((await publish(v1.id, legacyRef, 200)).entities[0].entityId, areaId);
      const crag: CatalogProposalChangeV2 = { entityKind: "PLACE", localRef: `cluster:${randomUUID()}`, placeKind: "CRAG", name: `Crag ${unique}`, aliases: [],
        parent: { kind: "CATALOG", catalogEntityId: areaId, catalogVersion: 1 }, visibility: "MEMBERS" };
      const cragProposal = await submit(crag), cragId = (await publish(cragProposal.id, crag.localRef)).entities[0].entityId;
      const accepted = { kind: "CATALOG" as const, catalogEntityId: cragId, catalogVersion: 1 };
      const route: CatalogProposalChangeV2 = { entityKind: "ROUTE", localRef: `cluster:${randomUUID()}`, routeType: "SPORT", name: `Route ${unique}`, place: accepted, visibility: "MEMBERS" };
      const routeProposal = await submit(route), routeId = (await publish(routeProposal.id, route.localRef)).entities[0].entityId;
      const topo: CatalogProposalChangeV2 = { ...common(true), entityKind: "TOPO", origin: "ROCKINGEST", name: `Source topo ${unique}`, place: accepted, raster,
        lines: [{ featureId: "line:1", label: "1", target: { ...accepted, catalogEntityId: routeId }, geometry: { type: "LineString", coordinates: [[0.2, 0.2], [0.7, 0.8]] } }] };
      const proposal = await submit(topo);
      invalidEvidence = true; await publish(proposal.id, topo.localRef, 409); assert.equal(copies, 0); invalidEvidence = false;
      badCopy = true; await publish(proposal.id, topo.localRef, 409); badCopy = false;
      assert.equal((await writePool.query("SELECT count(*)::int AS n FROM catalog.source_media_checkpoints WHERE proposal_id=$1", [proposal.id])).rows[0].n, 0);
      const prepared = await post(`/v2/catalog/review/proposals/${proposal.id}/source-evidence`, {}, 200);
      assert.ok(prepared.checkpointId);
      if (fixtureOutput) {
        browser.prepareResponse = prepared;
        (browser.prepared as Record<string, unknown>)[proposal.id] = await get(`/v2/catalog/review/proposals/${proposal.id}`);
      }
      const copyCount = copies;
      const topoResult = await publish(proposal.id, topo.localRef), topoId = topoResult.entities[0].entityId;
      assert.equal(copies, copyCount);
      stale = true; assert.deepEqual((await publish(proposal.id, topo.localRef, 200)).entities, topoResult.entities); stale = false;
      const map: CatalogProposalChangeV2 = { ...common(true), entityKind: "ACCESS_MAP", name: `Image-only map ${unique}`, place: accepted, raster,
        geography: { state: "image_only" }, connections: [{ fromFeatureId: "trail:1", toFeatureId: "trail:2", meaning: "DEPICTED_CONNECTION" }],
        items: [{ featureId: "trail:1", featureKind: "APPROACH", label: "Depicted trail", meaning: "DEPICTED",
          safetyAcknowledged: false, lineStyle: "DASHED", arrows: [[0.5, 0.5]], geometry: { type: "LineString", coordinates: [[0.1, 0.1], [0.8, 0.9]] } },
          { featureId: "trail:2", featureKind: "APPROACH", label: "Dotted continuation", meaning: "DEPICTED", safetyAcknowledged: false,
            lineStyle: "DOTTED", geometry: { type: "LineString", coordinates: [[0.8, 0.9], [0.9, 0.8]] } }] };
      const mapProposal = await submit(map); await publish(mapProposal.id, map.localRef);
      const alignment = surveyedAlignment(actorId);
      const alignedMap: CatalogProposalChangeV2 = { ...map, ...common(true), name: `Surveyed map ${unique}`,
        geography: { state: "georeference_accepted", alignment } };
      const alignedProposal = await submit(alignedMap); await publish(alignedProposal.id, alignedMap.localRef);
      const imageGeometry = { type: "LineString" as const, coordinates: [[0.1, 0.1] as [number, number], [0.8, 0.9] as [number, number]] };
      const approach: CatalogProposalChangeV2 = { ...common(), entityKind: "ACCESS_FEATURE", name: `Surveyed approach ${unique}`, place: accepted,
        featureKind: "APPROACH", geometry: sourceGeometryToWgs84(imageGeometry, raster, alignment), crs: "EPSG:4326", axisOrder: "longitude_latitude",
        uncertaintyMeters: alignment.uncertaintyMeters, safetyAcknowledged: false,
        origin: { kind: "MAP", assetId: raster.assetId, width: raster.width, height: raster.height, imageGeometry, alignment } };
      const approachProposal = await submit(approach), approachId = (await publish(approachProposal.id, approach.localRef)).entities[0].entityId;
      const approachRow = (await writePool.query("SELECT ST_SRID(geometry) AS srid,ST_GeometryType(geometry) AS kind,uncertainty_metres FROM catalog.access_features WHERE entity_id=$1", [approachId])).rows[0];
      assert.equal(approachRow.srid, 4326); assert.equal(approachRow.kind, "ST_LineString"); assert.equal(Number(approachRow.uncertainty_metres), 2.01);
      const unsafe = structuredClone(approach); unsafe.uncertaintyMeters = 10.01;
      await post("/v2/catalog/proposals", { ...envelope(approach), changes: [unsafe] }, 400);
      const feature: CatalogProposalChangeV2 = { ...common(), entityKind: "ACCESS_FEATURE", name: `Parking ${unique}`, place: accepted, featureKind: "PARKING",
        geometry: { type: "Point", coordinates: [-9.2, 38.8] }, crs: "EPSG:4326", axisOrder: "longitude_latitude", uncertaintyMeters: 3, safetyAcknowledged: false,
        origin: { kind: "EXPLICIT_COORDINATES", datum: "WGS84", sourceCoordinates: [-9.2, 38.8], citationIds: ["source:survey"], sourcePrecisionMeters: 1,
          independentCheck: { coordinates: [-9.2, 38.8], reference: "Independent survey point", uncertaintyMeters: 1 } } };
      const featureProposal = await submit(feature); stale = true; await publish(featureProposal.id, feature.localRef, 409); stale = false;
      const featureId = (await publish(featureProposal.id, feature.localRef)).entities[0].entityId;
      assert.equal((await writePool.query("SELECT ST_SRID(geometry) AS srid,ST_X(geometry) AS lon FROM catalog.access_features WHERE entity_id=$1", [featureId])).rows[0].lon, -9.2);
      const context: CatalogProposalChangeV2 = { ...common(), entityKind: "PLACE_CONTEXT", name: `Walking time ${unique}`, place: accepted,
        observation: { kind: "ATTRIBUTE", attribute: "WALKING_DURATION", label: "From parking", value: 20, unit: "minutes", startingPoint: { ...accepted, catalogEntityId: featureId },
          sourceWorkId: randomUUID(), sourceWording: "20 minutos desde o estacionamento", citationIds: ["source:page:2"], safetyTopic: "NONE", safetyAcknowledged: false } };
      const contextProposal = await submit(context); await publish(contextProposal.id, context.localRef);
      const rating: CatalogProposalChangeV2 = { ...common(), entityKind: "PLACE_CONTEXT", name: `Equipment rating ${unique}`, place: accepted,
        observation: { kind: "RATING", criterion: "Equipment", value: 3, scaleMinimum: 0, scaleMaximum: 5,
          declaredScale: "Five source stars: higher means more equipment", direction: "HIGHER_MORE", subjective: true,
          sourceWorkId: randomUUID(), sourceWording: "Equipment: three of five source stars", citationIds: ["source:rating"], safetyTopic: "NONE", safetyAcknowledged: false } };
      const ratingProposal = await submit(rating); await publish(ratingProposal.id, rating.localRef);
      const chart: CatalogProposalChangeV2 = { ...common(), entityKind: "PLACE_CONTEXT", name: `Grade chart ${unique}`, place: accepted,
        observation: { kind: "CHART", title: "Source grade inventory", scope: "Synthetic guidebook edition", categoryAxis: "Grade", valueAxis: "Count", unit: "routes", gradeSystem: "V",
          values: [{ category: "V3", value: 5, basis: "EXPLICIT", uncertainty: 0 }, { category: "V4", value: 2, basis: "ESTIMATED", uncertainty: 1 }], reportedTotal: 7,
          sourceWorkId: randomUUID(), sourceWording: "Five V3 routes and approximately two V4 routes", citationIds: ["source:chart"], safetyTopic: "NONE", safetyAcknowledged: false } };
      const chartProposal = await submit(chart); await publish(chartProposal.id, chart.localRef);
      const page = CatalogSourcePresentationPageV2Schema.parse(await get(`/v2/catalog/source-evidence?placeId=${areaId}`));
      assert.equal(page.total, 8); assert.deepEqual(new Set(page.items.map(item => item.change.entityKind)), new Set(["TOPO", "ACCESS_MAP", "ACCESS_FEATURE", "PLACE_CONTEXT"]));
      const searched = CatalogSearchPageSchema.parse(await get(`/v2/catalog/search?ancestorId=${areaId}&sort=NAME&direction=ASC&limit=100`));
      const sourceResults = searched.results.filter(result => result.sourceOrigin === "ROCKINGEST");
      assert.equal(sourceResults.length, 8);
      const sourceTopo = sourceResults.find(result => result.id === topoId)!;
      assert.equal(sourceTopo.sourceMedia?.sha256, sha256); assert.equal(sourceTopo.topoMedia, undefined);
      assert.equal(sourceResults.find(result => result.id === featureId)?.sourceUncertaintyMeters, 3);
      const tree = CatalogTreePageSchema.parse(await get(`/v2/catalog/tree?parentId=${cragId}&limit=100`));
      assert.equal(tree.nodes.filter(node => node.sourceOrigin === "ROCKINGEST").length, 8);
      const rendered = await server.inject({ method: "GET", url: `/v2/catalog/source-evidence/${topoId}/raster`, headers }); assert.equal(rendered.statusCode, 200); assert.deepEqual(rendered.rawPayload, bytes);
      const mediaActor = (await writePool.query("SELECT created_by,created_by_service FROM catalog.media_assets WHERE sha256=$1", [sha256])).rows[0];
      assert.deepEqual(mediaActor, { created_by: null, created_by_service: "rockdb-media" });
      if (fixtureOutput) Object.assign(browser, { areaId, cragId, topoId, topoProposalId: proposal.id, memberPage: page, memberSearch: searched, tree,
        queue: await get(`/v2/catalog/review/proposals?q=${unique}&limit=100`), rasterSha256: sha256 });
      await assert.rejects(writePool.query("UPDATE catalog.source_media_checkpoints SET copied_by_service='human' WHERE proposal_id=$1", [proposal.id]), /permission denied|immutable/);
      await assert.rejects(readPool.query("INSERT INTO catalog.active_v1_proposals(proposal_id,intake_contract) VALUES($1,'topomare.rockdb.catalog-proposal-envelope.v1')", [v1.id]), /permission denied/);
      member = false; await get(`/v2/catalog/source-evidence?placeId=${areaId}`, 403); await get(`/v2/catalog/source-evidence/${topoId}/raster`, 403);
      assert.equal(CatalogSearchPageSchema.parse(await get(`/v2/catalog/search?ancestorId=${areaId}&limit=1`)).total, 0);
      assert.equal(CatalogTreePageSchema.parse(await get(`/v2/catalog/tree?parentId=${cragId}&limit=1`)).total, 0);
      member = true;
      await writePool.query("UPDATE catalog.entities SET visibility='PRIVATE' WHERE id=$1", [cragId]);
      const privatePage = CatalogSourcePresentationPageV2Schema.parse(await get(`/v2/catalog/source-evidence?placeId=${areaId}`));
      assert.equal(privatePage.total, 0);
      const privateSearch = CatalogSearchPageSchema.parse(await get(`/v2/catalog/search?ancestorId=${areaId}&limit=25`));
      assert.equal(privateSearch.total, 0);
      if (fixtureOutput) Object.assign(browser, { privatePage, privateSearch });
      await writePool.query("UPDATE catalog.entities SET visibility='MEMBERS' WHERE id=$1", [cragId]);
      // Scope changes affect counts and raster access before pagination, including referenced targets.
      await writePool.query("UPDATE catalog.entities SET state='RETIRED' WHERE id=$1", [routeId]);
      assert.equal(CatalogSourcePresentationPageV2Schema.parse(await get(`/v2/catalog/source-evidence?placeId=${areaId}&limit=1`)).total, 7);
      assert.equal(CatalogSearchPageSchema.parse(await get(`/v2/catalog/search?entityKind=TOPO&ancestorId=${areaId}&limit=1`)).total, 0);
      await get(`/v2/catalog/source-evidence/${topoId}/raster`, 404);
      if (fixtureOutput) {
        Object.assign(browser, { retiredPage: await get(`/v2/catalog/source-evidence?placeId=${areaId}`),
          retiredSearch: await get(`/v2/catalog/search?entityKind=TOPO&ancestorId=${areaId}&limit=25`) });
        const rasterPath = join(dirname(fixtureOutput), "source.png");
        try { await writeFile(rasterPath, bytes, { flag: "wx" }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; assert.deepEqual(await readFile(rasterPath), bytes); }
        await writeFile(fixtureOutput, JSON.stringify(browser, null, 2) + "\n", { flag: "wx" });
      }
      const missingCredential = await server.inject({ method: "GET", url: "/v2/catalog/source-evidence" }); assert.equal(missingCredential.statusCode, 401);
    } finally { await server.close(); await Promise.all([readPool.end(), writePool.end()]); }
  });
});
