import { CATALOG_PROPOSAL_V2_CONTRACT, CatalogClimbingIngestIntakeV1Schema,
  CatalogPlaceChangeV2Schema, CatalogProblemChangeV2Schema,
  type CatalogProposalEnvelopeV1, type CatalogProposalEnvelopeV2 } from "@topomare/rockdb-contracts";
import type { PoolClient } from "pg";

/** Execution projection only: original V1 bytes remain the proposal and version-history input. */
export async function projectActiveV1ForPublication(client: PoolClient, input: CatalogProposalEnvelopeV1): Promise<CatalogProposalEnvelopeV2> {
  const envelope = CatalogClimbingIngestIntakeV1Schema.parse(input);
  const change = envelope.changes[0]!;
  if (change.entityKind !== "PLACE" && change.entityKind !== "PROBLEM") throw new Error("unsupported V1 change");
  const reference = change.entityKind === "PLACE" ? change.parent : change.boulder;
  let accepted;
  if (reference) {
    if (reference.kind !== "CATALOG") throw new Error("V1 source references are unavailable in one-subject intake");
    const row = (await client.query<{ current_version: number }>(
      "SELECT current_version FROM catalog.entities WHERE id=$1 AND state='PUBLISHED'", [reference.catalogEntityId])).rows[0];
    if (!row) throw new Error("selected V1 Catalog reference is missing or retired");
    accepted = { ...reference, catalogVersion: row.current_version };
  }
  const projected = change.entityKind === "PLACE"
    ? CatalogPlaceChangeV2Schema.parse({ ...change, ...(accepted ? { parent: accepted } : {}) })
    : CatalogProblemChangeV2Schema.parse({ ...change, boulder: accepted });
  return { ...envelope, schemaVersion: 2, contract: CATALOG_PROPOSAL_V2_CONTRACT, changes: [projected] };
}
