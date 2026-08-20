import {
  CatalogProposalDispositionResponseSchema,
  CatalogProposalReviewDetailSchema,
  CatalogProposalReviewPageSchema,
  CatalogRockdevMediaImportResultV1Schema,
  CatalogPublicationResponseSchema,
  CatalogSearchPageSchema,
  type CatalogProposalDispositionRequest,
  type CatalogProposalReviewSort,
  type CatalogProposalSource,
  type CatalogProposalState,
  type CatalogPublicationBody,
  type CatalogRockdevMediaImportRequestV1,
  type CatalogSortDirection,
} from "@topomare/rockdb-contracts";
import { apiRequest } from "@topomare/rockdb-web-ui";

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
    // Preserve the status-derived message for non-JSON responses.
  }
  return new Error(message);
}

export async function loadProposalReviewPage(input: {
  query: string;
  sourceSystem?: CatalogProposalSource;
  state?: CatalogProposalState;
  entityKind?: "PLACE" | "PROBLEM" | "TOPO";
  sort: CatalogProposalReviewSort;
  direction: CatalogSortDirection;
  limit: number;
  offset: number;
  signal?: AbortSignal;
}) {
  const params = new URLSearchParams({
    q: input.query,
    sort: input.sort,
    direction: input.direction,
    limit: String(input.limit),
    offset: String(input.offset),
  });
  if (input.sourceSystem) params.set("sourceSystem", input.sourceSystem);
  if (input.state) params.set("state", input.state);
  if (input.entityKind) params.set("entityKind", input.entityKind);
  const response = await apiRequest(
    `/v1/catalog/review/proposals?${params.toString()}`,
    input.signal ? { signal: input.signal } : {},
  );
  if (!response.ok) throw await responseError(response);
  return CatalogProposalReviewPageSchema.parse(await response.json());
}

export async function loadProposalReviewDetail(proposalId: string, signal?: AbortSignal) {
  const response = await apiRequest(
    `/v1/catalog/review/proposals/${encodeURIComponent(proposalId)}`,
    signal ? { signal } : {},
  );
  if (!response.ok) throw await responseError(response);
  return CatalogProposalReviewDetailSchema.parse(await response.json());
}

export async function decideProposal(
  proposalId: string,
  request: CatalogProposalDispositionRequest,
) {
  const response = await apiRequest(
    `/v1/catalog/review/proposals/${encodeURIComponent(proposalId)}/decision`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );
  if (!response.ok) throw await responseError(response);
  return CatalogProposalDispositionResponseSchema.parse(await response.json());
}

export async function publishProposal(proposalId: string, request: CatalogPublicationBody) {
  const response = await apiRequest(
    `/v1/catalog/proposals/${encodeURIComponent(proposalId)}/publish`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );
  if (!response.ok) throw await responseError(response);
  return CatalogPublicationResponseSchema.parse(await response.json());
}

export async function importRockdevProposalMedia(
  proposalId: string,
  request: CatalogRockdevMediaImportRequestV1,
) {
  const response = await apiRequest(
    `/v1/catalog/review/proposals/${encodeURIComponent(proposalId)}/media-import`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );
  if (!response.ok) throw await responseError(response);
  return CatalogRockdevMediaImportResultV1Schema.parse(await response.json());
}

export async function searchCatalogMergeTargets(input: {
  query: string;
  entityKind: "PLACE" | "PROBLEM";
  signal?: AbortSignal;
}) {
  const params = new URLSearchParams({
    q: input.query,
    entityKind: input.entityKind,
    sort: input.query.trim() === "" ? "UPDATED" : "RELEVANCE",
    direction: "DESC",
    limit: "25",
    offset: "0",
  });
  const response = await apiRequest(
    `/v1/catalog/search?${params.toString()}`,
    input.signal ? { signal: input.signal } : {},
  );
  if (!response.ok) throw await responseError(response);
  return CatalogSearchPageSchema.parse(await response.json());
}
