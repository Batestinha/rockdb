import { createHash } from "node:crypto";
import {
  canonicalJson,
  CatalogProposalEnvelopeV2Schema,
  CatalogProposalEnvelopeV3Schema,
  CatalogProposalEnvelopeV4Schema,
  CatalogProposalEnvelopeV5Schema,
  CatalogProposalEnvelopeV6Schema,
  CatalogClimbingIngestIntakeV1Schema,
  UuidSchema,
  type CatalogProposalEnvelopeV2,
  type CatalogProposalEnvelopeV3,
  type CatalogProposalEnvelopeV4,
  type CatalogProposalEnvelopeV5,
  type CatalogProposalEnvelopeV6,
  type CatalogProposalEnvelopeV1,
} from "@topomare/rockdb-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "./database.js";

export interface StoredProposal {
  id: string;
  state: string;
  payloadSha256: string;
  created: boolean;
}

export class ProposalConflictError extends Error {}

export class CatalogProposalService {
  constructor(private readonly pool: DatabasePool) {}

  async submitV1(input: CatalogProposalEnvelopeV1, authorizationDecisionId: string): Promise<StoredProposal> {
    const envelope = CatalogClimbingIngestIntakeV1Schema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await this.storeInTransaction(client, envelope, UuidSchema.parse(authorizationDecisionId));
      if (result.created) await client.query(`INSERT INTO catalog.active_v1_proposals(proposal_id,intake_contract)
        VALUES($1,'topomare.rockdb.catalog-proposal-envelope.v1')`, [result.id]);
      await client.query("COMMIT");
      return result;
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }

  async submit(
    envelopeInput: CatalogProposalEnvelopeV2,
    authorizationDecisionIdInput: string,
  ): Promise<StoredProposal> {
    const authorizationDecisionId = UuidSchema.parse(authorizationDecisionIdInput);
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");
      const proposal = await this.submitInTransaction(
        client,
        envelopeInput,
        authorizationDecisionId,
      );
      await client.query("COMMIT");
      return proposal;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async submitV3(
    envelopeInput:CatalogProposalEnvelopeV3,
    authorizationDecisionIdInput:string,
  ):Promise<StoredProposal>{
    const envelope=CatalogProposalEnvelopeV3Schema.parse(envelopeInput);
    const authorizationDecisionId=UuidSchema.parse(authorizationDecisionIdInput);
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      const proposal=await this.storeInTransaction(client,envelope,authorizationDecisionId);
      await client.query("COMMIT");
      return proposal;
    }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
  }

  async submitV4(
    envelopeInput:CatalogProposalEnvelopeV4,
    authorizationDecisionIdInput:string,
  ):Promise<StoredProposal>{
    const envelope=CatalogProposalEnvelopeV4Schema.parse(envelopeInput);
    const authorizationDecisionId=UuidSchema.parse(authorizationDecisionIdInput);
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      const proposal=await this.storeInTransaction(client,envelope,authorizationDecisionId);
      await client.query("COMMIT");
      return proposal;
    }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
  }

  async submitV5(
    envelopeInput:CatalogProposalEnvelopeV5,
    authorizationDecisionIdInput:string,
  ):Promise<StoredProposal>{
    const envelope=CatalogProposalEnvelopeV5Schema.parse(envelopeInput);
    const authorizationDecisionId=UuidSchema.parse(authorizationDecisionIdInput);
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      const proposal=await this.storeInTransaction(client,envelope,authorizationDecisionId);
      await client.query("COMMIT");
      return proposal;
    }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
  }

  async submitV6(
    envelopeInput:CatalogProposalEnvelopeV6,
    authorizationDecisionIdInput:string,
  ):Promise<StoredProposal>{
    const envelope=CatalogProposalEnvelopeV6Schema.parse(envelopeInput);
    const authorizationDecisionId=UuidSchema.parse(authorizationDecisionIdInput);
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      const proposal=await this.storeInTransaction(client,envelope,authorizationDecisionId);
      await client.query("COMMIT");
      return proposal;
    }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
  }

  async submitInTransaction(
    client: PoolClient,
    envelopeInput: CatalogProposalEnvelopeV2,
    authorizationDecisionIdInput: string,
  ): Promise<StoredProposal> {
    const envelope = CatalogProposalEnvelopeV2Schema.parse(envelopeInput);
    const authorizationDecisionId = UuidSchema.parse(authorizationDecisionIdInput);
    return this.storeInTransaction(client, envelope, authorizationDecisionId);
  }

  private async storeInTransaction(client: PoolClient,
    envelope: CatalogProposalEnvelopeV1 | CatalogProposalEnvelopeV2 | CatalogProposalEnvelopeV3 | CatalogProposalEnvelopeV4 | CatalogProposalEnvelopeV5 | CatalogProposalEnvelopeV6,
    authorizationDecisionId: string): Promise<StoredProposal> {
    const payload = canonicalJson(envelope);
    const payloadSha256 = createHash("sha256").update(payload).digest("hex");
    const inserted = await client.query<{ id: string; state: string }>(
      `
        INSERT INTO catalog.publication_proposals (
          source_system,
          source_record_id,
          source_version,
          idempotency_key,
          schema_version,
          submitted_by,
          submitted_authorization_decision_id,
          payload,
          payload_sha256
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
        ON CONFLICT (source_system, idempotency_key) DO NOTHING
        RETURNING id, state
      `,
      [
        envelope.sourceSystem,
        envelope.sourceRecordId,
        envelope.sourceVersion,
        envelope.idempotencyKey,
        envelope.schemaVersion,
        envelope.submittedByUserId,
        authorizationDecisionId,
        payload,
        payloadSha256,
      ],
    );

    const created = inserted.rows[0];
    if (created) {
      await client.query(
        `
          INSERT INTO audit.events (
            actor_user_id, authorization_decision_id,
            action, target_type, target_id, detail
          ) VALUES ($1, $2, 'catalog.proposal.submitted', 'catalog.proposal', $3, $4::jsonb)
        `,
        [
          envelope.submittedByUserId,
          authorizationDecisionId,
          created.id,
          JSON.stringify({ sourceSystem: envelope.sourceSystem }),
        ],
      );
      return { id: created.id, state: created.state, payloadSha256, created: true };
    }

    const existing = await client.query<{
      id: string;
      state: string;
      payload_sha256: string;
    }>(
      `
        SELECT id, state, payload_sha256
        FROM catalog.publication_proposals
        WHERE source_system = $1 AND idempotency_key = $2
        FOR UPDATE
      `,
      [envelope.sourceSystem, envelope.idempotencyKey],
    );
    const proposal = existing.rows[0];
    if (!proposal) {
      throw new Error("idempotency conflict was not readable");
    }
    if (proposal.payload_sha256 !== payloadSha256) {
      throw new ProposalConflictError("idempotency key was reused with a different payload");
    }

    return {
      id: proposal.id,
      state: proposal.state,
      payloadSha256,
      created: false,
    };
  }
}
