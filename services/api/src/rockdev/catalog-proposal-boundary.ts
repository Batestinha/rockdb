import type { PoolClient } from "pg";
import type { StoredProposal } from "../catalog-proposal-service.js";

export interface RockdevCatalogProposalSubmitter {
  submitSealedSnapshot(
    client: PoolClient,
    snapshotId: string,
    expectedPayloadSha256: string,
  ): Promise<StoredProposal>;
}

export class RockdevCatalogProposalConflictError extends Error {}

interface SubmittedProposalRow {
  proposal_id: string;
  proposal_state: string;
  proposal_payload_sha256: string;
  created: boolean;
}

export class RockdevCatalogProposalBoundary implements RockdevCatalogProposalSubmitter {
  async submitSealedSnapshot(
    client: PoolClient,
    snapshotId: string,
    expectedPayloadSha256: string,
  ): Promise<StoredProposal> {
    try {
      const result = await client.query<SubmittedProposalRow>(
        `
          SELECT proposal_id, proposal_state, proposal_payload_sha256, created
          FROM catalog.submit_sealed_rockdev_proposal($1, $2)
        `,
        [snapshotId, expectedPayloadSha256],
      );
      const proposal = result.rows[0];
      if (!proposal || result.rows.length !== 1) {
        throw new Error("sealed Rockdev proposal boundary returned no result");
      }
      return {
        id: proposal.proposal_id,
        state: proposal.proposal_state,
        payloadSha256: proposal.proposal_payload_sha256,
        created: proposal.created,
      };
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "constraint" in error &&
        typeof error.constraint === "string" &&
        error.constraint.startsWith("rockdev_catalog_proposal_identity")
      ) {
        throw new RockdevCatalogProposalConflictError(
          "Rockdev proposal identity conflicts with an existing Catalog proposal",
        );
      }
      throw error;
    }
  }
}
