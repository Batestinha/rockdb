import {
  RockdevSiteListResponseSchema,
  RockdevSiteMutationResponseSchema,
  type RockdevSiteCreateRequest,
  type RockdevSiteListResponse,
  type RockdevSiteState,
  type RockdevSiteTransitionRequest,
} from "@topomare/contracts";
import { apiRequest } from "@topomare/web-ui";

export interface SiteListFilters {
  query: string;
  state?: RockdevSiteState;
  limit: number;
  offset: number;
}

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
    // A non-JSON error still retains its exact HTTP status above.
  }
  return new Error(message);
}

export async function loadSites(
  filters: SiteListFilters,
  signal?: AbortSignal,
): Promise<RockdevSiteListResponse> {
  const query = new URLSearchParams({
    q: filters.query,
    limit: String(filters.limit),
    offset: String(filters.offset),
  });
  if (filters.state) query.set("state", filters.state);
  const response = await apiRequest(`/v1/rockdev/sites?${query.toString()}`, {
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevSiteListResponseSchema.parse(await response.json());
}

export async function createSite(request: RockdevSiteCreateRequest) {
  const response = await apiRequest("/v1/rockdev/sites", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevSiteMutationResponseSchema.parse(await response.json());
}

export async function transitionSite(
  siteId: string,
  request: RockdevSiteTransitionRequest,
) {
  const response = await apiRequest(`/v1/rockdev/sites/${encodeURIComponent(siteId)}/transitions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevSiteMutationResponseSchema.parse(await response.json());
}
