import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { canonicalJson, CatalogCapabilitiesV2Schema, CatalogCapabilitiesV3Schema,
  requireCatalogCapabilitiesV3, requireCatalogCapabilitiesV4, CatalogSearchPageSchema, CatalogTreePageSchema, CatalogProposalReviewDetailSchema,
  CatalogProposalReviewPageSchema, CATALOG_PROPOSAL_V2_CONTRACT, CATALOG_PROPOSAL_V3_CONTRACT,
  CATALOG_PROPOSAL_V4_CONTRACT, CATALOG_MANAGED_LINK_V1_CONTRACT, CATALOG_MANAGED_REVISION_V1_CONTRACT,
  CatalogManagedPublicationResponseSchema,
  CatalogPhotoReplacementReceiptSchema,
  CHARACTERISTIC_REGISTRY_CONTRACT, CHARACTERISTIC_REGISTRY_SHA256, CHARACTERISTIC_REGISTRY_VERSION,
  type CatalogProposalChangeV2, type CatalogProposalChangeV3, type CatalogProposalChangeV4, type CatalogProposalEnvelopeV2,
  type CatalogProposalEnvelopeV3, type CatalogProposalEnvelopeV4,
  CatalogCapabilitiesV4Schema, CatalogProposalEnvelopeV4Schema,
  type CatalogPublicationBody } from "@topomare/rockdb-contracts";
import { rockdevEvidenceBody } from "./rockdev-evidence.js";
import { HttpRockdevEvidenceProvider } from "../../src/rockdev-evidence-provider.js";
import type { DatabasePool } from "../../src/database.js";
import { createServer } from "../../src/server.js";
import { PlatformAuthorizationError } from "../../src/platform-authorization-provider.js";

// One reusable real-SQL workflow for the existing integration suite and the
// isolated native runner. The external Platform decision is simulated.
export async function verifyCatalogV2Publication(readPool: DatabasePool, writePool: DatabasePool): Promise<void> {
  const actorId = randomUUID(), ref = () => `cluster:${randomUUID()}`;
  const headers = { cookie: "topomare-session=catalog-v2-fixture", host: "catalog.example.invalid",
    origin: "https://catalog.example.invalid", "x-topomare-csrf": "current-fixture-csrf" };
  let denied = false;
  const deniedIds: string[] = [];
  const digest = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
  let source: ReturnType<typeof rockdevEvidenceBody> | undefined;
  let replacementEvidence: ((request: {requestId:string;requestSha256:string}) => object) | undefined;
  let tamperProvider = false, tamperCopy = false, copies = 0;
  const mediaProvider = new HttpRockdevEvidenceProvider("http://rockdev:3100", "isolated-rockdev-evidence-provider-token", 1000, 300000,
    async (url, init) => {
      if (String(url).includes("/photo-replacements/")) {
        assert.ok(replacementEvidence);
        const body=replacementEvidence(JSON.parse(String(init?.body)));
        return Response.json({...body,evidenceSha256:digest(body)});
      }
      assert.ok(source, "core publication must not request media evidence");
      const request = JSON.parse(String(init?.body));
      const body = { ...source, requestId: request.requestId, proposalId: request.proposalId, proposalPayloadSha256: request.proposalPayloadSha256,
        generatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString() };
      return Response.json({ ...body, evidenceSha256: tamperProvider ? "f".repeat(64) : digest(body) });
    });
  const server = createServer({ readPool, writePool,
    platformAuthorization: { authorize: async request => {
      assert.deepEqual(request.credential, { kind: "BROWSER_SESSION", cookie: headers.cookie, host: headers.host,
        origin: headers.origin, csrf: headers["x-topomare-csrf"] });
      if (denied || (request.resourceId && deniedIds.includes(request.resourceId))) throw new PlatformAuthorizationError("denied", "fixture revocation", "EXPLICIT_DENY");
      const decisionId = randomUUID();
      return { actor: { topomareUserId: actorId, displayName: "Catalog fixture curator", credentialKind: "BROWSER_SESSION",
        providerDecisionId: decisionId, providerDecisionSha256: createHash("sha256").update(JSON.stringify({ request, decisionId, actorId })).digest("hex") }, catalogVisibilities: ["PUBLIC", "MEMBERS"],
        ...(request.requestResourceScope ? { scope: { resourceType: "catalog.proposal" as const, allowAll: true, allowedResourceIds: [], deniedResourceIds: deniedIds } } : {}) };
    } },
    rockdevEvidence: mediaProvider,
    catalogMediaObjectImporter: { copy: async request => {
      assert.ok(source, "core publication must not copy media"); copies++;
      const body = { schemaVersion: 1 as const, requestId: request.requestId, requestSha256: digest(request),
        catalogObjectKey: `catalog/sha256/${request.source.sha256.slice(0,2)}/${request.source.sha256}`,
        sha256: request.source.sha256, byteSize: request.source.byteSize + (tamperCopy ? 1 : 0), mimeType: request.source.mimeType,
        width: 20, height: 10, canonicalPixelSha256: "4".repeat(64), pixelDecoderSha256: "5".repeat(64),
        verifierId: "isolated-media-verifier", verifiedAt: new Date().toISOString() };
      return { ...body, receiptSha256: digest(body) };
    } },
  });
  const envelope = (change: CatalogProposalChangeV2, version = "1"): CatalogProposalEnvelopeV2 => ({
    schemaVersion: 2, contract: CATALOG_PROPOSAL_V2_CONTRACT, sourceSystem: "CLIMBING_INGEST",
    sourceRecordId: change.localRef, sourceVersion: version, idempotencyKey: randomUUID(), submittedByUserId: actorId,
    changes: [change], provenance: [{ kind: "SOURCE_DOCUMENT", reference: `source:${actorId}` }],
  });
  const envelopeV4 = (change: CatalogProposalChangeV4, version: string): CatalogProposalEnvelopeV4 => ({
    schemaVersion: 4, contract: CATALOG_PROPOSAL_V4_CONTRACT,
    characteristicRegistry: { contract: CHARACTERISTIC_REGISTRY_CONTRACT, version: CHARACTERISTIC_REGISTRY_VERSION,
      sha256: CHARACTERISTIC_REGISTRY_SHA256 },
    sourceSystem: "ROCKDEV", sourceRecordId: change.localRef, sourceVersion: version,
    idempotencyKey: randomUUID(), submittedByUserId: actorId, changes: [change],
    provenance: [{ kind: "FIELD_OBSERVATION", reference: `rockdev-observation:${actorId}` }],
  });
  const post = async (url: string, payload: unknown, status: number) => {
    const response = await server.inject({ method: "POST", url, headers, payload: payload as Record<string, unknown> });
    assert.equal(response.statusCode, status, response.body);
    if (/^\/v[234]\//.test(url)) assert.equal(response.headers["cache-control"], "no-store");
    return response.json();
  };
  const get = async (url: string, authenticated = true, status = 200) => {
    const response = await server.inject({ method: "GET", url, ...(authenticated ? { headers } : {}) });
    assert.equal(response.statusCode, status, response.body);
    if (/^\/v[234]\//.test(url)) assert.equal(response.headers["cache-control"], "no-store");
    return response.json();
  };
  const createDecision = (localRef: string): CatalogPublicationBody => ({ reason: "Curator reviewed this exact source subject",
    decisions: [{ localRef, action: "CREATE" }] });
  const submit = async (input: CatalogProposalEnvelopeV2) => post("/v2/catalog/proposals", input, 201);
  const publish = async (id: string, decision: CatalogPublicationBody, status = 201) => post(`/v2/catalog/proposals/${id}/publish`, decision, status);
  try {
    const wall = { entityKind: "PLACE", localRef: ref(), placeKind: "WALL", name: "Publication fixture wall", aliases: [], visibility: "MEMBERS" } as const;
    const wallInput = envelope({ ...wall, aliases: [] });
    await post("/v1/catalog/proposals", { ...wallInput, schemaVersion: 1 }, 400);
    await post("/v2/catalog/proposals", { ...wallInput, schemaVersion: 1 }, 400);
    await post("/v2/catalog/proposals", { ...wallInput, submittedByUserId: randomUUID() }, 403);
    const unauthenticated = await server.inject({ method: "POST", url: "/v2/catalog/proposals", payload: wallInput });
    assert.equal(unauthenticated.statusCode, 401);
    const wallProposal = await submit(wallInput);
    assert.equal((await writePool.query("SELECT count(*)::int AS n FROM catalog.source_references WHERE source_record_id=$1", [wall.localRef])).rows[0].n, 0);
    assert.equal((await post("/v2/catalog/proposals", wallInput, 200)).id, wallProposal.id);
    const wallResult = await publish(wallProposal.id, createDecision(wall.localRef));
    assert.deepEqual((await publish(wallProposal.id, createDecision(wall.localRef), 200)).entities, wallResult.entities);
    const wallId = wallResult.entities[0].entityId as string;
    const boulder: CatalogProposalChangeV2 = { entityKind: "PLACE", localRef: ref(), placeKind: "BOULDER",
      parent: { kind: "CATALOG", catalogEntityId: wallId, catalogVersion: 1 },
      name: "Characteristic fixture boulder", aliases: [], visibility: "MEMBERS" };
    const boulderProposal = await submit(envelope(boulder));
    const boulderResult = await publish(boulderProposal.id, createDecision(boulder.localRef));
    const boulderId = boulderResult.entities[0].entityId as string;
    const retiredSafetyProblem: CatalogProposalChangeV2 = { entityKind: "PROBLEM", localRef: ref(),
      boulder: { kind: "CATALOG", catalogEntityId: boulderId, catalogVersion: 1 },
      name: "Retired safety fixture problem", visibility: "MEMBERS",
      safety: { fallZone: 2, crashpadCount: 3, sitpadCount: 1 } };
    assert.equal((await post("/v2/catalog/proposals", envelope(retiredSafetyProblem), 409)).error, "problem_safety_retired");
    const problem: CatalogProposalChangeV4 = { entityKind: "PROBLEM", localRef: ref(),
      boulder: { kind: "CATALOG", catalogEntityId: boulderId, catalogVersion: 1 },
      name: "Characteristic fixture problem",stableCode:"R000501",description:"Current contract fixture problem.",
      characteristics:[],visibility: "MEMBERS" };
    const problemProposal = await post("/v4/catalog/proposals",envelopeV4(problem,"problem:1"),201);
    const problemResult = await publish(problemProposal.id, createDecision(problem.localRef));
    const problemId = problemResult.entities[0].entityId as string;
    assert.deepEqual(CatalogProposalReviewDetailSchema.parse(await get(`/v2/catalog/review/proposals/${problemProposal.id}`))
      .envelope.changes[0], problem);
    const characteristics = [
      { key: "HIGHBALL", valueSchemaVersion: 1, resolution: "DIRECT", value: { heightMetres: 6 } },
      { key: "LANDING", valueSchemaVersion: 1, resolution: "DIRECT", value: { stars: 2 } },
      { key: "TIDE_DEPENDENT", valueSchemaVersion: 1, resolution: "DIRECT",
        value: { maximumUsableHeightMetres: 1.2, referenceStation: "Cascais", datum: "CHART_DATUM" } },
    ] as const;
    const characteristicChange: CatalogProposalChangeV4 = { ...problem, targetCatalogEntityId: problemId,
      baseCatalogVersion: 1, characteristics: [...characteristics] };
    const v4Capabilities = CatalogCapabilitiesV4Schema.parse(await get("/v4/catalog/capabilities"));
    const characteristicInput = envelopeV4(characteristicChange, "characteristics:2");
    requireCatalogCapabilitiesV4(characteristicInput, v4Capabilities);
    const characteristicProposal = await post("/v4/catalog/proposals", characteristicInput, 201);
    await publish(characteristicProposal.id, { reason: "Publish complete observed characteristics", decisions: [
      { localRef: problem.localRef, action: "UPDATE", targetEntityId: problemId, expectedVersion: 1 }] });
    assert.deepEqual((await readPool.query(`SELECT key,value_schema_version,resolution,payload
      FROM catalog.entity_characteristics WHERE entity_id=$1 ORDER BY key`, [problemId])).rows,
    characteristics.map(value => ({ key: value.key, value_schema_version: 1, resolution: value.resolution, payload: value.value })));
    assert.deepEqual((await readPool.query("SELECT snapshot->'change'->'characteristics' AS characteristics FROM catalog.entity_versions WHERE entity_id=$1 AND version=2",
      [problemId])).rows[0]?.characteristics, characteristics);
    const problemSearch = CatalogSearchPageSchema.parse(await get(`/v3/catalog/search?entityKind=PROBLEM&ancestorId=${boulderId}`));
    assert.deepEqual(problemSearch.results.find(item => item.id === problemId)?.characteristics, characteristics);
    const problemTree = CatalogTreePageSchema.parse(await get(`/v3/catalog/tree?parentId=${boulderId}`));
    assert.deepEqual(problemTree.nodes.find(item => item.id === problemId)?.characteristics, characteristics);
    const matchingFilters = encodeURIComponent(JSON.stringify([
      { key: "LANDING", acceptedStars: [2] }, { key: "HIGHBALL", minimumKnownHeightMetres: 5 },
      { key: "TIDE_DEPENDENT", usableAtHeightMetres: 1 },
    ]));
    assert.equal(CatalogSearchPageSchema.parse(await get(`/v3/catalog/search?entityKind=PROBLEM&characteristics=${matchingFilters}`)).total, 1);
    const unknownNumeric = encodeURIComponent(JSON.stringify([{ key: "HIGHBALL", minimumKnownHeightMetres: 7 }]));
    assert.equal(CatalogSearchPageSchema.parse(await get(`/v3/catalog/search?entityKind=PROBLEM&characteristics=${unknownNumeric}`)).total, 0);
    const removal: CatalogProposalChangeV4 = { ...problem, targetCatalogEntityId: problemId, baseCatalogVersion: 2,
      characteristics: [] };
    const removalProposal = await post("/v4/catalog/proposals", envelopeV4(removal, "characteristics:3"), 201);
    await publish(removalProposal.id, { reason: "Publish explicit complete-set characteristic removal", decisions: [
      { localRef: problem.localRef, action: "UPDATE", targetEntityId: problemId, expectedVersion: 2 }] });
    assert.equal((await readPool.query("SELECT count(*)::int AS n FROM catalog.entity_characteristics WHERE entity_id=$1", [problemId])).rows[0].n, 0);
    assert.deepEqual((await readPool.query("SELECT snapshot->'change'->'characteristics' AS characteristics FROM catalog.entity_versions WHERE entity_id=$1 AND version=3",
      [problemId])).rows[0]?.characteristics, []);
    const accessChanges: CatalogProposalChangeV3[] = [
      { entityKind: "PLACE", localRef: "access-area", placeKind: "AREA", name: "Access fixture area", aliases: [],
        visibility: "MEMBERS", characteristics: [] },
      { entityKind: "PLACE", localRef: "access-sector", placeKind: "SECTOR", name: "Access fixture sector", aliases: [],
        parent: { kind: "SOURCE", localRef: "access-area" }, visibility: "MEMBERS", characteristics: [] },
      { entityKind: "ACCESS_FEATURE", featureKind: "PARKING", localRef: "access-parking", name: "North parking",
        visibility: "MEMBERS", servedPlaces: [{ kind: "SOURCE", localRef: "access-area" }, { kind: "SOURCE", localRef: "access-sector" }],
        geometry: { type: "Point", coordinates: [-9.14, 38.72] }, capacity: 12, provenance: { source: "MANUAL" }, characteristics: [] },
      { entityKind: "ACCESS_FEATURE", featureKind: "SECTOR_MARKER", localRef: "access-marker", name: "North gate",
        visibility: "MEMBERS", place: { kind: "SOURCE", localRef: "access-sector" },
        geometry: { type: "Point", coordinates: [-9.135, 38.725] }, provenance: { source: "MANUAL" }, characteristics: [] },
      { entityKind: "ACCESS_FEATURE", featureKind: "APPROACH", localRef: "access-approach", name: "North approach",
        visibility: "MEMBERS", parking: { kind: "SOURCE", localRef: "access-parking" },
        destination: { kind: "SECTOR_ACCESS_POINT", accessPoint: { kind: "SOURCE", localRef: "access-marker" } },
        geometry: { type: "LineString", coordinates: [[-9.14, 38.72], [-9.137, 38.723], [-9.135, 38.725]] },
        direction: "BOTH", distanceMetres: 750, estimatedMinutes: 14, provenance: { source: "MANUAL" },
        characteristics: [
          { key: "APPROACH_DISTANCE", valueSchemaVersion: 1, resolution: "DERIVED", value: { distanceMetres: 750, stars: 2 } },
          { key: "APPROACH_SAFETY", valueSchemaVersion: 1, resolution: "DIRECT", value: { stars: 3 } },
          { key: "APPROACH_STEEPNESS", valueSchemaVersion: 1, resolution: "DIRECT", value: { stars: 1 } },
        ] },
    ];
    const accessInput: CatalogProposalEnvelopeV4 = {
      schemaVersion: 4, contract: CATALOG_PROPOSAL_V4_CONTRACT,
      characteristicRegistry: { contract: CHARACTERISTIC_REGISTRY_CONTRACT, version: CHARACTERISTIC_REGISTRY_VERSION,
        sha256: CHARACTERISTIC_REGISTRY_SHA256 }, sourceSystem: "ROCKDEV", sourceRecordId: `access:${actorId}`,
      sourceVersion: "access:1", idempotencyKey: randomUUID(), submittedByUserId: actorId, changes: accessChanges,
      provenance: [{ kind: "FIELD_OBSERVATION", reference: `rockdev-access:${actorId}` }],
    };
    requireCatalogCapabilitiesV4(accessInput, v4Capabilities);
    const accessProposal = await post("/v4/catalog/proposals", accessInput, 201);
    const accessResult = await publish(accessProposal.id, { reason: "Publish shared parking and its observed approach", decisions:
      accessChanges.map(change => ({ localRef: change.localRef, action: "CREATE" as const })) });
    const accessIds = new Map(accessResult.entities.map((entity: { localRef: string; entityId: string }) => [entity.localRef, entity.entityId]));
    const areaId = accessIds.get("access-area")!;
    const sectorId = accessIds.get("access-sector")!;
    const accessSearch = CatalogSearchPageSchema.parse(await get(`/v3/catalog/search?entityKind=ACCESS_FEATURE&ancestorId=${areaId}`));
    assert.equal(accessSearch.total, 3);
    assert.deepEqual(accessSearch.results.find(item => item.id === accessIds.get("access-parking"))?.access,
      { featureKind: "PARKING", geometry: { type: "Point", coordinates: [-9.14, 38.72] }, capacity: 12,
        servedPlaceIds: [areaId, sectorId] });
    assert.deepEqual(accessSearch.results.find(item => item.id === accessIds.get("access-approach"))?.characteristics,
      accessChanges[4]!.characteristics);
    const safeApproachFilter = encodeURIComponent(JSON.stringify([{ key: "APPROACH_SAFETY", acceptedStars: [3] }]));
    const safeApproaches = CatalogSearchPageSchema.parse(await get(
      `/v3/catalog/search?entityKind=ACCESS_FEATURE&ancestorId=${areaId}&characteristics=${safeApproachFilter}`));
    assert.deepEqual(safeApproaches.results.map(item => item.id), [accessIds.get("access-approach")]);
    const sectorAccessTree = CatalogTreePageSchema.parse(await get(`/v3/catalog/tree?parentId=${sectorId}`));
    assert.deepEqual(new Set(sectorAccessTree.nodes.filter(node => node.entityKind === "ACCESS_FEATURE").map(node => node.id)),
      new Set([accessIds.get("access-marker"), accessIds.get("access-approach")]));
    const route: CatalogProposalChangeV2 = { entityKind: "ROUTE", localRef: ref(), routeType: "MULTIPITCH", name: "Long ridge",
      place: { kind: "CATALOG", catalogEntityId: wallId, catalogVersion: 1 }, visibility: "PUBLIC" };
    const routeProposal = await submit(envelope(route)), routeResult = await publish(routeProposal.id, createDecision(route.localRef));
    const routeId = routeResult.entities[0].entityId as string;
    const pitch: CatalogProposalChangeV2 = { entityKind: "PITCH", localRef: ref(), pitchNumber: 1,
      route: { kind: "CATALOG", catalogEntityId: routeId, catalogVersion: 1 }, visibility: "PUBLIC",
      gradeSystem: "french_sport", gradeValue: "6a", lengthMetres: 25 };
    const pitchProposal = await submit(envelope(pitch)), pitchDecision = createDecision(pitch.localRef);
    const pitchResult = await publish(pitchProposal.id, pitchDecision);
    const row = (await readPool.query("SELECT route_entity_id,pitch_number,canonical_name,grade_value,length_metres FROM catalog.pitches WHERE entity_id=$1", [pitchResult.entities[0].entityId])).rows[0];
    assert.deepEqual(row, { route_entity_id: routeId, pitch_number: 1, canonical_name: null, grade_value: "6a", length_metres: 25 });
    const updated = await submit(envelope({ ...route, name: "Reviewed ridge", targetCatalogEntityId: routeId, baseCatalogVersion: 1 }, "2"));
    await publish(updated.id, { reason: "Source name correction", decisions: [{ localRef: route.localRef, action: "UPDATE", targetEntityId: routeId, expectedVersion: 1 }] });
    // A retained successful receipt remains recoverable after its parent changes.
    assert.deepEqual((await publish(pitchProposal.id, pitchDecision, 200)).entities, pitchResult.entities);
    const stale = await submit(envelope({ ...pitch, localRef: ref(), pitchNumber: 2 }));
    const staleLocalRef = (await writePool.query("SELECT payload->'changes'->0->>'localRef' AS ref FROM catalog.publication_proposals WHERE id=$1", [stale.id])).rows[0].ref as string;
    assert.equal((await publish(stale.id, createDecision(staleLocalRef), 409)).error, "catalog_reference_version_conflict");
    const duplicatePitch = { ...pitch, localRef: ref(), route: { ...pitch.route, catalogVersion: 2 } };
    const duplicate = await submit(envelope(duplicatePitch));
    assert.equal((await publish(duplicate.id, createDecision(duplicatePitch.localRef), 409)).error, "pitch_number_conflict");
    const failed = await writePool.query(`SELECT p.state,(SELECT count(*)::int FROM catalog.proposal_entity_links l WHERE l.proposal_id=p.id) AS links,
      (SELECT count(*)::int FROM catalog.entity_versions v WHERE v.proposal_id=p.id) AS versions
      FROM catalog.publication_proposals p WHERE p.id=ANY($1::uuid[])`, [[stale.id, duplicate.id]]);
    assert.equal(failed.rows.length, 2);
    for (const result of failed.rows) assert.deepEqual(result, { state: "SUBMITTED", links: 0, versions: 0 });
    // Complete reads and review using the same canonical wall/route/pitch workflow.
    const secondPitch = { ...pitch, localRef: ref(), pitchNumber: 2, route: { ...pitch.route, catalogVersion: 2 } };
    const secondProposal = await submit(envelope(secondPitch));
    await publish(secondProposal.id, createDecision(secondPitch.localRef));
    const routes = CatalogSearchPageSchema.parse(await get(`/v2/catalog/search?entityKind=ROUTE&ancestorId=${wallId}`));
    assert.equal(routes.total, 1);
    assert.equal(routes.results[0]?.id, routeId);
    assert.equal(routes.results[0]?.routeType, "MULTIPITCH");
    assert.equal(routes.results[0]?.version, 2);
    const pitches = CatalogSearchPageSchema.parse(await get(`/v2/catalog/search?entityKind=PITCH&ancestorId=${routeId}&gradeSystem=french_sport`));
    assert.equal(pitches.total, 2);
    assert.equal(pitches.results[0]?.parentId, routeId);
    assert.deepEqual(pitches.results[0]?.ancestors.map(item => [item.entityKind, item.id]), [["PLACE", wallId], ["ROUTE", routeId]]);
    assert.equal(pitches.results[0]?.lengthMetres, 25);
    const firstPage = CatalogTreePageSchema.parse(await get(`/v2/catalog/tree?parentId=${routeId}&limit=1`));
    const secondPage = CatalogTreePageSchema.parse(await get(`/v2/catalog/tree?parentId=${routeId}&limit=1&offset=1`));
    assert.equal(firstPage.total, 2); assert.equal(secondPage.total, 2);
    assert.equal(firstPage.nodes[0]?.pitchNumber, 1); assert.equal(secondPage.nodes[0]?.pitchNumber, 2);
    assert.notEqual(firstPage.nodes[0]?.id, secondPage.nodes[0]?.id);
    const wallChildren = CatalogTreePageSchema.parse(await get(`/v2/catalog/tree?parentId=${wallId}`));
    assert.equal(wallChildren.nodes.find(node => node.id === routeId)?.childCount, 2);
    const emptyPage = CatalogTreePageSchema.parse(await get(`/v2/catalog/tree?parentId=${routeId}&limit=1&offset=2`));
    assert.equal(emptyPage.total, 2); assert.deepEqual(emptyPage.nodes, []);
    // Public children below a members-only ancestor remain hidden, even with a guessed route ID.
    for (const parentId of [wallId, routeId]) {
      const hidden = CatalogTreePageSchema.parse(await get(`/v2/catalog/tree?parentId=${parentId}`, false));
      assert.equal(hidden.total, 0); assert.deepEqual(hidden.nodes, []);
      const hiddenSearch = CatalogSearchPageSchema.parse(await get(`/v2/catalog/search?ancestorId=${parentId}`, false));
      assert.equal(hiddenSearch.total, 0);
    }
    const detail = CatalogProposalReviewDetailSchema.parse(await get(`/v2/catalog/review/proposals/${pitchProposal.id}`));
    assert.equal(detail.archivedContract, false);
    assert.equal(detail.proposal.changes.pitches, 1);
    assert.equal(detail.proposal.title, "Pitch 1");
    assert.equal(detail.referencedCatalogEntities.find(entity => entity.id === routeId)?.currentVersion, 2);
    const queueUrl = `/v2/catalog/review/proposals?entityKind=PITCH&q=${actorId}`;
    const before = CatalogProposalReviewPageSchema.parse(await get(queueUrl));
    assert.equal(before.total, 4);
    assert.ok(before.proposals.every(item => item.changes.pitches === 1 && item.changes.routes === 0));
    deniedIds.push(pitchProposal.id);
    const scoped = CatalogProposalReviewPageSchema.parse(await get(queueUrl));
    assert.equal(scoped.total, before.total - 1);
    assert.ok(scoped.proposals.every(item => item.id !== pitchProposal.id));
    await get(`/v2/catalog/review/proposals/${pitchProposal.id}`, true, 403);
    deniedIds.length = 0;
    // Seed one authentic historical V1 payload through the restricted writer, retaining its hash.
    const historical = { schemaVersion: 1, sourceSystem: "CLIMBING_INGEST", sourceRecordId: ref(), sourceVersion: "1",
      idempotencyKey: randomUUID(), submittedByUserId: actorId,
      changes: [{ entityKind: "PLACE", localRef: ref(), placeKind: "AREA", name: "Historical source area", aliases: [], visibility: "MEMBERS" }],
      provenance: [{ kind: "SOURCE_DOCUMENT", reference: `source:${actorId}` }] };
    const historicalHash = createHash("sha256").update(canonicalJson(historical)).digest("hex");
    const archived = (await writePool.query(`INSERT INTO catalog.publication_proposals
      (source_system,source_record_id,source_version,idempotency_key,schema_version,submitted_by,submitted_authorization_decision_id,payload,payload_sha256)
      SELECT $1,$2,$3,$4,1,$5,submitted_authorization_decision_id,$6::jsonb,$7
      FROM catalog.publication_proposals WHERE id=$8 RETURNING id`, [historical.sourceSystem,historical.sourceRecordId,historical.sourceVersion,
      historical.idempotencyKey,actorId,JSON.stringify(historical),historicalHash,wallProposal.id])).rows[0];
    const archiveDetail = CatalogProposalReviewDetailSchema.parse(await get(`/v2/catalog/review/proposals/${archived.id}`));
    assert.equal(archiveDetail.archivedContract, true);
    assert.equal(archiveDetail.proposal.payloadSha256, historicalHash);
    assert.deepEqual(archiveDetail.envelope, historical);
    await assert.rejects(writePool.query(`INSERT INTO catalog.active_v1_proposals(proposal_id,intake_contract)
      VALUES($1,'topomare.rockdb.catalog-proposal-envelope.v1')`, [archived.id]), /newly received/);
    const historicalReplay = await post("/v1/catalog/proposals", historical, 200);
    assert.equal(historicalReplay.id, archived.id);
    assert.equal(historicalReplay.payloadSha256, historicalHash);
    assert.equal(CatalogProposalReviewDetailSchema.parse(await get(`/v2/catalog/review/proposals/${archived.id}`)).archivedContract, true);
    assert.equal((await post(`/v2/catalog/review/proposals/${archived.id}/decision`, {
      decision: "REJECT", reason: "Historical records must remain read-only", idempotencyKey: randomUUID() }, 409)).error, "archived_proposal");
    assert.equal((await publish(archived.id, createDecision(historical.changes[0]!.localRef), 409)).error, "archived_proposal");
    for (const oldPath of ["search", "tree", "review/proposals", `review/proposals/${archived.id}`]) await get(`/v1/catalog/${oldPath}`, true, 404);
    await post(`/v1/catalog/review/proposals/${archived.id}/decision`, {}, 404);
    await post(`/v1/catalog/review/proposals/${archived.id}/media-import`, {}, 404);
    await get(`/v2/catalog/tree?limit=101`, true, 400);
    const capabilities = CatalogCapabilitiesV2Schema.parse(await get("/v2/catalog/capabilities"));
    assert.deepEqual(capabilities.families.map(item => item.family), ["PLACE","PROBLEM","ROUTE","PITCH","ROCKDEV_TOPO"]);
    await get("/v2/catalog/capabilities", false, 401);
    const v3Capabilities = CatalogCapabilitiesV3Schema.parse(await get("/v3/catalog/capabilities"));
    // Reuse the provider fixture through the real HTTP adapter and restricted
    // Catalog SQL workflow. The media gateway remains a simulated external service.
    for (const rockdevVersion of [4] as const) {
    copies = 0;
    source = rockdevEvidenceBody({ schemaVersion: 1, contract: "topomare.rockdev.catalog-evidence.v1", requestId: randomUUID(),
      proposalId: randomUUID(), proposalPayloadSha256: "a".repeat(64), importRequest: { schemaVersion: 1, idempotencyKey: randomUUID(),
        topos: [{ localRef: "topo-1", photoRightsStatement: "Fixture source photo rights", exportRightsStatement: "Fixture drawing rights" }] } }, new Date());
    const topo = source.topos[0]!;
    const mapping = topo.lines.map(line => [String(line.sortOrder), line.rockdevLineId, line.semanticLayerId, String(line.drawpileLayerId),
      line.problem.kind, line.problem.localRef, line.label].map(value => `${Buffer.byteLength(value,"utf8")}:${value}`).join("|")).join("\n");
    topo.lineMappingSha256 = createHash("sha256").update(`TOPOMARE_CATALOG_TOPO_LINE_MAPPING_V1\n${mapping}`).digest("hex");
    topo.exportSource.lineMappingSha256 = topo.lineMappingSha256;
    const rockdevInput: CatalogProposalEnvelopeV3 = { schemaVersion: 3, contract: CATALOG_PROPOSAL_V3_CONTRACT,
      characteristicRegistry: { contract: CHARACTERISTIC_REGISTRY_CONTRACT, version: CHARACTERISTIC_REGISTRY_VERSION,
        sha256: CHARACTERISTIC_REGISTRY_SHA256 },
      sourceSystem: "ROCKDEV", sourceRecordId: `place:${randomUUID()}`, sourceVersion: "fixture:1", idempotencyKey: randomUUID(), submittedByUserId: actorId,
      changes: [
        { entityKind: "PLACE", localRef: "boulder-1", placeKind: "BOULDER", name: "Source fixture boulder", aliases: [],
          visibility: "MEMBERS", characteristics: [] },
        { entityKind: "PROBLEM", localRef: "problem-1", boulder: { kind: "SOURCE", localRef: "boulder-1" },
          name: "Problem 1", visibility: "MEMBERS", characteristics: [] },
        { entityKind: "TOPO", origin: "ROCKDEV_DRAWPILE", localRef: "topo-1", photoBlobSha256: topo.photoSource.sha256,
          backgroundPixelSha256: topo.photoSource.canonicalPixelSha256, exportBundleSha256: topo.exportSource.exportBundleSha256,
          drawingDocumentId: topo.exportSource.drawingDocumentId, drawingExportBundleId: topo.exportSource.drawingExportBundleId, visibility: "MEMBERS",
          lines: topo.lines.map(line => ({ problem: line.problem, layerId: line.semanticLayerId, label: line.label })) } ],
      provenance: [{ kind: "DRAWING_EXPORT", reference: `rockdev-export:${topo.exportSource.drawingExportBundleId}` }] };
    requireCatalogCapabilitiesV3(rockdevInput, v3Capabilities);
    const selectedInput = rockdevVersion === 3 ? rockdevInput : CatalogProposalEnvelopeV4Schema.parse({
      ...rockdevInput, schemaVersion: 4, contract: "topomare.rockdb.catalog-proposal.v4",
      changes: rockdevInput.changes.map(change => change.entityKind === "PROBLEM"
        ? {...change, name: null, stableCode: "R000123", description: "Immutable fixture problem"}
        : change.entityKind === "TOPO" ? {...change,
          lines: change.lines.map(line => ({...line,label:"R000123"})),
          drawingRevision:{drawingRevisionId:randomUUID(),revisionNumber:1,recordingPrefixSha256:"a".repeat(64),
            snapshotSha256:"b".repeat(64),renderedPngSha256:topo.exportSource.sha256,verifiedAt:new Date().toISOString()}} : change),
    });
    if (rockdevVersion === 4) {
      CatalogCapabilitiesV4Schema.parse(await get("/v4/catalog/capabilities"));
      topo.lines.forEach(line => { line.label = "R000123"; });
      topo.lineMappingSha256 = createHash("sha256").update(`TOPOMARE_CATALOG_TOPO_LINE_MAPPING_V1\n${topo.lines.map(line =>
        [String(line.sortOrder),line.rockdevLineId,line.semanticLayerId,String(line.drawpileLayerId),line.problem.kind,line.problem.localRef,line.label]
          .map(value=>`${Buffer.byteLength(value,"utf8")}:${value}`).join("|")).join("\n")}`).digest("hex");
      topo.exportSource.lineMappingSha256 = topo.lineMappingSha256;
      const invalid = structuredClone(selectedInput);
      const problem = invalid.changes.find(change=>change.entityKind==="PROBLEM")!;
      if ("stableCode" in problem) problem.stableCode="R999999";
      await post("/v4/catalog/proposals",invalid,400);
      await post("/v3/catalog/proposals",selectedInput,400);
      await post("/v4/catalog/proposals",rockdevInput,400);
    }
    const rockdevProposal = await post(`/v${rockdevVersion}/catalog/proposals`, selectedInput, 201);
    assert.equal((await post(`/v${rockdevVersion}/catalog/proposals`, selectedInput, 200)).id, rockdevProposal.id);

    const mediaRequest = { schemaVersion: 1, idempotencyKey: randomUUID(),
      topos: [{ localRef: "topo-1", photoRightsStatement: "Fixture source photo rights", exportRightsStatement: "Fixture drawing rights" }] };
    const mediaUrl = `/v2/catalog/review/proposals/${rockdevProposal.id}/media-import`;
    tamperProvider = true;
    assert.equal((await post(mediaUrl, mediaRequest, 409)).error, "source_evidence_invalid"); assert.equal(copies, 0);
    tamperProvider = false; tamperCopy = true;
    assert.equal((await post(mediaUrl, mediaRequest, 409)).error, "copy_receipt_invalid");
    assert.equal((await writePool.query("SELECT count(*)::int AS n FROM catalog.topo_media_checkpoints WHERE proposal_id=$1", [rockdevProposal.id])).rows[0].n, 0);
    tamperCopy = false;
    const imported = await post(mediaUrl, mediaRequest, 201);
    assert.equal(imported.checkpoints.length, 1);
    assert.equal((await post(mediaUrl, mediaRequest, 200)).resultSha256, imported.resultSha256);
    const copiesAfterImport = copies;
    const rockdevDecision = { reason: "Curator reviewed the current sealed source and media", decisions: rockdevInput.changes.map(change => ({ localRef: change.localRef, action: "CREATE" as const })) };
    const publishedTopo = await publish(rockdevProposal.id, rockdevDecision);
    assert.equal(publishedTopo.entities.length, 3);
    const publishedBoulder = publishedTopo.entities.find((entity: { localRef: string }) => entity.localRef === "boulder-1");
    const unassessedProblem = publishedTopo.entities.find((entity: { localRef: string }) => entity.localRef === "problem-1");
    assert.equal(rockdevProposal.payloadSha256, digest(selectedInput));
    assert.equal((await readPool.query("SELECT snapshot->'change' ? 'safety' AS assessed FROM catalog.entity_versions WHERE entity_id=$1 AND version=1",
      [unassessedProblem.entityId])).rows[0]?.assessed, false);
    const unassessedRead = CatalogSearchPageSchema.parse(await get(`/v2/catalog/search?entityKind=PROBLEM&ancestorId=${publishedBoulder.entityId}`));
    assert.deepEqual(unassessedRead.results.find(item => item.id === unassessedProblem.entityId)?.characteristics, []);
    const topoSearch = CatalogSearchPageSchema.parse(await get(`/v2/catalog/search?entityKind=TOPO&q=topo-1&ancestorId=${publishedBoulder.entityId}`));
    assert.equal(topoSearch.total, 1);
    assert.ok(topoSearch.results[0]?.topoMedia?.photo.objectKey.startsWith("catalog/sha256/"));
    assert.equal((await post(mediaUrl, mediaRequest, 200)).resultSha256, imported.resultSha256);
    assert.equal(copies, copiesAfterImport);
    assert.equal(CatalogProposalReviewDetailSchema.parse(await get(`/v2/catalog/review/proposals/${rockdevProposal.id}`)).archivedContract, false);
    if (selectedInput.schemaVersion === 4) {
      const retained = await readPool.query("SELECT snapshot FROM catalog.entity_versions WHERE proposal_id=$1 ORDER BY entity_id",[rockdevProposal.id]);
      for (const change of selectedInput.changes) assert.deepEqual(retained.rows.find(row=>row.snapshot.change.localRef===change.localRef)?.snapshot.change,change);
      assert.equal(unassessedRead.results.find(item=>item.id===unassessedProblem.entityId)?.name,"Problem R000123");
      const problem = selectedInput.changes.find(change=>change.entityKind==="PROBLEM")!;
      const changedCode = {...selectedInput,idempotencyKey:randomUUID(),sourceVersion:"fixture:2",changes:[{
        ...problem,stableCode:"R000124",boulder:{kind:"CATALOG",catalogEntityId:publishedBoulder.entityId,catalogVersion:1},
        targetCatalogEntityId:unassessedProblem.entityId,baseCatalogVersion:1}]};
      const changedProposal=await post("/v4/catalog/proposals",changedCode,201);
      const rejected=await publish(changedProposal.id,{reason:"Attempt to alter the accepted code",decisions:[{
        localRef:problem.localRef,action:"UPDATE",targetEntityId:unassessedProblem.entityId,expectedVersion:1}]},409);
      assert.equal(rejected.error,"problem_stable_code_conflict");
      const wrongRender=structuredClone(selectedInput);
      wrongRender.idempotencyKey=randomUUID();wrongRender.sourceVersion="fixture:3";
      const drawing=wrongRender.changes.find(change=>change.entityKind==="TOPO")!;
      if ("drawingRevision" in drawing) drawing.drawingRevision.renderedPngSha256="f".repeat(64);
      const wrongProposal=await post("/v4/catalog/proposals",wrongRender,201);
      const copyCount=copies;
      assert.equal((await post(`/v2/catalog/review/proposals/${wrongProposal.id}/media-import`,{...mediaRequest,idempotencyKey:randomUUID()},409)).error,"source_evidence_invalid");
      assert.equal(copies,copyCount);
    }
    }
    // A V4 acceptance is the sole admission boundary for subsequent managed
    // source revisions. Exercise it through the real proposal, media and
    // Catalog transaction before testing the managed relationship rebuild.
    source = rockdevEvidenceBody({ schemaVersion: 1, contract: "topomare.rockdev.catalog-evidence.v1", requestId: randomUUID(),
      proposalId: randomUUID(), proposalPayloadSha256: "a".repeat(64), importRequest: { schemaVersion: 1, idempotencyKey: randomUUID(),
        topos: [{ localRef: "managed-topo", photoRightsStatement: "Managed fixture source photo rights",
          exportRightsStatement: "Managed fixture drawing rights" }] } }, new Date());
    const managedSource=source.topos[0]!,managedProblemId=managedSource.lines[0]!.rockdevLineId;
    const managedProblemRef=`line:${managedProblemId}:problem`;
    managedSource.localRef="managed-topo";managedSource.lines[0]!.problem={kind:"SOURCE",localRef:managedProblemRef};
    managedSource.lines[0]!.label="R000777";
    const managedMapping=managedSource.lines.map(line=>[String(line.sortOrder),line.rockdevLineId,line.semanticLayerId,
      String(line.drawpileLayerId),line.problem.kind,line.problem.kind==="SOURCE"?line.problem.localRef:line.problem.catalogEntityId,line.label]
      .map(value=>`${Buffer.byteLength(value,"utf8")}:${value}`).join("|")).join("\n");
    managedSource.lineMappingSha256=createHash("sha256").update(`TOPOMARE_CATALOG_TOPO_LINE_MAPPING_V1\n${managedMapping}`).digest("hex");
    managedSource.exportSource.lineMappingSha256=managedSource.lineMappingSha256;
    const managedInput:CatalogProposalEnvelopeV4={schemaVersion:4,contract:CATALOG_PROPOSAL_V4_CONTRACT,
      characteristicRegistry:{contract:CHARACTERISTIC_REGISTRY_CONTRACT,version:CHARACTERISTIC_REGISTRY_VERSION,
        sha256:CHARACTERISTIC_REGISTRY_SHA256},sourceSystem:"ROCKDEV",sourceRecordId:`place:${randomUUID()}`,
      sourceVersion:"fixture:managed:1",idempotencyKey:randomUUID(),submittedByUserId:actorId,changes:[
        {entityKind:"PLACE",localRef:"managed-boulder",placeKind:"BOULDER",name:"Managed fixture boulder",aliases:[],
          visibility:"MEMBERS",characteristics:[]},
        {entityKind:"PROBLEM",localRef:managedProblemRef,boulder:{kind:"SOURCE",localRef:"managed-boulder"},name:null,
          stableCode:"R000777",description:"Accepted managed fixture problem description.",visibility:"MEMBERS",characteristics:[]},
        {entityKind:"TOPO",origin:"ROCKDEV_DRAWPILE",localRef:"managed-topo",photoBlobSha256:managedSource.photoSource.sha256,
          backgroundPixelSha256:managedSource.photoSource.canonicalPixelSha256,exportBundleSha256:managedSource.exportSource.exportBundleSha256,
          drawingDocumentId:managedSource.exportSource.drawingDocumentId,drawingExportBundleId:managedSource.exportSource.drawingExportBundleId,
          visibility:"MEMBERS",lines:managedSource.lines.map(line=>({problem:line.problem,layerId:line.semanticLayerId,label:line.label})),
          drawingRevision:{drawingRevisionId:randomUUID(),revisionNumber:1,recordingPrefixSha256:"9".repeat(64),
            snapshotSha256:"8".repeat(64),renderedPngSha256:managedSource.exportSource.sha256,verifiedAt:new Date().toISOString()}},
      ],provenance:[{kind:"DRAWING_EXPORT",reference:`rockdev-export:${managedSource.exportSource.drawingExportBundleId}`}]};
    const managedProposal=await post("/v4/catalog/proposals",managedInput,201);
    const managedMediaRequest={schemaVersion:1,idempotencyKey:randomUUID(),topos:[{localRef:"managed-topo",
      photoRightsStatement:"Managed fixture source photo rights",exportRightsStatement:"Managed fixture drawing rights"}]};
    await post(`/v2/catalog/review/proposals/${managedProposal.id}/media-import`,managedMediaRequest,201);
    const managedPublished=await publish(managedProposal.id,{reason:"Curator accepted exact V4 managed drawing evidence",
      decisions:managedInput.changes.map(change=>({localRef:change.localRef,action:"CREATE" as const}))});
    const managedBoulder=managedPublished.entities.find((entity:{localRef:string})=>entity.localRef==="managed-boulder")!;
    const managedProblem=managedPublished.entities.find((entity:{localRef:string})=>entity.localRef===managedProblemRef)!;
    const managedTopo=managedPublished.entities.find((entity:{localRef:string})=>entity.localRef==="managed-topo")!;
    const admitted=CatalogManagedPublicationResponseSchema.parse(await post("/v1/catalog/managed-links",{schemaVersion:1,
      contract:CATALOG_MANAGED_LINK_V1_CONTRACT,proposalId:managedProposal.id,idempotencyKey:`managed-admit:${randomUUID()}`,
      drawingDocumentId:managedSource.exportSource.drawingDocumentId,boulderEntityId:managedBoulder.entityId,
      topoEntityId:managedTopo.entityId,topoVersion:managedTopo.version,visibility:"MEMBERS",
      problems:[{rockdevProblemId:managedProblemId,stableCode:"R000777",entityId:managedProblem.entityId,version:managedProblem.version}]},201));
    const createdProblemId=randomUUID();
    const managedRender=(sha256:string,revisionNumber:number)=>{const drawingRevisionId=randomUUID();return {drawingRevisionId,revisionNumber,
      source:{kind:"DRAWPILE_REVISION_PNG" as const,drawingDocumentId:managedSource.exportSource.drawingDocumentId,drawingRevisionId,
        revisionNumber,objectKey:`sha256/${sha256.slice(0,2)}/${sha256}`,sha256,byteSize:managedSource.exportSource.byteSize,
        mimeType:"image/png" as const,recordingPrefixSha256:"5".repeat(64),snapshotSha256:"4".repeat(64),
        lineMappingSha256:managedSource.lineMappingSha256}};};
    const managedRevision={schemaVersion:1,contract:CATALOG_MANAGED_REVISION_V1_CONTRACT,linkId:admitted.linkId,
      idempotencyKey:`managed-revision:${randomUUID()}`,sourceRevision:"drawing:2:metadata:1",operations:[
        // Intentionally topo-first: the service must canonicalize relationship
        // changes before rebuilding the normal Catalog topo relationship.
        {operation:"TOPO_UPDATE",expectedCatalogVersion:1,render:managedRender("7".repeat(64),2)},
        {operation:"PROBLEM_CREATE",rockdevProblemId:createdProblemId,boulderEntityId:managedBoulder.entityId,
          layerId:"managed-layer-2",visibility:"MEMBERS",problemName:null,stableCode:"R000778",grade:null,
          description:"A newly accepted managed problem.",characteristics:[]},
      ]};
    const revised=CatalogManagedPublicationResponseSchema.parse(await post(`/v1/catalog/managed-links/${admitted.linkId}/revisions`,managedRevision,201));
    assert.equal(revised.topo.version,2);assert.equal(revised.mappings.length,2);
    assert.equal((await writePool.query("SELECT count(*)::integer count FROM catalog.topo_lines WHERE topo_entity_id=$1",[managedTopo.entityId])).rows[0].count,2);
    assert.equal((await writePool.query(`SELECT count(*)::integer count FROM catalog.entity_versions
      WHERE managed_link_id=$1 AND managed_source_revision=$2`,[admitted.linkId,managedRevision.sourceRevision])).rows[0].count,2);
    assert.equal(CatalogManagedPublicationResponseSchema.parse(await post(`/v1/catalog/managed-links/${admitted.linkId}/revisions`,managedRevision,200)).replayed,true);
    const replacementId=randomUUID(),candidatePhotoId=randomUUID(),candidateDrawingId=randomUUID(),
      replacementRevisionId=randomUUID(),sourcePhotoId=managedSource.photoSource.protectedPhotoId;
    const replacementRequest={schemaVersion:1,contract:"topomare.rockdb.photo-replacement.v1",
      replacementId,linkId:admitted.linkId,idempotencyKey:replacementId,sourcePhotoId,candidatePhotoId,
      sourceDrawingDocumentId:managedSource.exportSource.drawingDocumentId,
      candidateDrawingDocumentId:candidateDrawingId,sourceSnapshotSha256:"e".repeat(64),
      expectedTopoVersion:2,drawingRevisionId:replacementRevisionId};
    let activeReplacementRequest=replacementRequest;
    const mapped=(await readPool.query<{rockdev_problem_id:string;stable_code:string;
      problem_entity_id:string;current_version:number;canonical_name:string|null;
      grade_system:string|null;grade_value:string|null;description:string}>(`
      SELECT mapping.rockdev_problem_id,mapping.stable_code,mapping.problem_entity_id,
        entity.current_version,problem.canonical_name,problem.grade_system,
        problem.grade_value,problem.description
      FROM catalog.managed_problem_mappings mapping
      JOIN catalog.entities entity ON entity.id=mapping.problem_entity_id
      JOIN catalog.problems problem ON problem.entity_id=entity.id
      WHERE mapping.link_id=$1 ORDER BY mapping.stable_code`,[admitted.linkId])).rows;
    assert.equal(mapped.length,2);
    replacementEvidence=({requestId,requestSha256})=>{
      const now=new Date();
      const photoSha="b".repeat(64),renderSha="c".repeat(64);
      return {schemaVersion:1,contract:"topomare.rockdev.photo-replacement-evidence.v1",
        requestId,replacementId:activeReplacementRequest.replacementId,requestSha256,
        sourceSnapshotSha256:activeReplacementRequest.sourceSnapshotSha256,
        sourcePhotoId,candidatePhotoId:activeReplacementRequest.candidatePhotoId,
        sourceDrawingDocumentId:activeReplacementRequest.sourceDrawingDocumentId,
        candidateDrawingDocumentId:activeReplacementRequest.candidateDrawingDocumentId,
        photo:{...managedSource.photoSource,protectedPhotoId:activeReplacementRequest.candidatePhotoId,blobId:randomUUID(),
          sourceLocator:{kind:"DIRECT_PROTECTED_UPLOAD",uploadId:randomUUID()},
          objectKey:`protected/sha256/bb/${photoSha}`,sha256:photoSha},
        render:{drawingRevisionId:replacementRevisionId,revisionNumber:3,
          verifiedAt:now.toISOString(),source:{kind:"DRAWPILE_REVISION_PNG",
            drawingDocumentId:candidateDrawingId,drawingRevisionId:replacementRevisionId,
            revisionNumber:3,objectKey:`sha256/cc/${renderSha}`,sha256:renderSha,byteSize:2048,
            mimeType:"image/png",recordingPrefixSha256:"5".repeat(64),
            snapshotSha256:"6".repeat(64),lineMappingSha256:"7".repeat(64)}},
        problems:mapped.map((item,index)=>({sourceProblemId:item.rockdev_problem_id,
          candidateProblemId: index===0 ? candidateProblemIdOne : candidateProblemIdTwo,
          stableCode:item.stable_code,semanticLayerId: index===0 ? semanticLayerIdOne : semanticLayerIdTwo,
          drawpileLayerId:String(index+1),catalogEntityId:item.problem_entity_id,
          expectedCatalogVersion:item.current_version,problemName:item.canonical_name,
          grade:item.grade_system&&item.grade_value ? {system:item.grade_system,value:item.grade_value}:null,
          description:item.description,characteristics:[],verifiedPixelCount:100+index})),
        generatedAt:now.toISOString(),expiresAt:new Date(now.getTime()+60_000).toISOString()};
    };
    const candidateProblemIdOne=randomUUID(),candidateProblemIdTwo=randomUUID(),
      semanticLayerIdOne=randomUUID(),semanticLayerIdTwo=randomUUID();
    tamperCopy=true;
    assert.equal((await post(`/v4/catalog/managed-links/${admitted.linkId}/photo-replacements`,
      replacementRequest,409)).error,"media_copy_conflict");
    assert.equal((await readPool.query<{current_version:number}>(
      "SELECT current_version FROM catalog.entities WHERE id=$1",[managedTopo.entityId])).rows[0]!.current_version,2);
    tamperCopy=false;
    const replacement=CatalogPhotoReplacementReceiptSchema.parse(await post(
      `/v4/catalog/managed-links/${admitted.linkId}/photo-replacements`,replacementRequest,201));
    assert.equal(replacement.topoVersion,3);
    assert.equal(replacement.problems.length,2);
    assert.equal((await readPool.query<{photo_asset_id:string;drawing_document_id:string}>(`
      SELECT photo_asset_id,drawing_document_id FROM catalog.topos WHERE entity_id=$1`,
    [managedTopo.entityId])).rows[0]?.drawing_document_id,candidateDrawingId);
    assert.equal(CatalogPhotoReplacementReceiptSchema.parse(await post(
      `/v4/catalog/managed-links/${admitted.linkId}/photo-replacements`,replacementRequest,200)).replayed,true);
    const staleReplacement={...replacementRequest,replacementId:randomUUID(),idempotencyKey:randomUUID(),
      candidatePhotoId:randomUUID(),expectedTopoVersion:2};
    activeReplacementRequest=staleReplacement;
    assert.equal((await post(`/v4/catalog/managed-links/${admitted.linkId}/photo-replacements`,
      staleReplacement,409)).error,"link_changed");
    const managedConflictRequest={...managedRevision,idempotencyKey:`managed-conflict:${randomUUID()}`,sourceRevision:"drawing:3:metadata:1",
      operations:[{operation:"TOPO_UPDATE",expectedCatalogVersion:1,render:managedRender("6".repeat(64),3)}]};
    assert.equal((await post(`/v1/catalog/managed-links/${admitted.linkId}/revisions`,
      managedConflictRequest,409)).error,"media_evidence_mismatch");
    await post(`/v1/catalog/managed-links/${admitted.linkId}/disconnect`,{mutationId:randomUUID(),reason:"Fixture curator disconnect after conflict"},200);
    const unnamedRoute: CatalogProposalChangeV2 = { entityKind: "ROUTE", localRef: ref(), routeType: "SPORT",
      name: "", place: { kind: "CATALOG", catalogEntityId: wallId, catalogVersion: 1 }, visibility: "PUBLIC" };
    const unnamedRouteProposal = await submit(envelope(unnamedRoute));
    const unnamedRoutePublished = await publish(unnamedRouteProposal.id, createDecision(unnamedRoute.localRef));
    const unnamedRouteId = unnamedRoutePublished.entities[0].entityId as string;
    assert.equal((await readPool.query("SELECT canonical_name FROM catalog.routes WHERE entity_id=$1", [unnamedRouteId])).rows[0].canonical_name, "");
    const unnamedRouteSearch = CatalogSearchPageSchema.parse(await get(`/v2/catalog/search?entityKind=ROUTE&ancestorId=${wallId}&q=Unnamed`));
    assert.equal(unnamedRouteSearch.results.find(item => item.id === unnamedRouteId)?.name, "Unnamed route");

    const unnamedProblem: CatalogProposalChangeV2 = { entityKind: "PROBLEM", localRef: ref(), name: "",
      boulder: { kind: "CATALOG", catalogEntityId: managedBoulder.entityId, catalogVersion: 1 }, visibility: "MEMBERS" };
    const unnamedProblemProposal = await submit(envelope(unnamedProblem));
    const unnamedProblemPublished = await publish(unnamedProblemProposal.id, createDecision(unnamedProblem.localRef));
    const unnamedProblemId = unnamedProblemPublished.entities[0].entityId as string;
    assert.deepEqual((await readPool.query("SELECT canonical_name,presentation_name FROM catalog.problems WHERE entity_id=$1", [unnamedProblemId])).rows[0],
      { canonical_name: "", presentation_name: "Unnamed problem" });
    const unnamedProblemSearch = CatalogSearchPageSchema.parse(await get(`/v2/catalog/search?entityKind=PROBLEM&ancestorId=${managedBoulder.entityId}&q=Unnamed`));
    assert.equal(unnamedProblemSearch.results.find(item => item.id === unnamedProblemId)?.name, "Unnamed problem");
    denied = true;
    assert.equal((await publish(pitchProposal.id, pitchDecision, 403)).error, "permission_denied");
  } finally { await server.close(); }
}
