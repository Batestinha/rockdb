import type { DatabasePool } from "./database.js";
import type { CatalogActor } from "./platform-authorization-provider.js";

export async function recordActorSnapshot(
  pool: DatabasePool,
  actor: CatalogActor,
): Promise<void> {
  type SnapshotRow = {
    topomare_user_id: string;
    display_name: string;
    provider_decision_sha256: string;
  };
  const inserted = await pool.query<SnapshotRow>(
    `
      INSERT INTO catalog.actor_snapshots (
        topomare_user_id,
        display_name,
        provider_decision_id,
        provider_decision_sha256
      ) VALUES ($1, $2, $3, $4)
      ON CONFLICT (provider_decision_id) DO NOTHING
      RETURNING topomare_user_id, display_name, provider_decision_sha256
    `,
    [
      actor.topomareUserId,
      actor.displayName,
      actor.providerDecisionId,
      actor.providerDecisionSha256,
    ],
  );
  const retained = inserted.rows[0] ?? (
    await pool.query<SnapshotRow>(
      `
        SELECT topomare_user_id, display_name, provider_decision_sha256
        FROM catalog.actor_snapshots
        WHERE provider_decision_id = $1
      `,
      [actor.providerDecisionId],
    )
  ).rows[0];
  if (
    !retained ||
    retained.topomare_user_id !== actor.topomareUserId ||
    retained.display_name !== actor.displayName ||
    retained.provider_decision_sha256 !== actor.providerDecisionSha256
  ) {
    throw new Error("platform actor snapshot conflicts with retained decision evidence");
  }
}
