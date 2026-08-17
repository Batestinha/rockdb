import {
  RockdevCatalogProposalResponseSchema,
  RockdevPromotionReadinessResponseSchema,
  RockdevPromotionSiteStatusResponseSchema,
  RockdevPromotionSnapshotResponseSchema,
  type RockdevCatalogProposalRequest,
  type RockdevPromotionSnapshotRequest,
} from "@topomare/contracts";
import { apiRequest } from "@topomare/web-ui";

async function responseError(response: Response): Promise<Error> {
  let message = `request failed (${response.status})`;
  try {
    const body = (await response.json()) as { message?: unknown; error?: unknown };
    if (typeof body.message === "string" && body.message.trim() !== "") {
      message = body.message;
    } else if (typeof body.error === "string" && body.error.trim() !== "") {
      message = body.error;
    }
  } catch {
    // Preserve the status-derived message for non-JSON failures.
  }
  return new Error(message);
}

export async function loadPromotionReadiness(siteId: string, signal?: AbortSignal) {
  const response = await apiRequest(
    `/v1/rockdev/sites/${encodeURIComponent(siteId)}/promotion-readiness`,
    signal ? { signal } : {},
  );
  if (!response.ok) throw await responseError(response);
  return RockdevPromotionReadinessResponseSchema.parse(await response.json());
}

export async function loadPromotionStatus(siteId: string, signal?: AbortSignal) {
  const response = await apiRequest(
    `/v1/rockdev/sites/${encodeURIComponent(siteId)}/promotion-status`,
    signal ? { signal } : {},
  );
  if (!response.ok) throw await responseError(response);
  return RockdevPromotionSiteStatusResponseSchema.parse(await response.json());
}

export async function createPromotionSnapshot(
  siteId: string,
  request: RockdevPromotionSnapshotRequest,
) {
  const response = await apiRequest(
    `/v1/rockdev/sites/${encodeURIComponent(siteId)}/promotion-snapshots`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );
  if (!response.ok) throw await responseError(response);
  return RockdevPromotionSnapshotResponseSchema.parse(await response.json());
}

export async function submitPromotionSnapshot(
  snapshotId: string,
  request: RockdevCatalogProposalRequest,
) {
  const response = await apiRequest(
    `/v1/rockdev/promotion-snapshots/${encodeURIComponent(snapshotId)}/catalog-submission`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );
  if (!response.ok) throw await responseError(response);
  return RockdevCatalogProposalResponseSchema.parse(await response.json());
}
