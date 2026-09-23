import {
  CatalogProposalDispositionResponseSchema,
  CatalogProposalReviewDetailSchema,
  CatalogProposalReviewPageSchema,
  CatalogRockdevMediaImportResultV1Schema,
  CatalogPublicationResponseSchema,
  CatalogSearchPageSchema,
  CatalogSourcePresentationPageV2Schema,
  type CatalogProposalDispositionRequest,
  type CatalogProposalReviewSort,
  type CatalogProposalSource,
  type CatalogProposalState,
  type CatalogPublicationBody,
  type CatalogRockdevMediaImportRequestV1,
  type CatalogSortDirection,
  type CatalogReadEntityKind,
} from "@topomare/rockdb-contracts";
import { catalogRequest } from "./catalog-request.js";

function boundProposal<T extends { proposalId: string }>(result: T, proposalId: string): T {
  if (result.proposalId !== proposalId) throw new Error("Catalog returned a different proposal");
  return result;
}

export async function loadProposalReviewPage(input: {
  query: string;
  sourceSystem?: CatalogProposalSource;
  state?: CatalogProposalState;
  entityKind?: CatalogReadEntityKind;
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
  const body = await catalogRequest(
    `/v2/catalog/review/proposals?${params.toString()}`,
    input.signal ? { signal: input.signal } : {},
  );
  const page = CatalogProposalReviewPageSchema.parse(body);
  if (page.limit !== input.limit || page.offset !== input.offset) throw new Error("Catalog returned a different review page");
  return page;
}

export async function loadProposalReviewDetail(proposalId: string, signal?: AbortSignal) {
  const body = await catalogRequest(
    `/v2/catalog/review/proposals/${encodeURIComponent(proposalId)}`,
    signal ? { signal } : {},
  );
  const detail = CatalogProposalReviewDetailSchema.parse(body);
  if (detail.proposal.id !== proposalId) throw new Error("Catalog returned a different proposal");
  return detail;
}

export async function decideProposal(
  proposalId: string,
  request: CatalogProposalDispositionRequest,
) {
  const body = await catalogRequest(
    `/v2/catalog/review/proposals/${encodeURIComponent(proposalId)}/decision`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );
  return boundProposal(CatalogProposalDispositionResponseSchema.parse(body), proposalId);
}

export async function publishProposal(proposalId: string, request: CatalogPublicationBody) {
  const body = await catalogRequest(
    `/v2/catalog/proposals/${encodeURIComponent(proposalId)}/publish`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );
  return boundProposal(CatalogPublicationResponseSchema.parse(body), proposalId);
}

export async function importRockdevProposalMedia(
  proposalId: string,
  request: CatalogRockdevMediaImportRequestV1,
) {
  const body = await catalogRequest(
    `/v2/catalog/review/proposals/${encodeURIComponent(proposalId)}/media-import`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );
  return boundProposal(CatalogRockdevMediaImportResultV1Schema.parse(body), proposalId);
}

export async function searchCatalogMergeTargets(input: {
  query: string;
  entityKind: CatalogReadEntityKind;
  signal?: AbortSignal;
}) {
  if (["TOPO", "ACCESS_FEATURE", "ACCESS_MAP", "PLACE_CONTEXT"].includes(input.entityKind)) {
    const params = new URLSearchParams({ q: input.query, entityKind: input.entityKind, limit: "25", offset: "0" });
    const page = CatalogSourcePresentationPageV2Schema.parse(await catalogRequest(`/v2/catalog/source-evidence?${params}`, input.signal ? { signal: input.signal } : {}));
    if (page.items.some(item => item.change.entityKind !== input.entityKind)) throw new Error("Catalog returned a different source target family");
    return { results: page.items.map(item => ({ id: item.id, name: item.change.name, entityKind: item.change.entityKind,
      version: item.version, ancestors: [], placeKind: undefined })) };
  }
  const params = new URLSearchParams({
    q: input.query,
    entityKind: input.entityKind,
    sort: input.query.trim() === "" ? "UPDATED" : "RELEVANCE",
    direction: "DESC",
    limit: "25",
    offset: "0",
  });
  const body = await catalogRequest(
    `/v3/catalog/search?${params.toString()}`,
    input.signal ? { signal: input.signal } : {},
  );
  const page = CatalogSearchPageSchema.parse(body);
  if (page.limit !== 25 || page.offset !== 0 || page.results.some(item => item.entityKind !== input.entityKind)) {
    throw new Error("Catalog returned a different target search");
  }
  return page;
}
