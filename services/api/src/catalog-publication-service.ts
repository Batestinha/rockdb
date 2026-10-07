import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  CatalogPublicationBodySchema,
  CatalogPublicationRequestSchema,
  CatalogPublicationResponseSchema,
  CatalogProposalEnvelopeV2Schema,
  CatalogProposalEnvelopeV3Schema,
  CatalogProposalEnvelopeV4Schema,
  CatalogProposalEnvelopeV5Schema,
  CatalogProposalEnvelopeV6Schema,
  CatalogProposalEnvelopeV1Schema,
  catalogChangeReferencesV2,
  catalogChangeReferencesV3,
  catalogChangeReferencesV4,
  catalogChangeReferencesV5,
  catalogChangeReferencesV6,
  CatalogCharacteristicV3Schema,
  UuidSchema,
  type CatalogPublicationRequest,
  type CatalogPublicationResponse,
  type CatalogProposalEnvelopeV2,
  type CatalogProposalEnvelopeV3,
  type CatalogProposalEnvelopeV4,
  type CatalogProposalEnvelopeV5,
  type CatalogProposalEnvelopeV6,
  type CatalogEntityReferenceV2,
  type CatalogProposalEnvelopeV1,
} from "@topomare/rockdb-contracts";
import {publishSharedApproach,SharedApproachPublicationError} from "./catalog-shared-approach-publication.js";
import type { PoolClient } from "pg";
import type { DatabasePool } from "./database.js";
import type { CatalogSourceMediaService, PreparedSourceEvidence } from "./catalog-source-media-service.js";
import { projectActiveV1ForPublication } from "./catalog-v1-compatibility.js";

export { CatalogPublicationBodySchema, CatalogPublicationRequestSchema };
export type { CatalogPublicationRequest };
export type CatalogPublicationResult = CatalogPublicationResponse;

const PublicationReceiptResultSchema = CatalogPublicationResponseSchema.omit({ created: true });

export class CatalogPublicationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

type CurrentEnvelope=CatalogProposalEnvelopeV2|CatalogProposalEnvelopeV3|CatalogProposalEnvelopeV4|CatalogProposalEnvelopeV5|CatalogProposalEnvelopeV6;
type ProposalChange = CurrentEnvelope["changes"][number];
type PlaceChange = Extract<ProposalChange, { entityKind: "PLACE" }>;
type ProblemChange = Extract<ProposalChange, { entityKind: "PROBLEM" }>;
type RouteChange = Extract<ProposalChange, { entityKind: "ROUTE" }>;
type PitchChange = Extract<ProposalChange, { entityKind: "PITCH" }>;
type TopoChange = Extract<ProposalChange, { entityKind: "TOPO"; origin: "ROCKDEV_DRAWPILE" }>;
type SourceChange = Extract<ProposalChange, { review: unknown }>;
type RockdevAccessChange=Extract<CatalogProposalEnvelopeV3["changes"][number],{entityKind:"ACCESS_FEATURE"}>;
type PublicationDecision = CatalogPublicationRequest["decisions"][number];

interface PublishedEntity {
  entityId: string;
  version: number;
}

interface ProposalRow {
  state: string;
  source_system: string;
  source_record_id: string;
  source_version: string;
  idempotency_key: string;
  schema_version: number;
  submitted_by: string;
  payload: unknown;
  payload_sha256: string;
}

interface TopoCheckpointRow {
  id: string;
  topo_local_ref: string;
  photo_asset_id: string;
  export_asset_id: string;
  photo_blob_sha256: string;
  background_pixel_sha256: string;
  drawing_document_id: string;
  drawing_export_bundle_id: string;
  export_bundle_sha256: string;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function publicationConstraintError(error: unknown): CatalogPublicationError | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const postgresError = error as { code?: unknown; constraint?: unknown };
  if (postgresError.code === "23505" && postgresError.constraint === "pitches_route_entity_id_pitch_number_key") {
    return new CatalogPublicationError("pitch_number_conflict", "another pitch already occupies this number in the selected route");
  }
  if (postgresError.code !== "23514" || typeof postgresError.constraint !== "string") {
    return undefined;
  }
  if (postgresError.constraint === "catalog_place_hierarchy_acyclic") {
    return new CatalogPublicationError(
      "place_hierarchy_cycle",
      "publication would create a cycle in the catalog place hierarchy",
    );
  }
  if (["catalog_route_requires_climbing_place", "catalog_pitch_requires_multipitch_route"].includes(postgresError.constraint)) {
    return new CatalogPublicationError("reference_kind_mismatch", "route and pitch parents must retain their required Catalog kinds");
  }
  if (
    postgresError.constraint === "catalog_problem_requires_boulder" ||
    postgresError.constraint === "catalog_boulder_kind_referenced"
  ) {
    return new CatalogPublicationError(
      "boulder_kind_invariant",
      "catalog problems must remain attached to a boulder place",
    );
  }
  return undefined;
}

function orderPlaces(changes: PlaceChange[], allChanges: Map<string, ProposalChange>): PlaceChange[] {
  const pending = new Map(changes.map((change) => [change.localRef, change]));
  const ordered: PlaceChange[] = [];
  const resolved = new Set<string>();

  while (pending.size > 0) {
    let progressed = false;
    for (const [localRef, change] of pending) {
      if (change.parent?.kind === "SOURCE") {
        const parentChange = allChanges.get(change.parent.localRef);
        if (!parentChange) {
          throw new CatalogPublicationError(
            "source_reference_missing",
            `place ${localRef} references missing source parent ${change.parent.localRef}`,
          );
        }
        if (parentChange.entityKind !== "PLACE") {
          throw new CatalogPublicationError(
            "source_reference_kind_mismatch",
            `place ${localRef} parent is not a place`,
          );
        }
        if (!resolved.has(parentChange.localRef)) continue;
      }
      ordered.push(change);
      resolved.add(localRef);
      pending.delete(localRef);
      progressed = true;
    }
    if (!progressed) {
      throw new CatalogPublicationError(
        "place_hierarchy_cycle",
        "proposal place hierarchy contains a cycle",
      );
    }
  }
  return ordered;
}

export class CatalogPublicationService {
  constructor(private readonly pool: DatabasePool, private readonly sourceMedia?: Pick<CatalogSourceMediaService, "prepare">) {}

  async publish(
    requestInput: CatalogPublicationRequest,
    curatorUserId: string,
    authorizationDecisionIdInput: string,
  ): Promise<CatalogPublicationResult> {
    const request = CatalogPublicationRequestSchema.parse(requestInput);
    const curatorId = UuidSchema.parse(curatorUserId);
    const authorizationDecisionId = UuidSchema.parse(authorizationDecisionIdInput);
    const normalizedRequest = {
      ...request,
      decisions: [...request.decisions].sort((left, right) =>
        left.localRef.localeCompare(right.localRef),
      ),
    };
    const requestSha256 = sha256(canonicalJson(normalizedRequest));
    const preparedSource = this.sourceMedia ? await this.sourceMedia.prepare(request.proposalId) : undefined;
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      const proposalResult = await client.query<ProposalRow>(
        `
          SELECT state, source_system, source_record_id, source_version,
                 idempotency_key, schema_version, submitted_by, payload, payload_sha256
          FROM catalog.publication_proposals
          WHERE id = $1
          FOR UPDATE
        `,
        [request.proposalId],
      );
      const proposal = proposalResult.rows[0];
      if (!proposal) {
        throw new CatalogPublicationError("proposal_not_found", "catalog proposal was not found");
      }

      let originalV1: CatalogProposalEnvelopeV1 | undefined;
      let currentEnvelope:CurrentEnvelope|undefined;
      if (proposal.schema_version === 1 && (await client.query(
        "SELECT proposal_id FROM catalog.active_v1_proposals WHERE proposal_id=$1", [request.proposalId])).rows[0]) {
        originalV1 = CatalogProposalEnvelopeV1Schema.parse(proposal.payload);
      }else if(proposal.schema_version===2){
        const parsed=CatalogProposalEnvelopeV2Schema.safeParse(proposal.payload);
        if(parsed.success)currentEnvelope=parsed.data;
      }else if(proposal.schema_version===3){
        const parsed=CatalogProposalEnvelopeV3Schema.safeParse(proposal.payload);
        if(parsed.success)currentEnvelope=parsed.data;
      }else if(proposal.schema_version===4){
        const parsed=CatalogProposalEnvelopeV4Schema.safeParse(proposal.payload);
        if(parsed.success)currentEnvelope=parsed.data;
      }else if(proposal.schema_version===5){
        const parsed=CatalogProposalEnvelopeV5Schema.safeParse(proposal.payload);
        if(parsed.success)currentEnvelope=parsed.data;
      }else if(proposal.schema_version===6){
        const parsed=CatalogProposalEnvelopeV6Schema.safeParse(proposal.payload);
        if(parsed.success)currentEnvelope=parsed.data;
      }else{
        throw new CatalogPublicationError("archived_proposal", "Historical proposals are read-only; submit current changes from the source review.");
      }
      if(!originalV1&&!currentEnvelope){
        throw new CatalogPublicationError(
          "proposal_integrity_failed",
          "proposal payload does not match the catalog proposal contract",
        );
      }
      this.assertProposalIntegrity(proposal, originalV1 ?? currentEnvelope!);

      if (proposal.state === "ACCEPTED") {
        const replay = await this.acceptedReplay(client, request.proposalId, requestSha256);
        await client.query("COMMIT");
        return replay;
      }
      if(proposal.source_system==="ROCKDEV"&&proposal.schema_version<4){
        throw new CatalogPublicationError("proposal_contract_upgrade_required",
          "Older Rockdev proposals remain readable evidence; submit a Catalog v4 proposal for publication");
      }
      if (!(["SUBMITTED", "IN_REVIEW"] as string[]).includes(proposal.state)) {
        throw new CatalogPublicationError(
          "proposal_not_publishable",
          `proposal in state ${proposal.state} cannot be published`,
        );
      }
      let envelope: CurrentEnvelope;
      try { envelope = originalV1 ? await projectActiveV1ForPublication(client, originalV1) : currentEnvelope!; }
      catch { throw new CatalogPublicationError("reference_kind_mismatch", "V1 proposal requires valid current Catalog references"); }

      const topoChanges = envelope.changes.filter(
        (change): change is TopoChange => change.entityKind === "TOPO" && change.origin === "ROCKDEV_DRAWPILE",
      );
      const sourceChanges = envelope.changes.filter((change): change is SourceChange => "review" in change);
      for (const change of sourceChanges) this.assertPreparedSource(preparedSource, request.proposalId, proposal.payload_sha256, change);
      const topoCheckpoints = await this.loadTopoCheckpoints(
        client,
        request.proposalId,
        topoChanges,
      );

      const changes = new Map<string, ProposalChange>();
      for (const change of envelope.changes) {
        if (changes.has(change.localRef)) {
          throw new CatalogPublicationError(
            "duplicate_local_ref",
            `proposal contains duplicate localRef ${change.localRef}`,
          );
        }
        changes.set(change.localRef, change);
      }
      const decisions = new Map(request.decisions.map((decision) => [decision.localRef, decision]));
      if (
        decisions.size !== changes.size ||
        [...changes.keys()].some((localRef) => !decisions.has(localRef))
      ) {
        throw new CatalogPublicationError(
          "decision_set_mismatch",
          "publication decisions must cover every proposal change exactly once",
        );
      }

      const duplicateTargets = new Set<string>();
      for (const decision of decisions.values()) {
        if (decision.action === "CREATE") continue;
        if (duplicateTargets.has(decision.targetEntityId)) {
          throw new CatalogPublicationError(
            "duplicate_target",
            "one proposal cannot publish multiple changes into the same catalog entity",
          );
        }
        duplicateTargets.add(decision.targetEntityId);
      }

      const places = envelope.changes.filter(
        (change): change is PlaceChange => change.entityKind === "PLACE",
      );
      if (envelope.changes.some((change) => change.entityKind !== "TOPO")) {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('catalog.place-hierarchy.v1', 0))",
        );
      }
      const existingTargets = [...decisions.values()]
        .filter((decision): decision is Exclude<PublicationDecision, { action: "CREATE" }> =>
          decision.action !== "CREATE",
        )
        .map((decision) => decision.targetEntityId)
        .sort();
      const acceptedReferences = envelope.changes.flatMap(change=>envelope.schemaVersion===6
        ? catalogChangeReferencesV6(change as CatalogProposalEnvelopeV6["changes"][number])
        : envelope.schemaVersion===5
        ? catalogChangeReferencesV5(change as CatalogProposalEnvelopeV5["changes"][number])
        : envelope.schemaVersion===4
        ? catalogChangeReferencesV4(change as CatalogProposalEnvelopeV4["changes"][number])
        : envelope.schemaVersion===3
        ? catalogChangeReferencesV3(change as CatalogProposalEnvelopeV3["changes"][number])
        : catalogChangeReferencesV2(change as CatalogProposalEnvelopeV2["changes"][number]))
        .filter(reference => reference.kind === "CATALOG");
      const lockedIds = [...new Set([...existingTargets, ...acceptedReferences.map(reference => reference.catalogEntityId)])].sort();
      if(envelope.changes.some(c=>c.entityKind==='ACCESS_FEATURE'||c.entityKind==='PLACE'))
        await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('catalog-shared-approach-write.v4',0))`);
      if (lockedIds.length > 0) {
        const locked = await client.query<{ id: string; state: string; current_version: number }>(
          `
            SELECT id, state, current_version
            FROM catalog.entities
            WHERE id = ANY($1::uuid[])
            ORDER BY id
            FOR UPDATE
          `,
          [lockedIds],
        );
        const rows = new Map(locked.rows.map(row => [row.id.toLowerCase(), row]));
        for (const reference of acceptedReferences) {
          const row = rows.get(reference.catalogEntityId.toLowerCase());
          if (!row || row.state !== "PUBLISHED" || row.current_version !== reference.catalogVersion) {
            throw new CatalogPublicationError("catalog_reference_version_conflict", "a selected Catalog reference is missing, retired or changed since review");
          }
        }
      }

      const published = new Map<string, PublishedEntity>();
      const preparationOrder = [...envelope.changes].sort((left, right) => {
        const leftDecision = decisions.get(left.localRef)!;
        const rightDecision = decisions.get(right.localRef)!;
        const leftKey =
          leftDecision.action === "CREATE"
            ? `1:${left.localRef}`
            : `0:${leftDecision.targetEntityId}`;
        const rightKey =
          rightDecision.action === "CREATE"
            ? `1:${right.localRef}`
            : `0:${rightDecision.targetEntityId}`;
        return leftKey.localeCompare(rightKey);
      });
      for (const change of preparationOrder) {
        published.set(
          change.localRef,
          await this.prepareEntity(
            client,
            envelope,
            change,
            decisions.get(change.localRef)!,
          ),
        );
      }

      const plannedParents = new Map<string, string | undefined>();
      for (const change of places) {
        plannedParents.set(
          change.localRef,
          await this.resolvePlaceParent(client, change, changes, published),
        );
      }
      await this.assertFinalPlaceGraphIsAcyclic(client, places, published, plannedParents);

      for (const change of orderPlaces(places, changes)) {
        const parentId = plannedParents.get(change.localRef);
        const entity = published.get(change.localRef)!;

        if (entity.version === 1) {
          await client.query(
            `
              INSERT INTO catalog.places (
                entity_id, place_kind, parent_entity_id, canonical_name, aliases, location
              ) VALUES (
                $1, $2, $3, $4, $5,
                CASE WHEN $6::jsonb IS NULL THEN NULL
                     ELSE ST_SetSRID(ST_GeomFromGeoJSON($6::jsonb), 4326)
                END
              )
            `,
            [
              entity.entityId,
              change.placeKind,
              parentId,
              change.name,
              change.aliases,
              change.location ? JSON.stringify(change.location) : null,
            ],
          );
        } else {
          const updated = await client.query(
            `
              UPDATE catalog.places
              SET place_kind = $2,
                  parent_entity_id = $3,
                  canonical_name = $4,
                  aliases = $5,
                  location = CASE WHEN $6::jsonb IS NULL THEN NULL
                                  ELSE ST_SetSRID(ST_GeomFromGeoJSON($6::jsonb), 4326)
                             END
              WHERE entity_id = $1
            `,
            [
              entity.entityId,
              change.placeKind,
              parentId,
              change.name,
              change.aliases,
              change.location ? JSON.stringify(change.location) : null,
            ],
          );
          if (updated.rowCount !== 1) {
            throw new CatalogPublicationError("catalog_shape_missing", "catalog place row is missing");
          }
        }
        if(envelope.schemaVersion>=3&&"characteristics" in change){
          await this.replaceCharacteristics(client,entity.entityId,request.proposalId,change.characteristics);
        }
        await this.recordPublication(
          client,
          request.proposalId,
          envelope,
          change,
          decisions.get(change.localRef)!,
          entity,
          curatorId,
          authorizationDecisionId,
          request.reason,
          requestSha256,
          { parentEntityId: parentId }, originalV1,
        );
        published.set(change.localRef, entity);
      }

      const problems = envelope.changes.filter(
        (change): change is ProblemChange => change.entityKind === "PROBLEM",
      );
      for (const change of problems) {
        const boulderId = await this.resolveReference(client, change.boulder, published, "BOULDER");
        if (!boulderId) {
          throw new CatalogPublicationError("boulder_required", "problem must reference a boulder");
        }
        const entity = published.get(change.localRef)!;
        if ("stableCode" in change) {
          const retained = await this.problemStableCode(client, entity.entityId);
          if (retained && retained !== change.stableCode) throw new CatalogPublicationError(
            "problem_stable_code_conflict", "an accepted problem's immutable code cannot change");
        }
        const problemRow = await client.query(entity.version===1
          ?`INSERT INTO catalog.problems(entity_id,boulder_entity_id,canonical_name,stable_code,grade_system,grade_value,description)
            VALUES($1,$2,$3,$4,$5,$6,$7)`
          :`UPDATE catalog.problems SET boulder_entity_id=$2,canonical_name=$3,stable_code=$4,grade_system=$5,
            grade_value=$6,description=$7 WHERE entity_id=$1`,
          [entity.entityId,boulderId,change.name,"stableCode" in change?change.stableCode:null,
            change.gradeSystem??null,change.gradeValue??null,change.description??null]);
        if (problemRow.rowCount !== 1) {
          throw new CatalogPublicationError("catalog_shape_missing", "catalog problem row is missing");
        }
        if(envelope.schemaVersion>=3&&"characteristics" in change){
          await this.replaceCharacteristics(client,entity.entityId,request.proposalId,change.characteristics);
        }
        await this.recordPublication(
          client,
          request.proposalId,
          envelope,
          change,
          decisions.get(change.localRef)!,
          entity,
          curatorId,
          authorizationDecisionId,
          request.reason,
          requestSha256,
          { boulderEntityId: boulderId }, originalV1,
        );
        published.set(change.localRef, entity);
      }

      const accessChanges=envelope.schemaVersion>=3?envelope.changes.filter(
        (change):change is RockdevAccessChange=>change.entityKind==="ACCESS_FEATURE" && !("paths" in change),
      ):[];
      for(const featureKind of ["PARKING","SECTOR_MARKER","APPROACH"] as const){
        for(const change of accessChanges.filter(item=>item.featureKind===featureKind)){
          const entity=published.get(change.localRef)!;
          let placeEntityId:string|null=null,parkingEntityId:string|null=null,destinationEntityId:string|null=null;
          const resolvedReferences:Record<string,string|undefined>={};
          if(change.featureKind==="PARKING"){
            if(entity.version>1)await this.assertRockdevFeatureKind(client,entity.entityId,"PARKING");
          }else if(change.featureKind==="SECTOR_MARKER"){
            if(entity.version>1)await this.assertRockdevFeatureKind(client,entity.entityId,"SECTOR_MARKER");
            placeEntityId=(await this.resolveReference(client,change.place,published,"SECTOR"))!;
            resolvedReferences.placeEntityId=placeEntityId;
          }else{
            if(entity.version>1)await this.assertRockdevFeatureKind(client,entity.entityId,"APPROACH");
            parkingEntityId=await this.resolveRockdevAccessReference(client,change.parking,published,"PARKING");
            destinationEntityId=change.destination.kind==="BOULDER"
              ?(await this.resolveReference(client,change.destination.boulder,published,"BOULDER"))!
              :await this.resolveRockdevAccessReference(client,change.destination.accessPoint,published,"SECTOR_MARKER");
            resolvedReferences.parkingEntityId=parkingEntityId;
            resolvedReferences.destinationEntityId=destinationEntityId;
          }
          const values=[entity.entityId,change.featureKind,change.name,JSON.stringify(change.geometry),
            change.notes??null,change.featureKind==="PARKING"?change.capacity??null:null,JSON.stringify(change.provenance),
            placeEntityId,parkingEntityId,destinationEntityId,change.featureKind==="APPROACH"?change.direction:null,
            change.featureKind==="APPROACH"?change.distanceMetres:null,
            change.featureKind==="APPROACH"?change.estimatedMinutes??null:null,canonicalJson(change)];
          const saved=await client.query(entity.version===1
            ?`INSERT INTO catalog.rockdev_access_features(entity_id,feature_kind,canonical_name,geometry,notes,capacity,
              provenance,place_entity_id,parking_entity_id,destination_entity_id,direction,distance_metres,estimated_minutes,published_change)
              VALUES($1,$2,$3,ST_SetSRID(ST_GeomFromGeoJSON($4::jsonb),4326),$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14::jsonb)`
            :`UPDATE catalog.rockdev_access_features SET feature_kind=$2,canonical_name=$3,
              geometry=ST_SetSRID(ST_GeomFromGeoJSON($4::jsonb),4326),notes=$5,capacity=$6,provenance=$7::jsonb,
              place_entity_id=$8,parking_entity_id=$9,destination_entity_id=$10,direction=$11,distance_metres=$12,
              estimated_minutes=$13,published_change=$14::jsonb WHERE entity_id=$1`,values);
          if(saved.rowCount!==1)throw new CatalogPublicationError("catalog_shape_missing","Rockdev access feature is missing");
          await client.query("DELETE FROM catalog.rockdev_parking_served_places WHERE parking_entity_id=$1",[entity.entityId]);
          if(change.featureKind==="PARKING"){
            for(const [sortOrder,reference] of change.servedPlaces.entries()){
              const placeId=(await this.resolveReference(client,reference,published,"AREA_OR_SECTOR"))!;
              resolvedReferences[`servedPlace:${sortOrder}`]=placeId;
              await client.query(`INSERT INTO catalog.rockdev_parking_served_places
                (parking_entity_id,place_entity_id,sort_order) VALUES($1,$2,$3)`,[entity.entityId,placeId,sortOrder]);
            }
          }
          await this.replaceCharacteristics(client,entity.entityId,request.proposalId,change.characteristics);
          await this.recordPublication(client,request.proposalId,envelope,change,decisions.get(change.localRef)!,entity,
            curatorId,authorizationDecisionId,request.reason,requestSha256,resolvedReferences,originalV1);
          published.set(change.localRef,entity);
        }
      }

      if(envelope.schemaVersion>=5)for(const change of envelope.changes){
        if(!('paths' in change))continue;
        const entity=published.get(change.localRef)!;
        let references:Record<string,string>;
        try{references=await publishSharedApproach(client,request.proposalId,entity.entityId,entity.version,change,
            async(reference,kind)=>kind==='SECTOR'
              ?(await this.resolveReference(client,reference,published,'SECTOR'))!
              :this.resolveRockdevAccessReference(client,reference,published,kind));}
        catch(e){if(e instanceof SharedApproachPublicationError)throw new CatalogPublicationError(e.code,e.message);throw e;}
        await this.recordPublication(client,request.proposalId,envelope,change,decisions.get(change.localRef)!,entity,
          curatorId,authorizationDecisionId,request.reason,requestSha256,references,originalV1);
      }

      for (const change of envelope.changes.filter((item): item is RouteChange => item.entityKind === "ROUTE")) {
        const placeId = await this.resolveReference(client, change.place, published, "CLIMBING");
        const entity = published.get(change.localRef)!;
        const values = [entity.entityId, placeId, change.routeType, change.name, change.gradeSystem ?? null,
          change.gradeValue ?? null, change.lengthMetres ?? null, change.description ?? null];
        const saved = await client.query(entity.version === 1
          ? `INSERT INTO catalog.routes(entity_id,place_entity_id,route_type,canonical_name,grade_system,grade_value,length_metres,description)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8)`
          : `UPDATE catalog.routes SET place_entity_id=$2,route_type=$3,canonical_name=$4,grade_system=$5,grade_value=$6,
             length_metres=$7,description=$8 WHERE entity_id=$1`, values);
        if (saved.rowCount !== 1) throw new CatalogPublicationError("catalog_shape_missing", "catalog route row is missing");
        await this.recordPublication(client, request.proposalId, envelope, change, decisions.get(change.localRef)!, entity,
          curatorId, authorizationDecisionId, request.reason, requestSha256, { placeEntityId: placeId });
      }
      for (const change of envelope.changes.filter((item): item is PitchChange => item.entityKind === "PITCH")) {
        const routeId = change.route.kind === "SOURCE" ? published.get(change.route.localRef)?.entityId : change.route.catalogEntityId;
        const parent = await client.query(`SELECT route.entity_id FROM catalog.routes route
          JOIN catalog.entities entity ON entity.id=route.entity_id
          WHERE route.entity_id=$1 AND route.route_type='MULTIPITCH' AND entity.state='PUBLISHED'`, [routeId]);
        if (!parent.rows[0]) throw new CatalogPublicationError("reference_kind_mismatch", "pitch must reference a published multipitch route");
        const entity = published.get(change.localRef)!;
        const values = [entity.entityId, routeId, change.pitchNumber, change.name ?? null, change.gradeSystem ?? null,
          change.gradeValue ?? null, change.lengthMetres ?? null, change.description ?? null];
        const saved = await client.query(entity.version === 1
          ? `INSERT INTO catalog.pitches(entity_id,route_entity_id,pitch_number,canonical_name,grade_system,grade_value,length_metres,description)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8)`
          : `UPDATE catalog.pitches SET route_entity_id=$2,pitch_number=$3,canonical_name=$4,grade_system=$5,grade_value=$6,
             length_metres=$7,description=$8 WHERE entity_id=$1`, values);
        if (saved.rowCount !== 1) throw new CatalogPublicationError("catalog_shape_missing", "catalog pitch row is missing");
        await this.recordPublication(client, request.proposalId, envelope, change, decisions.get(change.localRef)!, entity,
          curatorId, authorizationDecisionId, request.reason, requestSha256, { routeEntityId: routeId });
      }

      for (const change of topoChanges) {
        const checkpoint = topoCheckpoints.get(change.localRef)!;
        const entity = published.get(change.localRef)!;
        const drawingRevision="drawingRevision" in change?change.drawingRevision:undefined;
        if (entity.version === 1) {
          await client.query(
            `
              INSERT INTO catalog.topos (
                entity_id, photo_asset_id, export_asset_id,
                background_sha256, drawing_document_id, media_checkpoint_id,
                managed_drawing_revision_id,managed_revision_number,managed_rendered_png_sha256,managed_render_verified_at
              ) VALUES ($1, $2, $3, $4, $5, $6,$7,$8,$9,$10)
            `,
            [
              entity.entityId,
              checkpoint.photo_asset_id,
              checkpoint.export_asset_id,
              checkpoint.background_pixel_sha256,
              checkpoint.drawing_document_id,
              checkpoint.id,
              drawingRevision?.drawingRevisionId??null,
              drawingRevision?.revisionNumber??null,
              drawingRevision?.renderedPngSha256??null,
              drawingRevision?.verifiedAt??null,
            ],
          );
        } else {
          const updated = await client.query(
            `
              UPDATE catalog.topos
              SET photo_asset_id = $2,
                  export_asset_id = $3,
                  background_sha256 = $4,
                  drawing_document_id = $5,
                  media_checkpoint_id = $6,
                  managed_drawing_revision_id=$7,
                  managed_revision_number=$8,
                  managed_rendered_png_sha256=$9,
                  managed_render_verified_at=$10
              WHERE entity_id = $1
            `,
            [
              entity.entityId,
              checkpoint.photo_asset_id,
              checkpoint.export_asset_id,
              checkpoint.background_pixel_sha256,
              checkpoint.drawing_document_id,
              checkpoint.id,
              drawingRevision?.drawingRevisionId??null,
              drawingRevision?.revisionNumber??null,
              drawingRevision?.renderedPngSha256??null,
              drawingRevision?.verifiedAt??null,
            ],
          );
          if (updated.rowCount !== 1) {
            throw new CatalogPublicationError("catalog_shape_missing", "catalog topo row is missing");
          }
          await client.query("DELETE FROM catalog.topo_lines WHERE topo_entity_id = $1", [
            entity.entityId,
          ]);
        }

        const resolvedProblems: Record<string, string> = {};
        for (const [sortOrder, line] of change.lines.entries()) {
          const problemId = await this.resolveProblemReference(client, line.problem, published);
          if (envelope.schemaVersion >= 4 && await this.problemStableCode(client, problemId) !== line.label) {
            throw new CatalogPublicationError("problem_stable_code_conflict",
              "Drawpile layer titles must match the accepted immutable problem code");
          }
          resolvedProblems[line.layerId] = problemId;
          await client.query(
            `
              INSERT INTO catalog.topo_lines (
                topo_entity_id, problem_entity_id, layer_id, label, sort_order
              ) VALUES ($1, $2, $3, $4, $5)
            `,
            [entity.entityId, problemId, line.layerId, line.label, sortOrder],
          );
        }
        await this.recordPublication(
          client,
          request.proposalId,
          envelope,
          change,
          decisions.get(change.localRef)!,
          entity,
          curatorId,
          authorizationDecisionId,
          request.reason,
          requestSha256,
          {
            mediaCheckpointId: checkpoint.id,
            photoAssetId: checkpoint.photo_asset_id,
            exportAssetId: checkpoint.export_asset_id,
            ...(drawingRevision?{drawingRevisionId:drawingRevision.drawingRevisionId,
              drawingRevisionNumber:drawingRevision.revisionNumber,renderedPngSha256:drawingRevision.renderedPngSha256}:{}),
            ...Object.fromEntries(
              Object.entries(resolvedProblems).map(([layerId, problemId]) => [
                `problem:${layerId}`,
                problemId,
              ]),
            ),
          },
        );
        published.set(change.localRef, entity);
      }

      for (const change of sourceChanges) {
        this.assertPreparedSource(preparedSource, request.proposalId, proposal.payload_sha256, change);
        const entity = published.get(change.localRef)!;
        const references = await this.writeSourcePresentation(client, change, entity, preparedSource!);
        await this.recordPublication(client, request.proposalId, envelope, change, decisions.get(change.localRef)!, entity,
          curatorId, authorizationDecisionId, request.reason, requestSha256, {
            sourceEvidenceSha256: preparedSource!.evidence.evidenceSha256,
            sourceEvidenceVerificationId: preparedSource!.verificationId,
            ...("raster" in change ? { mediaCheckpointId: preparedSource!.checkpoint!.checkpointId } : {}),
            ...Object.fromEntries(references.map(reference => [reference.key, reference.catalogEntityId])),
          });
        for (const reference of references) {
          await client.query(`INSERT INTO catalog.source_presentation_references
            (entity_id,entity_version,reference_key,target_entity_id,target_entity_version) VALUES($1,$2,$3,$4,$5)`,
          [entity.entityId, entity.version, reference.key, reference.catalogEntityId, reference.catalogVersion]);
        }
      }

      const resultEntities = [...published.entries()]
        .map(([localRef, entity]) => ({
          localRef,
          entityId: entity.entityId,
          version: entity.version,
        }))
        .sort((left, right) => left.localRef.localeCompare(right.localRef));
      const receiptResult = { proposalId: request.proposalId, entities: resultEntities };
      const receiptJson = canonicalJson(receiptResult);
      await client.query(
        `
          INSERT INTO catalog.publication_receipts (
            proposal_id, request_sha256, result, result_sha256,
            published_by, authorization_decision_id
          ) VALUES ($1, $2, $3::jsonb, $4, $5, $6)
        `,
        [
          request.proposalId,
          requestSha256,
          receiptJson,
          sha256(receiptJson),
          curatorId,
          authorizationDecisionId,
        ],
      );
      await client.query(
        "UPDATE catalog.publication_proposals SET state = 'ACCEPTED' WHERE id = $1",
        [request.proposalId],
      );
      await client.query(
        `
          INSERT INTO catalog.outbox (topic, aggregate_id, payload)
          VALUES ('catalog.proposal.accepted', $1, $2::jsonb)
        `,
        [request.proposalId, JSON.stringify({ proposalId: request.proposalId, entities: resultEntities })],
      );
      await client.query(
        `
          INSERT INTO audit.events (
            actor_user_id, authorization_decision_id,
            action, target_type, target_id, detail
          ) VALUES ($1, $2, 'catalog.proposal.published', 'catalog.proposal', $3, $4::jsonb)
        `,
        [
          curatorId,
          authorizationDecisionId,
          request.proposalId,
          JSON.stringify({ requestSha256, entities: resultEntities }),
        ],
      );
      await client.query("COMMIT");
      return { proposalId: request.proposalId, created: true, entities: resultEntities };
    } catch (error) {
      await client.query("ROLLBACK");
      if(error&&typeof error==='object'&&'constraint' in error&&error.constraint==='catalog_shared_approach_endpoint_integrity')
        throw new CatalogPublicationError('invalid_endpoint','Update every affected approach path with this endpoint, or retire the approach in the same proposal.');
      const constraintError = publicationConstraintError(error);
      if (constraintError) throw constraintError;
      throw error;
    } finally {
      client.release();
    }
  }

  private assertPreparedSource(prepared: PreparedSourceEvidence | undefined, proposalId: string, proposalSha256: string, change: SourceChange): void {
    if (!prepared || prepared.proposalId !== proposalId || prepared.proposalPayloadSha256 !== proposalSha256 ||
        prepared.evidence.localRef !== change.localRef ||
        canonicalJson(prepared.evidence.review) !== canonicalJson(change.review) ||
        Date.parse(prepared.evidence.expiresAt) <= Date.now() ||
        (("raster" in change) && (!prepared.checkpoint || prepared.checkpoint.proposalId !== proposalId ||
          prepared.checkpoint.localRef !== change.localRef))) {
      throw new CatalogPublicationError("source_evidence_unavailable", "current source review and verified raster evidence are required before publication");
    }
  }

  private async writeSourcePresentation(client: PoolClient, change: SourceChange, entity: PublishedEntity, evidence: PreparedSourceEvidence) {
    const placeId = await this.resolveReference(client, change.place, new Map(), "PLACE");
    const references = [{ key: "place", ...change.place }];
    const requireTarget = async (reference: { catalogEntityId: string; catalogVersion: number }, kinds: string[], featureKinds?: string[]) => {
      const row = (await client.query<{ kind: string; feature_kind: string | null }>(
        `SELECT e.kind::text, f.feature_kind FROM catalog.entities e
         LEFT JOIN catalog.access_features f ON f.entity_id=e.id WHERE e.id=$1 AND e.state='PUBLISHED'`, [reference.catalogEntityId])).rows[0];
      if (!row || !kinds.includes(row.kind) || (featureKinds && !featureKinds.includes(row.feature_kind ?? ""))) {
        throw new CatalogPublicationError("reference_kind_mismatch", "selected source presentation target has an incompatible Catalog kind");
      }
    };
    const value = canonicalJson(change);
    let saved;
    if (change.entityKind === "TOPO") {
      for (const line of change.lines) {
        await requireTarget(line.target, ["PROBLEM", "ROUTE", "PITCH"]);
        references.push({ key: `line:${line.featureId}`, ...line.target });
      }
      const values = [entity.entityId, placeId, change.name, evidence.checkpoint!.checkpointId, value];
      saved = await client.query(entity.version === 1
        ? `INSERT INTO catalog.source_topos(entity_id,place_entity_id,canonical_name,media_checkpoint_id,published_change) VALUES($1,$2,$3,$4,$5::jsonb)`
        : `UPDATE catalog.source_topos SET place_entity_id=$2,canonical_name=$3,media_checkpoint_id=$4,published_change=$5::jsonb WHERE entity_id=$1`, values);
    } else if (change.entityKind === "ACCESS_MAP") {
      for (const item of change.items) if (item.target) {
        await requireTarget(item.target, ["PLACE", "ACCESS_FEATURE"]);
        references.push({ key: `feature:${item.featureId}`, ...item.target });
      }
      const values = [entity.entityId, placeId, change.name, evidence.checkpoint!.checkpointId, change.geography.state, value];
      saved = await client.query(entity.version === 1
        ? `INSERT INTO catalog.access_maps(entity_id,place_entity_id,canonical_name,media_checkpoint_id,geography_state,published_change) VALUES($1,$2,$3,$4,$5,$6::jsonb)`
        : `UPDATE catalog.access_maps SET place_entity_id=$2,canonical_name=$3,media_checkpoint_id=$4,geography_state=$5,published_change=$6::jsonb WHERE entity_id=$1`, values);
    } else if (change.entityKind === "ACCESS_FEATURE") {
      const values = [entity.entityId, placeId, change.name, change.featureKind, canonicalJson(change.geometry), change.uncertaintyMeters, value];
      saved = await client.query(entity.version === 1
        ? `INSERT INTO catalog.access_features(entity_id,place_entity_id,canonical_name,feature_kind,geometry,uncertainty_metres,published_change)
           VALUES($1,$2,$3,$4,ST_SetSRID(ST_GeomFromGeoJSON($5::jsonb),4326),$6,$7::jsonb)`
        : `UPDATE catalog.access_features SET place_entity_id=$2,canonical_name=$3,feature_kind=$4,
           geometry=ST_SetSRID(ST_GeomFromGeoJSON($5::jsonb),4326),uncertainty_metres=$6,published_change=$7::jsonb WHERE entity_id=$1`, values);
    } else {
      if (change.observation.kind === "ATTRIBUTE") {
        if (change.observation.startingPoint) {
          await requireTarget(change.observation.startingPoint, ["ACCESS_FEATURE"], ["PARKING", "TRAILHEAD"]);
          references.push({ key: "startingPoint", ...change.observation.startingPoint });
        }
        if (change.observation.approach) {
          await requireTarget(change.observation.approach, ["ACCESS_FEATURE"], ["APPROACH"]);
          references.push({ key: "approach", ...change.observation.approach });
        }
      }
      const values = [entity.entityId, placeId, change.name, change.observation.kind, value];
      saved = await client.query(entity.version === 1
        ? `INSERT INTO catalog.place_context(entity_id,place_entity_id,canonical_name,observation_kind,published_change) VALUES($1,$2,$3,$4,$5::jsonb)`
        : `UPDATE catalog.place_context SET place_entity_id=$2,canonical_name=$3,observation_kind=$4,published_change=$5::jsonb WHERE entity_id=$1`, values);
    }
    if (saved.rowCount !== 1) throw new CatalogPublicationError("catalog_shape_missing", "source presentation is missing or its source origin differs");
    return references;
  }

  private async prepareEntity(
    client: PoolClient,
    envelope: CurrentEnvelope,
    change: ProposalChange,
    decision: PublicationDecision,
  ): Promise<PublishedEntity> {
    if (decision.action === "CREATE") {
      if (change.targetCatalogEntityId !== undefined) {
        throw new CatalogPublicationError(
          "target_decision_mismatch",
          `${change.localRef} declares a catalog target and cannot be created`,
        );
      }
      const entityId = randomUUID();
      await client.query(
        `
          INSERT INTO catalog.entities (id, kind, visibility, current_version)
          VALUES ($1, $2, $3, 1)
        `,
        [entityId, change.entityKind, change.visibility],
      );
      return { entityId, version: 1 };
    }

    if (decision.action === "UPDATE") {
      if (
        change.targetCatalogEntityId !== decision.targetEntityId ||
        change.baseCatalogVersion !== decision.expectedVersion
      ) {
        throw new CatalogPublicationError(
          "target_decision_mismatch",
          `${change.localRef} update decision does not match its observed catalog target/version`,
        );
      }
    } else if (
      change.targetCatalogEntityId !== undefined &&
      (change.targetCatalogEntityId !== decision.targetEntityId ||
        change.baseCatalogVersion !== decision.expectedVersion)
    ) {
      throw new CatalogPublicationError(
        "target_decision_mismatch",
        `${change.localRef} merge decision conflicts with its observed catalog target/version`,
      );
    }

    const target = await client.query<{
      kind: string;
      state: string;
      current_version: number;
    }>(
      `
        SELECT kind, state, current_version
        FROM catalog.entities
        WHERE id = $1
        FOR UPDATE
      `,
      [decision.targetEntityId],
    );
    const entity = target.rows[0];
    if (!entity) {
      throw new CatalogPublicationError("target_not_found", "catalog target was not found");
    }
    if (entity.kind !== change.entityKind || entity.state !== "PUBLISHED") {
      throw new CatalogPublicationError(
        "target_not_publishable",
        "catalog target kind or state is incompatible with the proposal change",
      );
    }
    if (entity.current_version !== decision.expectedVersion) {
      throw new CatalogPublicationError(
        "catalog_version_conflict",
        `catalog target changed from version ${decision.expectedVersion} to ${entity.current_version}`,
      );
    }

    const source = await client.query<{ entity_id: string }>(
      `
        SELECT entity_id
        FROM catalog.source_references
        WHERE source_system = $1 AND source_record_id = $2 AND source_entity_ref = $3
      `,
      [envelope.sourceSystem, envelope.sourceRecordId, change.localRef],
    );
    const existingSourceEntity = source.rows[0]?.entity_id;
    if (decision.action === "UPDATE" && existingSourceEntity !== decision.targetEntityId) {
      throw new CatalogPublicationError(
        "source_reference_mismatch",
        "UPDATE requires an existing source reference to the selected target",
      );
    }
    if (decision.action === "MERGE" && existingSourceEntity !== undefined) {
      throw new CatalogPublicationError(
        "source_already_linked",
        "MERGE is only valid for a source record not already linked to a catalog entity",
      );
    }

    await client.query(
      `
        UPDATE catalog.entities
        SET visibility = $2, current_version = current_version + 1
        WHERE id = $1
      `,
      [decision.targetEntityId, change.visibility],
    );
    return { entityId: decision.targetEntityId, version: entity.current_version + 1 };
  }

  private async resolveReference(
    client: PoolClient,
    reference: PlaceChange["parent"] | ProblemChange["boulder"],
    published: Map<string, PublishedEntity>,
    requiredPlaceKind: "PLACE" | "BOULDER" | "CLIMBING" | "SECTOR" | "AREA_OR_SECTOR",
  ): Promise<string | undefined> {
    if (!reference) return undefined;
    const entityId =
      reference.kind === "SOURCE"
        ? published.get(reference.localRef)?.entityId
        : reference.catalogEntityId;
    if (!entityId) {
      throw new CatalogPublicationError(
        "source_reference_unresolved",
        "proposal source reference has not been published",
      );
    }
    const target = await client.query<{ kind: string; place_kind: string | null }>(
      `
        SELECT entities.kind, places.place_kind::text
        FROM catalog.entities AS entities
        LEFT JOIN catalog.places AS places ON places.entity_id = entities.id
        WHERE entities.id = $1 AND entities.state = 'PUBLISHED'
      `,
      [entityId],
    );
    const row = target.rows[0];
    if (
      !row ||
      row.kind !== "PLACE" ||
      (requiredPlaceKind === "BOULDER" && row.place_kind !== "BOULDER") ||
      (requiredPlaceKind === "CLIMBING" && !["CRAG", "SECTOR", "WALL"].includes(row.place_kind ?? "")) ||
      (requiredPlaceKind === "SECTOR"&&row.place_kind!=="SECTOR") ||
      (requiredPlaceKind === "AREA_OR_SECTOR"&&!["AREA","SECTOR"].includes(row.place_kind??""))
    ) {
      throw new CatalogPublicationError(
        "reference_kind_mismatch",
        `reference must resolve to a published ${requiredPlaceKind.toLowerCase()}`,
      );
    }
    return entityId;
  }

  private async resolveRockdevAccessReference(client:PoolClient,reference:CatalogEntityReferenceV2,
    published:Map<string,PublishedEntity>,featureKind:"PARKING"|"SECTOR_MARKER"):Promise<string>{
    const entityId=reference.kind==="SOURCE"?published.get(reference.localRef)?.entityId:reference.catalogEntityId;
    if(!entityId)throw new CatalogPublicationError("source_reference_unresolved","access source reference has not been published");
    const row=(await client.query<{feature_kind:string}>(`SELECT feature.feature_kind
      FROM catalog.rockdev_access_features feature JOIN catalog.entities entity ON entity.id=feature.entity_id
      WHERE feature.entity_id=$1 AND entity.state='PUBLISHED'`,[entityId])).rows[0];
    if(row?.feature_kind!==featureKind)throw new CatalogPublicationError("reference_kind_mismatch",
      `access reference must resolve to a ${featureKind.toLowerCase()}`);
    return entityId;
  }

  private async assertRockdevFeatureKind(client:PoolClient,entityId:string,featureKind:RockdevAccessChange["featureKind"]){
    const row=(await client.query<{feature_kind:string;shared_schema_version:number|null}>(
      "SELECT feature_kind,shared_schema_version FROM catalog.rockdev_access_features WHERE entity_id=$1 FOR UPDATE",[entityId])).rows[0];
    if(featureKind==="APPROACH"&&row?.shared_schema_version!=null)throw new CatalogPublicationError("shared_approach_contract_required",
      "Shared approaches require the current versioned shared-access contract and every Sector/path association; a legacy route cannot replace them.");
    if(row?.feature_kind!==featureKind)throw new CatalogPublicationError("target_not_publishable",
      "Rockdev access feature kind cannot change");
  }

  private async replaceCharacteristics(client:PoolClient,entityId:string,proposalId:string,
    values:readonly unknown[]):Promise<void>{
    const parsed=values.map(value=>CatalogCharacteristicV3Schema.parse(value));
    await client.query("DELETE FROM catalog.entity_characteristics WHERE entity_id=$1",[entityId]);
    for(const value of parsed)await client.query(`INSERT INTO catalog.entity_characteristics
      (entity_id,key,value_schema_version,resolution,payload,updated_by_proposal_id)
      VALUES($1,$2,$3,$4,$5::jsonb,$6)`,[entityId,value.key,value.valueSchemaVersion,value.resolution,
      JSON.stringify(value.value),proposalId]);
  }

  private async problemStableCode(client: PoolClient, entityId: string): Promise<string | undefined> {
    // Version snapshots retain the original V4 code even when a later legacy proposal changes presentation.
    const result = await client.query<{code:string}>(`SELECT snapshot->'change'->>'stableCode' AS code
      FROM catalog.entity_versions WHERE entity_id=$1 AND snapshot->'change' ? 'stableCode'
      ORDER BY version LIMIT 1`, [entityId]);
    return result.rows[0]?.code;
  }

  private async resolveProblemReference(
    client: PoolClient,
    reference: TopoChange["lines"][number]["problem"],
    published: Map<string, PublishedEntity>,
  ): Promise<string> {
    const entityId = reference.kind === "SOURCE"
      ? published.get(reference.localRef)?.entityId
      : reference.catalogEntityId;
    if (!entityId) {
      throw new CatalogPublicationError(
        "source_reference_unresolved",
        "topo problem source reference has not been published",
      );
    }
    const target = await client.query<{ id: string }>(
      `
        SELECT entities.id
        FROM catalog.entities AS entities
        JOIN catalog.problems AS problems ON problems.entity_id = entities.id
        WHERE entities.id = $1
          AND entities.kind = 'PROBLEM'
          AND entities.state = 'PUBLISHED'
      `,
      [entityId],
    );
    if (!target.rows[0]) {
      throw new CatalogPublicationError(
        "reference_kind_mismatch",
        "topo line reference must resolve to a published problem",
      );
    }
    return target.rows[0].id;
  }

  private assertProposalIntegrity(
    proposal: ProposalRow,
    envelope: CurrentEnvelope | CatalogProposalEnvelopeV1,
  ): void {
    if (sha256(canonicalJson(envelope)) !== proposal.payload_sha256) {
      throw new CatalogPublicationError(
        "proposal_integrity_failed",
        "proposal payload does not match its recorded digest",
      );
    }
    if (
      proposal.source_system !== envelope.sourceSystem ||
      proposal.source_record_id !== envelope.sourceRecordId ||
      proposal.source_version !== envelope.sourceVersion ||
      proposal.idempotency_key !== envelope.idempotencyKey ||
      proposal.schema_version !== envelope.schemaVersion ||
      proposal.submitted_by !== envelope.submittedByUserId
    ) {
      throw new CatalogPublicationError(
        "proposal_integrity_failed",
        "proposal envelope does not match its recorded identity metadata",
      );
    }
  }

  private async resolvePlaceParent(
    client: PoolClient,
    change: PlaceChange,
    changes: Map<string, ProposalChange>,
    published: Map<string, PublishedEntity>,
  ): Promise<string | undefined> {
    if (!change.parent) return undefined;
    if (change.parent.kind === "SOURCE") {
      const parentChange = changes.get(change.parent.localRef);
      if (!parentChange) {
        throw new CatalogPublicationError(
          "source_reference_missing",
          `place ${change.localRef} references missing source parent ${change.parent.localRef}`,
        );
      }
      if (parentChange.entityKind !== "PLACE") {
        throw new CatalogPublicationError(
          "source_reference_kind_mismatch",
          `place ${change.localRef} parent is not a place`,
        );
      }
      const parent = published.get(change.parent.localRef);
      if (!parent) {
        throw new CatalogPublicationError(
          "source_reference_unresolved",
          `place ${change.localRef} source parent has not been prepared`,
        );
      }
      return parent.entityId;
    }

    const target = await client.query<{ entity_id: string }>(
      `
        SELECT places.entity_id
        FROM catalog.places AS places
        JOIN catalog.entities AS entities ON entities.id = places.entity_id
        WHERE places.entity_id = $1 AND entities.state = 'PUBLISHED'
      `,
      [change.parent.catalogEntityId],
    );
    if (!target.rows[0]) {
      throw new CatalogPublicationError(
        "reference_kind_mismatch",
        "catalog parent must resolve to a published place",
      );
    }
    return target.rows[0].entity_id;
  }

  private async assertFinalPlaceGraphIsAcyclic(
    client: PoolClient,
    places: PlaceChange[],
    published: Map<string, PublishedEntity>,
    plannedParents: Map<string, string | undefined>,
  ): Promise<void> {
    const existing = await client.query<{ entity_id: string; parent_entity_id: string | null }>(
      "SELECT entity_id, parent_entity_id FROM catalog.places",
    );
    const parents = new Map<string, string | undefined>(
      existing.rows.map((row) => [row.entity_id, row.parent_entity_id ?? undefined]),
    );
    for (const place of places) {
      const entity = published.get(place.localRef);
      if (!entity) {
        throw new CatalogPublicationError(
          "source_reference_unresolved",
          `place ${place.localRef} has not been prepared`,
        );
      }
      parents.set(entity.entityId, plannedParents.get(place.localRef));
    }

    const state = new Map<string, "VISITING" | "DONE">();
    const visit = (entityId: string): void => {
      const current = state.get(entityId);
      if (current === "VISITING") {
        throw new CatalogPublicationError(
          "place_hierarchy_cycle",
          "publication would create a cycle in the catalog place hierarchy",
        );
      }
      if (current === "DONE") return;
      state.set(entityId, "VISITING");
      const parentId = parents.get(entityId);
      if (parentId !== undefined) visit(parentId);
      state.set(entityId, "DONE");
    };
    for (const entityId of parents.keys()) visit(entityId);
  }

  private async recordPublication(
    client: PoolClient,
    proposalId: string,
    envelope: CurrentEnvelope,
    change: ProposalChange,
    decision: PublicationDecision,
    entity: PublishedEntity,
    curatorUserId: string,
    authorizationDecisionId: string,
    reason: string,
    requestSha256: string,
    resolvedReferences: Record<string, string | number | undefined>,
    originalV1?: CatalogProposalEnvelopeV1,
  ): Promise<void> {
    const decisionResult = await client.query<{ id: string }>(
      `
        INSERT INTO catalog.proposal_decisions (
          proposal_id, decision, decided_by, authorization_decision_id,
          reason, detail
        ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
        RETURNING id
      `,
      [
        proposalId,
        decision.action,
        curatorUserId,
        authorizationDecisionId,
        reason,
        JSON.stringify({ localRef: change.localRef, requestSha256 }),
      ],
    );
    const decisionId = decisionResult.rows[0]!.id;
    const snapshot = {
      schemaVersion: originalV1?.schemaVersion ?? envelope.schemaVersion,
      sourceSystem: envelope.sourceSystem,
      sourceRecordId: envelope.sourceRecordId,
      sourceVersion: envelope.sourceVersion,
      change: originalV1?.changes.find(item => item.localRef === change.localRef) ?? change,
      resolvedReferences,
    };
    const snapshotJson = canonicalJson(snapshot);
    await client.query(
      `
        INSERT INTO catalog.entity_versions (
          entity_id, version, proposal_id, snapshot, snapshot_sha256, published_by
        ) VALUES ($1, $2, $3, $4::jsonb, $5, $6)
      `,
      [
        entity.entityId,
        entity.version,
        proposalId,
        snapshotJson,
        sha256(snapshotJson),
        curatorUserId,
      ],
    );
    await client.query(
      `
        INSERT INTO catalog.source_references (
          entity_id, source_system, source_record_id, source_entity_ref,
          source_version, linked_by_proposal_id
        ) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (source_system, source_record_id, source_entity_ref)
        DO NOTHING
      `,
      [
        entity.entityId,
        envelope.sourceSystem,
        envelope.sourceRecordId,
        change.localRef,
        envelope.sourceVersion,
        proposalId,
      ],
    );
    const sourceReference = await client.query<{ entity_id: string }>(
      `
        SELECT entity_id
        FROM catalog.source_references
        WHERE source_system = $1 AND source_record_id = $2 AND source_entity_ref = $3
      `,
      [envelope.sourceSystem, envelope.sourceRecordId, change.localRef],
    );
    if (sourceReference.rows[0]?.entity_id !== entity.entityId) {
      throw new CatalogPublicationError(
        "source_reference_conflict",
        "source entity is already linked to a different catalog entity",
      );
    }
    await client.query(
      `
        INSERT INTO catalog.source_observations (
          entity_id, proposal_id, source_system, source_record_id,
          source_entity_ref, source_version, observed_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      `,
      [
        entity.entityId,
        proposalId,
        envelope.sourceSystem,
        envelope.sourceRecordId,
        change.localRef,
        envelope.sourceVersion,
        curatorUserId,
      ],
    );
    await client.query(
      `
        INSERT INTO catalog.proposal_entity_links (
          proposal_id, source_entity_ref, entity_id, decision_id
        ) VALUES ($1, $2, $3, $4)
      `,
      [proposalId, change.localRef, entity.entityId, decisionId],
    );
  }

  private async acceptedReplay(
    client: PoolClient,
    proposalId: string,
    requestSha256: string,
  ): Promise<CatalogPublicationResult> {
    const receipt = await client.query<{
      request_sha256: string;
      result: unknown;
      result_sha256: string;
    }>(
      `
        SELECT request_sha256, result, result_sha256
        FROM catalog.publication_receipts
        WHERE proposal_id = $1
      `,
      [proposalId],
    );
    const row = receipt.rows[0];
    if (!row || row.request_sha256 !== requestSha256) {
      throw new CatalogPublicationError(
        "publication_replay_conflict",
        "accepted proposal was published with a different decision request",
      );
    }
    const parsed = PublicationReceiptResultSchema.safeParse(row.result);
    if (
      !parsed.success ||
      parsed.data.proposalId !== proposalId ||
      sha256(canonicalJson(parsed.data)) !== row.result_sha256
    ) {
      throw new CatalogPublicationError(
        "publication_receipt_invalid",
        "accepted proposal publication receipt failed integrity validation",
      );
    }
    return {
      proposalId,
      created: false,
      entities: parsed.data.entities,
    };
  }

  private async loadTopoCheckpoints(
    client: PoolClient,
    proposalId: string,
    changes: TopoChange[],
  ): Promise<Map<string, TopoCheckpointRow>> {
    if (changes.length === 0) return new Map();
    const result = await client.query<TopoCheckpointRow>(
      `
        SELECT id, topo_local_ref, photo_asset_id, export_asset_id,
               photo_blob_sha256, background_pixel_sha256,
               drawing_document_id, drawing_export_bundle_id,
               export_bundle_sha256
        FROM catalog.topo_media_checkpoints
        WHERE proposal_id = $1
        ORDER BY topo_local_ref
      `,
      [proposalId],
    );
    const checkpoints = new Map(result.rows.map((row) => [row.topo_local_ref, row]));
    if (
      checkpoints.size !== changes.length ||
      changes.some((change) => {
        const checkpoint = checkpoints.get(change.localRef);
        return !checkpoint ||
          checkpoint.photo_blob_sha256 !== change.photoBlobSha256 ||
          checkpoint.background_pixel_sha256 !== change.backgroundPixelSha256 ||
          checkpoint.drawing_document_id !== change.drawingDocumentId ||
          checkpoint.drawing_export_bundle_id !== change.drawingExportBundleId ||
          checkpoint.export_bundle_sha256 !== change.exportBundleSha256;
      })
    ) {
      throw new CatalogPublicationError(
        "topo_media_not_imported",
        "topo publication requires an exact Catalog media-import checkpoint",
      );
    }
    return checkpoints;
  }
}
