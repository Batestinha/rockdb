import type {
  CatalogStoredProposalEnvelope,
  CatalogProposalReferencedEntity,
  CatalogReadEntityKind,
  CatalogProposalReviewDetail,
  CatalogProposalReviewSort,
  CatalogProposalSource,
  CatalogProposalState,
  CatalogPublicationBody,
  CatalogRockdevMediaImportRequestV1,
  CatalogSearchResult,
  CatalogSortDirection,
  CatalogSourcePresentationChangeV2,
} from "@topomare/rockdb-contracts";
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Empty,
  Input,
  List,
  Pagination,
  Popconfirm,
  Radio,
  Segmented,
  Select,
  Skeleton,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import type { TableColumnsType } from "antd";
import {
  ArrowLeft,
  CheckCircle2,
  CircleDot,
  FileCheck2,
  FileText,
  Image,
  Import,
  MapPin,
  MessageSquareWarning,
  Search,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  decideProposal,
  importRockdevProposalMedia,
  loadProposalReviewDetail,
  loadProposalReviewPage,
  publishProposal,
  searchCatalogMergeTargets,
} from "./proposal-review-api.js";
import {ApprovedSources} from './ApprovedSources.js';
import { problemSafetyItems } from "./ProblemSafety.js";
import {CharacteristicTags} from "./Characteristics.js";
import { catalogRequest } from "./catalog-request.js";
import { SourceChangePresentation } from "./SourceEvidence.js";

type ProposalChange = CatalogStoredProposalEnvelope["changes"][number];
type ReviewOutcome = "ACCEPT" | "REQUEST_CHANGES" | "REJECT";
type DraftDecision =
  | { action: "CREATE" }
  | { action: "UPDATE"; targetEntityId: string; expectedVersion: number }
  | { action: "MERGE"; targetEntityId?: string; expectedVersion?: number };

const sourceLabels: Record<CatalogProposalSource, string> = {
  CLIMBING_INGEST: "Climbing ingest",
  ROCKDEV: "Rockdev",
};

const stateLabels: Record<CatalogProposalState, string> = {
  SUBMITTED: "Submitted",
  IN_REVIEW: "In review",
  CHANGES_REQUESTED: "Changes requested",
  ACCEPTED: "Published",
  REJECTED: "Rejected",
  WITHDRAWN: "Withdrawn",
};

const stateColors: Record<CatalogProposalState, string> = {
  SUBMITTED: "blue",
  IN_REVIEW: "gold",
  CHANGES_REQUESTED: "orange",
  ACCEPTED: "green",
  REJECTED: "red",
  WITHDRAWN: "default",
};

function readableDate(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function shortDigest(value: string): string {
  return `${value.slice(0, 12)}…${value.slice(-8)}`;
}

function sourceReference(reference: { kind: "SOURCE"; localRef: string } | {
  kind: "CATALOG";
  catalogEntityId: string;
  catalogVersion?: number;
}): string {
  return reference.kind === "SOURCE"
    ? `Proposal item ${reference.localRef}`
    : `Catalog entity ${reference.catalogEntityId}${reference.catalogVersion ? ` · expected version ${reference.catalogVersion}` : ""}`;
}

function changeTitle(change: ProposalChange): string {
  if (change.entityKind === "TOPO") return "name" in change ? change.name : `Topo ${change.localRef}`;
  if (change.entityKind === "PROBLEM" && "stableCode" in change) return change.name ?? change.stableCode;
  return change.entityKind === "PITCH" ? change.name ?? `Pitch ${change.pitchNumber}` : change.name!;
}

function changeIcon(change: ProposalChange): ReactNode {
  if (change.entityKind === "PLACE") return <MapPin size={18} />;
  if (["PROBLEM", "ROUTE", "PITCH"].includes(change.entityKind)) return <CircleDot size={18} />;
  return <Image size={18} />;
}

function referencedEntityLabel(entity: CatalogProposalReferencedEntity | undefined): string {
  if (!entity) return "Referenced entity is not currently available";
  return `${entity.name ?? entity.entityKind} · version ${entity.currentVersion}`;
}

function ChangeMetadata({
  change,
  referencedEntities,
}: {
  change: ProposalChange;
  referencedEntities: Map<string, CatalogProposalReferencedEntity>;
}) {
  const target = change.targetCatalogEntityId
    ? referencedEntities.get(change.targetCatalogEntityId)
    : undefined;
  if ("review" in change) return <Descriptions size="small" column={1}>
    <Descriptions.Item label="Publication">Members · {change.review.sourceDocumentIds.length} source documents · {change.review.citationIds.length} citations</Descriptions.Item>
    <Descriptions.Item label="Final Stamp">{change.review.finalStampId} · revision {change.review.subjectRevision}</Descriptions.Item>
    <Descriptions.Item label="Reviewer">{change.review.reviewerId}</Descriptions.Item>
    <Descriptions.Item label="Place">{sourceReference(change.place)}</Descriptions.Item>
    {"raster" in change ? <Descriptions.Item label="Source image">{change.raster.width} × {change.raster.height} · {shortDigest(change.raster.sha256)}</Descriptions.Item> : null}
  </Descriptions>;
  if (change.entityKind === "PLACE") {
    return (
      <Descriptions size="small" column={{ xs: 1, md: 2 }}>
        <Descriptions.Item label="Type">{change.placeKind}</Descriptions.Item>
        <Descriptions.Item label="Visibility">{change.visibility}</Descriptions.Item>
        <Descriptions.Item label="Local reference">
          <Typography.Text code copyable>{change.localRef}</Typography.Text>
        </Descriptions.Item>
        <Descriptions.Item label="Aliases">
          {change.aliases.length > 0 ? change.aliases.join(", ") : "None"}
        </Descriptions.Item>
        <Descriptions.Item label="Parent">
          {change.parent ? sourceReference(change.parent) : "Top level"}
        </Descriptions.Item>
        <Descriptions.Item label="Coordinates">
          {change.location
            ? `${change.location.coordinates[1].toFixed(6)}, ${change.location.coordinates[0].toFixed(6)}`
            : "Not supplied"}
        </Descriptions.Item>
        {change.targetCatalogEntityId ? (
          <Descriptions.Item label="Observed Catalog target" span={2}>
            {referencedEntityLabel(target)} · expected version {change.baseCatalogVersion}
          </Descriptions.Item>
        ) : null}
      </Descriptions>
    );
  }
  if (change.entityKind === "PROBLEM") {
    return (
      <Descriptions size="small" column={{ xs: 1, md: 2 }}>
        <Descriptions.Item label="Boulder">{sourceReference(change.boulder)}</Descriptions.Item>
        {"stableCode" in change ? <Descriptions.Item label="Problem code">{change.stableCode}</Descriptions.Item> : null}
        <Descriptions.Item label="Visibility">{change.visibility}</Descriptions.Item>
        <Descriptions.Item label="Grade">
          {[change.gradeSystem, change.gradeValue].filter(Boolean).join(" ") || "Not supplied"}
        </Descriptions.Item>
        <Descriptions.Item label="Local reference">
          <Typography.Text code copyable>{change.localRef}</Typography.Text>
        </Descriptions.Item>
        <Descriptions.Item label="Description" span={2}>
          {change.description || "Not supplied"}
        </Descriptions.Item>
        {"characteristics" in change?<Descriptions.Item label="Characteristics" span={2}>
          <CharacteristicTags values={change.characteristics}/>
        </Descriptions.Item>:problemSafetyItems("safety" in change?change.safety:undefined,Boolean(change.targetCatalogEntityId))}
        {change.targetCatalogEntityId ? (
          <Descriptions.Item label="Observed Catalog target" span={2}>
            {referencedEntityLabel(target)} · expected version {change.baseCatalogVersion}
          </Descriptions.Item>
        ) : null}
      </Descriptions>
    );
  }
  if (change.entityKind === "ROUTE" || change.entityKind === "PITCH") {
    return (
      <Descriptions size="small" column={{ xs: 1, md: 2 }}>
        <Descriptions.Item label={change.entityKind === "ROUTE" ? "Place" : "Route"}>
          {sourceReference(change.entityKind === "ROUTE" ? change.place : change.route)}
        </Descriptions.Item>
        <Descriptions.Item label={change.entityKind === "ROUTE" ? "Route type" : "Pitch number"}>
          {change.entityKind === "ROUTE" ? change.routeType : change.pitchNumber}
        </Descriptions.Item>
        <Descriptions.Item label="Visibility">{change.visibility}</Descriptions.Item>
        <Descriptions.Item label="Grade">
          {[change.gradeSystem, change.gradeValue].filter(Boolean).join(" ") || "Not supplied"}
        </Descriptions.Item>
        <Descriptions.Item label="Length">{change.lengthMetres ? `${change.lengthMetres} m` : "Not supplied"}</Descriptions.Item>
        <Descriptions.Item label="Local reference"><Typography.Text code copyable>{change.localRef}</Typography.Text></Descriptions.Item>
        <Descriptions.Item label="Description" span={2}>{change.description || "Not supplied"}</Descriptions.Item>
        {change.targetCatalogEntityId ? (
          <Descriptions.Item label="Observed Catalog target" span={2}>
            {referencedEntityLabel(target)} · expected version {change.baseCatalogVersion}
          </Descriptions.Item>
        ) : null}
      </Descriptions>
    );
  }
  if(change.entityKind==='ACCESS_FEATURE'&&'paths' in change){
    return <Space direction="vertical" style={{width:'100%'}}>
      {change.retirement?<Alert type="warning" showIcon message="Retire this approach for every owning Sector"
        description={change.retirement.reason}/>:null}
      <Descriptions size="small" column={{xs:1,md:2}}>
        <Descriptions.Item label="Feature">Shared Sector approach</Descriptions.Item>
        <Descriptions.Item label="Parking">{sourceReference(change.parking)}</Descriptions.Item>
        <Descriptions.Item label="Owning Sectors">{change.owners.length}</Descriptions.Item>
        <Descriptions.Item label="Reusable segments">{change.segments.length}</Descriptions.Item>
      </Descriptions>
      {change.owners.map(owner=>{const path=change.paths.find(p=>p.pathId===owner.pathId)!;
        return <Card size="small" key={owner.pathId} title={sourceReference(owner.sector)}>
          <Space wrap><Tag>{owner.preferenceTier===null?'Unranked':`Preference tier ${owner.preferenceTier}`}</Tag>
            <Tag>{Math.round(path.distanceMetres)} m</Tag><Typography.Text>Arrival: {sourceReference(path.entryPoint)}</Typography.Text></Space>
          <Typography.Paragraph style={{whiteSpace:'pre-wrap'}}>{path.notes}</Typography.Paragraph>
          <Space wrap>{path.characteristics.map(c=><Tag key={c.key} {...(c.status==='NEEDS_REVIEW'?{color:'orange'}:{})}>
            {c.key==='APPROACH_STEEPNESS'?'Steepness':'Safety'}: {c.value.stars}{c.status==='NEEDS_REVIEW'?' · Geometry needs review':''}</Tag>)}</Space>
        </Card>;})}
    </Space>;
  }
  if(change.entityKind==="ACCESS_FEATURE"){
    return <Descriptions size="small" column={{xs:1,md:2}}>
      <Descriptions.Item label="Feature">{change.featureKind}</Descriptions.Item>
      <Descriptions.Item label="Visibility">{change.visibility}</Descriptions.Item>
      {change.featureKind==="PARKING"?<>
        <Descriptions.Item label="Served places" span={2}>{change.servedPlaces.map(sourceReference).join("; ")}</Descriptions.Item>
        <Descriptions.Item label="Capacity">{change.capacity??"Not recorded"}</Descriptions.Item>
      </>:change.featureKind==="SECTOR_MARKER"?
        <Descriptions.Item label="Sector">{sourceReference(change.place)}</Descriptions.Item>:<>
          <Descriptions.Item label="Parking">{sourceReference(change.parking)}</Descriptions.Item>
          <Descriptions.Item label="Destination">{sourceReference(change.destination.kind==="BOULDER"
            ?change.destination.boulder:change.destination.accessPoint)}</Descriptions.Item>
          <Descriptions.Item label="Direction">{change.direction}</Descriptions.Item>
          <Descriptions.Item label="Distance">{Math.round(change.distanceMetres)} m</Descriptions.Item>
        </>}
      <Descriptions.Item label="Characteristics" span={2}><CharacteristicTags values={change.characteristics}/></Descriptions.Item>
      <Descriptions.Item label="Notes" span={2}>{change.notes||"Not supplied"}</Descriptions.Item>
    </Descriptions>;
  }
  return (
    <Descriptions size="small" column={{ xs: 1, md: 2 }}>
      <Descriptions.Item label="Photo blob">
        <Typography.Text code copyable={{ text: change.photoBlobSha256 }}>
          {shortDigest(change.photoBlobSha256)}
        </Typography.Text>
      </Descriptions.Item>
      <Descriptions.Item label="Background pixels">
        <Typography.Text code copyable={{ text: change.backgroundPixelSha256 }}>
          {shortDigest(change.backgroundPixelSha256)}
        </Typography.Text>
      </Descriptions.Item>
      <Descriptions.Item label="Export bundle">
        <Typography.Text code copyable={{ text: change.exportBundleSha256 }}>
          {shortDigest(change.exportBundleSha256)}
        </Typography.Text>
      </Descriptions.Item>
      <Descriptions.Item label="Drawing document">
        <Typography.Text code copyable>{change.drawingDocumentId}</Typography.Text>
      </Descriptions.Item>
      <Descriptions.Item label="Visibility">{change.visibility}</Descriptions.Item>
      <Descriptions.Item label="Lines" span={2}>
        {change.lines.map((line) => `${line.label} (${sourceReference(line.problem)})`).join("; ")}
      </Descriptions.Item>
      {change.targetCatalogEntityId ? (
        <Descriptions.Item label="Observed Catalog target" span={2}>
          {referencedEntityLabel(target)} · expected version {change.baseCatalogVersion}
        </Descriptions.Item>
      ) : null}
    </Descriptions>
  );
}

function ReviewQueue({ onSelect }: { onSelect: (proposalId: string) => void }) {
  const [query, setQuery] = useState("");
  const [sourceSystem, setSourceSystem] = useState<CatalogProposalSource>();
  const [state, setState] = useState<CatalogProposalState>();
  const [entityKind, setEntityKind] = useState<CatalogReadEntityKind>();
  const [sort, setSort] = useState<CatalogProposalReviewSort>("SUBMITTED");
  const [direction, setDirection] = useState<CatalogSortDirection>("DESC");
  const [limit, setLimit] = useState(25);
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<Awaited<ReturnType<typeof loadProposalReviewPage>>>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(undefined);
      void loadProposalReviewPage({
        query,
        ...(sourceSystem ? { sourceSystem } : {}),
        ...(state ? { state } : {}),
        ...(entityKind ? { entityKind } : {}),
        sort,
        direction,
        limit,
        offset,
        signal: controller.signal,
      })
        .then((next) => { if (!controller.signal.aborted) setPage(next); })
        .catch((caught) => {
          if (!controller.signal.aborted) {
            setError(caught instanceof Error ? caught.message : "Review queue failed");
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [direction, entityKind, limit, offset, query, sort, sourceSystem, state]);

  return (
    <>
      <div className="catalog-review-intro">
        <div>
          <Typography.Title level={3}>Publication proposals</Typography.Title>
          <Typography.Paragraph type="secondary">
            Review immutable evidence from climbing ingest and Rockdev. Nothing is published until
            a Catalog curator makes an explicit decision.
          </Typography.Paragraph>
        </div>
        <Tag color="purple" icon={<FileCheck2 size={14} />}>Catalog-owned publication</Tag>
      </div>
      <Input
        size="large"
        allowClear
        prefix={<Search size={18} />}
        value={query}
        placeholder="Search names, source records, local references, or evidence"
        onChange={(event) => {
          setQuery(event.target.value);
          setOffset(0);
        }}
      />
      <div className="catalog-review-filters">
        <Select<CatalogProposalSource>
          allowClear
          aria-label="Proposal source"
          placeholder="All sources"
          value={sourceSystem ?? null}
          onChange={(value) => { setSourceSystem(value); setOffset(0); }}
          options={Object.entries(sourceLabels).map(([value, label]) => ({ value, label }))}
        />
        <Select<CatalogProposalState>
          allowClear
          aria-label="Proposal state"
          placeholder="All states"
          value={state ?? null}
          onChange={(value) => { setState(value); setOffset(0); }}
          options={Object.entries(stateLabels).map(([value, label]) => ({ value, label }))}
        />
        <Select
          allowClear
          aria-label="Proposed content type"
          placeholder="All content types"
          value={entityKind}
          onChange={(value) => { setEntityKind(value); setOffset(0); }}
          options={[
            { value: "PLACE", label: "Places" },
            { value: "PROBLEM", label: "Problems" },
            { value: "ROUTE", label: "Routes" },
            { value: "PITCH", label: "Pitches" },
            { value: "TOPO", label: "Topos" },
            { value: "ACCESS_FEATURE", label: "Geographic features" },
            { value: "ACCESS_MAP", label: "Source maps" },
            { value: "PLACE_CONTEXT", label: "Place observations" },
          ]}
        />
        <Select<CatalogProposalReviewSort>
          aria-label="Sort proposals"
          value={sort}
          onChange={(value) => { setSort(value); setOffset(0); }}
          options={[
            { value: "SUBMITTED", label: "Submitted" },
            { value: "UPDATED", label: "Last decision" },
            { value: "SOURCE", label: "Source" },
            { value: "STATE", label: "State" },
          ]}
        />
        <Select<CatalogSortDirection>
          aria-label="Proposal sort direction"
          value={direction}
          onChange={(value) => { setDirection(value); setOffset(0); }}
          options={[
            { value: "DESC", label: "Descending" },
            { value: "ASC", label: "Ascending" },
          ]}
        />
      </div>
      <div className="catalog-result-summary">
        <Typography.Text type="secondary">
          {page ? `${page.total.toLocaleString()} proposals you may review` : "Loading queue…"}
        </Typography.Text>
      </div>
      {error ? <Alert showIcon type="error" message="Could not load proposals" description={error} /> : null}
      <List
        loading={loading}
        dataSource={page?.proposals ?? []}
        locale={{
          emptyText: loading
            ? "Loading proposals…"
            : <Empty description="No proposals match your access and filters." />,
        }}
        renderItem={(proposal) => (
          <List.Item
            className="catalog-review-row"
            actions={[
              <Button key="review" type="primary" ghost onClick={() => onSelect(proposal.id)}>
                Review
              </Button>,
            ]}
          >
            <List.Item.Meta
              avatar={proposal.changes.topos > 0 ? <Image size={22} /> : <FileText size={22} />}
              title={(
                <Space wrap>
                  <Typography.Text strong>{proposal.title}</Typography.Text>
                  <Tag color={stateColors[proposal.state]}>{stateLabels[proposal.state]}</Tag>
                  <Tag>{sourceLabels[proposal.sourceSystem]}</Tag>
                </Space>
              )}
              description={(
                <Space direction="vertical" size={3}>
                  <Typography.Text type="secondary">
                    {proposal.sourceRecordId} · {proposal.sourceVersion}
                  </Typography.Text>
                  <Typography.Text type="secondary">
                    {proposal.changes.total} changes ({[
                      [proposal.changes.places, "places"], [proposal.changes.problems, "problems"],
                      [proposal.changes.routes, "routes"], [proposal.changes.pitches, "pitches"],
                      [proposal.changes.topos, "topos"], [proposal.changes.accessFeatures, "geographic features"],
                      [proposal.changes.accessMaps, "source maps"], [proposal.changes.placeContexts, "place observations"],
                    ].filter(([count]) => typeof count === "number" && count > 0).map(([count, label]) => `${count} ${label}`).join(", ")}) · {proposal.evidenceCount} evidence records
                  </Typography.Text>
                  <Typography.Text type="secondary">
                    Submitted {readableDate(proposal.submittedAt)} by {proposal.submittedBy.displayName}
                  </Typography.Text>
                </Space>
              )}
            />
          </List.Item>
        )}
      />
      {page && page.total > 0 ? (
        <Pagination
          className="catalog-pagination"
          current={Math.floor(offset / limit) + 1}
          pageSize={limit}
          total={page.total}
          showSizeChanger
          pageSizeOptions={[10, 25, 50, 100]}
          showTotal={(total, range) => `${range[0]}–${range[1]} of ${total}`}
          onChange={(nextPage, nextLimit) => {
            setLimit(nextLimit);
            setOffset((nextPage - 1) * nextLimit);
          }}
        />
      ) : null}
    </>
  );
}

function ProposalDetail({ proposalId, onBack }: { proposalId: string; onBack: () => void }) {
  const [detail, setDetail] = useState<CatalogProposalReviewDetail>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [outcome, setOutcome] = useState<ReviewOutcome>("ACCEPT");
  const [reason, setReason] = useState("");
  const [drafts, setDrafts] = useState<Record<string, DraftDecision>>({});
  const [mergeTargets, setMergeTargets] = useState<Record<string, Pick<CatalogSearchResult, "id" | "name" | "entityKind" | "version" | "placeKind" | "ancestors">[]>>({});
  const [mergeLoading, setMergeLoading] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [importingMedia, setImportingMedia] = useState(false);
  const [mutationId, setMutationId] = useState(() => crypto.randomUUID());
  const [mediaImportId, setMediaImportId] = useState(() => crypto.randomUUID());
  const [mediaRights, setMediaRights] = useState<
    Record<string, { photo: string; export: string }>
  >({});

  const load = () => {
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    void loadProposalReviewDetail(proposalId, controller.signal)
      .then((nextDetail) => {
        if (controller.signal.aborted) return;
        setDetail(nextDetail);
        setDrafts(Object.fromEntries(nextDetail.envelope.changes.map((change) => [
          change.localRef,
          change.targetCatalogEntityId && change.baseCatalogVersion
            ? {
                action: "UPDATE" as const,
                targetEntityId: change.targetCatalogEntityId,
                expectedVersion: change.baseCatalogVersion,
              }
            : { action: "CREATE" as const },
        ])));
        setMediaRights(Object.fromEntries(nextDetail.envelope.changes.flatMap((change) =>
          change.entityKind === "TOPO" && "photoBlobSha256" in change
            ? [[change.localRef, { photo: "", export: "" }] as const]
            : [],
        )));
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setError(caught instanceof Error ? caught.message : "Proposal failed");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return controller;
  };

  useEffect(() => {
    const controller = load();
    return () => controller.abort();
  }, [proposalId]);

  const referencedEntities = useMemo(
    () => new Map(detail?.referencedCatalogEntities.map((entity) => [entity.id, entity]) ?? []),
    [detail],
  );
  const containsTopo = detail?.envelope.changes.some((change) => change.entityKind === "TOPO" && "photoBlobSha256" in change) ?? false;
  const topoChanges = detail?.envelope.changes.filter(
    (change): change is Extract<ProposalChange, { entityKind: "TOPO"; photoBlobSha256: string }> =>
      change.entityKind === "TOPO" && "photoBlobSha256" in change,
  ) ?? [];
  const sourceChanges = detail?.envelope.changes.filter((change): change is CatalogSourcePresentationChangeV2 => "review" in change) ?? [];
  const importedTopoRefs = new Set(
    detail?.mediaImport?.checkpoints.map((checkpoint) => checkpoint.localRef) ?? [],
  );
  const topoMediaReady = (!sourceChanges.some(change => "raster" in change) || !!detail?.sourceMedia) && (!containsTopo || (
    importedTopoRefs.size === topoChanges.length &&
    topoChanges.every((change) => importedTopoRefs.has(change.localRef))
  ));
  const actionable = detail && !detail.archivedContract && ["SUBMITTED", "IN_REVIEW"].includes(detail.proposal.state);

  const searchTargets = async (change: ProposalChange, query: string) => {
    if ((change.entityKind === "TOPO" && "photoBlobSha256" in change) || query.trim().length < 2) return;
    setMergeLoading(change.localRef);
    try {
      const page = await searchCatalogMergeTargets({ query, entityKind: change.entityKind });
      setMergeTargets((current) => ({ ...current, [change.localRef]: page.results }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Catalog target search failed");
    } finally {
      setMergeLoading(undefined);
    }
  };

  const submit = async () => {
    if (!detail || !actionable || reason.trim() === "") return;
    setSubmitting(true);
    setError(undefined);
    try {
      if (outcome === "ACCEPT") {
        if (!topoMediaReady) throw new Error("Topo media must pass the Catalog media-import checkpoint first.");
        const decisions: CatalogPublicationBody["decisions"] = detail.envelope.changes.map((change) => {
          const draft = drafts[change.localRef];
          if (!draft) throw new Error(`Missing decision for ${change.localRef}`);
          if (draft.action === "CREATE") return { localRef: change.localRef, action: "CREATE" };
          if (!draft.targetEntityId || !draft.expectedVersion) {
            throw new Error(`Choose an existing Catalog target for ${change.localRef}`);
          }
          return {
            localRef: change.localRef,
            action: draft.action,
            targetEntityId: draft.targetEntityId,
            expectedVersion: draft.expectedVersion,
          };
        });
        await publishProposal(proposalId, { reason: reason.trim(), decisions });
      } else {
        await decideProposal(proposalId, {
          decision: outcome,
          reason: reason.trim(),
          idempotencyKey: mutationId,
        });
      }
      setReason("");
      setMutationId(crypto.randomUUID());
      const controller = load();
      window.setTimeout(() => controller.abort(), 30_000);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Catalog decision failed");
    } finally {
      setSubmitting(false);
    }
  };

  const importMedia = async () => {
    if (!detail || !actionable || topoChanges.length === 0 || detail.mediaImport) return;
    setImportingMedia(true);
    setError(undefined);
    try {
      const topos: CatalogRockdevMediaImportRequestV1["topos"] = topoChanges.map((change) => {
        const rights = mediaRights[change.localRef];
        if (!rights || rights.photo.trim() === "" || rights.export.trim() === "") {
          throw new Error(`Record photo and export rights for ${change.localRef}`);
        }
        return {
          localRef: change.localRef,
          photoRightsStatement: rights.photo.trim(),
          exportRightsStatement: rights.export.trim(),
        };
      });
      await importRockdevProposalMedia(proposalId, {
        schemaVersion: 1,
        idempotencyKey: mediaImportId,
        topos,
      });
      setMediaImportId(crypto.randomUUID());
      const controller = load();
      window.setTimeout(() => controller.abort(), 30_000);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Catalog media import failed");
    } finally {
      setImportingMedia(false);
    }
  };

  if (loading && !detail) return <Skeleton active paragraph={{ rows: 12 }} />;
  if (!detail) {
    return (
      <>
        <Button icon={<ArrowLeft size={16} />} onClick={onBack}>Back to proposals</Button>
        <Alert
          className="catalog-review-alert"
          type="error"
          showIcon
          message="Could not load this proposal"
          description={error}
        />
      </>
    );
  }

  const changeColumns: TableColumnsType<ProposalChange> = [
    {
      title: "Proposed change",
      key: "change",
      render: (_, change) => (
        <Space direction="vertical" size={8} className="catalog-review-change">
          <Space>{changeIcon(change)}<Typography.Text strong>{changeTitle(change)}</Typography.Text><Tag>{change.entityKind}</Tag></Space>
          <ChangeMetadata change={change} referencedEntities={referencedEntities} />
        </Space>
      ),
    },
    {
      title: "Publication action",
      key: "decision",
      width: 310,
      render: (_, change) => {
        if (!actionable) return <Typography.Text type="secondary">Read-only</Typography.Text>;
        if (change.entityKind === "TOPO" && "photoBlobSha256" in change) {
          return (
            <Space direction="vertical" size={4}>
              <Tag color={importedTopoRefs.has(change.localRef) ? "green" : "orange"}>
                {importedTopoRefs.has(change.localRef)
                  ? "Catalog media verified"
                  : "Media import checkpoint required"}
              </Tag>
              {change.targetCatalogEntityId && change.baseCatalogVersion ? (
                <Typography.Text>Update Catalog topo v{change.baseCatalogVersion}</Typography.Text>
              ) : (
                <Typography.Text>Create a canonical Catalog topo</Typography.Text>
              )}
            </Space>
          );
        }
        const draft = drafts[change.localRef];
        if (change.targetCatalogEntityId && change.baseCatalogVersion) {
          const target = referencedEntities.get(change.targetCatalogEntityId);
          return (
            <Space direction="vertical" size={4}>
              <Tag color="blue">Update observed target</Tag>
              <Typography.Text>{referencedEntityLabel(target)}</Typography.Text>
              {target && target.currentVersion !== change.baseCatalogVersion ? (
                <Typography.Text type="danger">
                  Target advanced from version {change.baseCatalogVersion}; refresh the source proposal.
                </Typography.Text>
              ) : null}
            </Space>
          );
        }
        return (
          <Space direction="vertical" size={8} className="catalog-review-decision-cell">
            <Segmented<"CREATE" | "MERGE">
              value={draft?.action === "MERGE" ? "MERGE" : "CREATE"}
              options={[
                { value: "CREATE", label: "Create new" },
                { value: "MERGE", label: "Merge existing" },
              ]}
              onChange={(action) => setDrafts((current) => ({
                ...current,
                [change.localRef]: action === "CREATE" ? { action } : { action },
              }))}
            />
            {draft?.action === "MERGE" ? (
              <Select<string>
                showSearch
                filterOption={false}
                aria-label={`Catalog merge target for ${changeTitle(change)}`}
                placeholder="Type at least 2 characters"
                loading={mergeLoading === change.localRef}
                value={draft.targetEntityId ?? null}
                onSearch={(value) => void searchTargets(change, value)}
                onChange={(targetEntityId) => {
                  const selected = mergeTargets[change.localRef]?.find((item) => item.id === targetEntityId);
                  setDrafts((current) => ({
                    ...current,
                    [change.localRef]: selected
                      ? {
                          action: "MERGE",
                          targetEntityId,
                          expectedVersion: selected.version,
                        }
                      : { action: "MERGE" },
                  }));
                }}
                options={(mergeTargets[change.localRef] ?? []).map((candidate) => ({
                  value: candidate.id,
                  label: `${candidate.name} · ${candidate.entityKind}${candidate.placeKind ? `/${candidate.placeKind}` : ""} · ${candidate.ancestors.map(item => item.name).join(" / ")} · v${candidate.version}`,
                }))}
              />
            ) : null}
          </Space>
        );
      },
    },
  ];

  return (
    <>
      <div className="catalog-review-detail-heading">
        <Button icon={<ArrowLeft size={16} />} onClick={onBack}>Back to proposals</Button>
        <Tag color={stateColors[detail.proposal.state]}>{stateLabels[detail.proposal.state]}</Tag>
      </div>
      <Typography.Title level={3}>{detail.proposal.title}</Typography.Title>
      {detail.archivedContract ? <Alert type="info" showIcon message="Historical proposal"
        description="This retained proposal is read-only. Submit any new changes from the source review." /> : null}
      <Descriptions bordered size="small" column={{ xs: 1, md: 2 }}>
        <Descriptions.Item label="Source">{sourceLabels[detail.proposal.sourceSystem]}</Descriptions.Item>
        <Descriptions.Item label="State">{stateLabels[detail.proposal.state]}</Descriptions.Item>
        <Descriptions.Item label="Source record">
          <Typography.Text code copyable>{detail.proposal.sourceRecordId}</Typography.Text>
        </Descriptions.Item>
        <Descriptions.Item label="Source version">
          <Typography.Text code copyable>{detail.proposal.sourceVersion}</Typography.Text>
        </Descriptions.Item>
        <Descriptions.Item label="Submitted by">{detail.proposal.submittedBy.displayName}</Descriptions.Item>
        <Descriptions.Item label="Submitted">{readableDate(detail.proposal.submittedAt)}</Descriptions.Item>
        <Descriptions.Item label="Immutable payload digest" span={2}>
          <Typography.Text code copyable={{ text: detail.proposal.payloadSha256 }}>
            {detail.proposal.payloadSha256}
          </Typography.Text>
        </Descriptions.Item>
      </Descriptions>

      <Card className="catalog-review-section" title={<Space><FileText size={18} /> Evidence</Space>}>
        <List
          dataSource={detail.envelope.provenance}
          renderItem={(evidence) => (
            <List.Item>
              <List.Item.Meta
                title={<Space><Tag>{evidence.kind}</Tag><Typography.Text code copyable>{evidence.reference}</Typography.Text></Space>}
                description={(
                  <Space direction="vertical" size={2}>
                    {evidence.citation ? <Typography.Text>{evidence.citation}</Typography.Text> : null}
                    {evidence.observedAt ? (
                      <Typography.Text type="secondary">Observed {readableDate(evidence.observedAt)}</Typography.Text>
                    ) : null}
                  </Space>
                )}
              />
            </List.Item>
          )}
        />
      </Card>

      <Card className="catalog-review-section" title={`Proposed changes (${detail.envelope.changes.length})`}>
        {sourceChanges.length ? <Space direction="vertical" size="large" style={{ width: "100%" }}>
          <Alert type="info" showIcon message="Reviewed Rockingest source evidence" description="Publication rechecks the exact source revision, dependencies and human Final Stamp. Catalog copies and verifies the source image through its dedicated media service." />
          {actionable ? <Button loading={importingMedia} onClick={async () => {
            setImportingMedia(true); setError(undefined);
            try {
              await catalogRequest(`/v2/catalog/review/proposals/${proposalId}/source-evidence`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
              load();
            } catch (caught) { setError(caught instanceof Error ? caught.message : "Source verification failed"); }
            finally { setImportingMedia(false); }
          }}>Verify source evidence{sourceChanges.some(change => "raster" in change) ? " and prepare image" : ""}</Button> : null}
          {sourceChanges.map(change => <SourceChangePresentation key={change.localRef} change={change}
            {...(detail.sourceMedia ? { rasterUrl: `/v2/catalog/review/proposals/${proposalId}/source-raster` } : {})} />)}
          {detail.sourceMedia ? <Typography.Text type="secondary">Image copied by Catalog media · {readableDate(detail.sourceMedia.copiedAt)}</Typography.Text> : null}
        </Space> : null}
        {containsTopo ? (
          <Alert
            className="catalog-review-alert"
            type={topoMediaReady ? "success" : "warning"}
            showIcon
            message={topoMediaReady
              ? "Topo media is owned and verified by Catalog"
              : "Topo publication requires a Catalog media checkpoint"}
            description={topoMediaReady
              ? "The protected photo, rendered PNG, and exact drawing-layer evidence are checkpointed for atomic publication."
              : "Import and verify each protected photo and rendered export into Catalog-owned storage before publishing."}
          />
        ) : null}
        <Table
          rowKey="localRef"
          columns={changeColumns}
          dataSource={detail.envelope.changes}
          pagination={{ pageSize: 20, showSizeChanger: true, pageSizeOptions: [10, 20, 50, 100] }}
          scroll={{ x: 900 }}
        />
      </Card>

      {containsTopo ? (
        <Card
          className="catalog-review-section"
          title={<Space><Import size={18} /> Catalog media import</Space>}
        >
          {detail.mediaImport ? (
            <>
              <Alert
                type="success"
                showIcon
                message={`${detail.mediaImport.checkpoints.length} topo media checkpoints verified`}
                description={`Imported ${readableDate(detail.mediaImport.importedAt)} · receipt ${shortDigest(detail.mediaImport.resultSha256)}`}
              />
              <Table
                className="catalog-review-result-table"
                rowKey="checkpointId"
                pagination={false}
                dataSource={detail.mediaImport.checkpoints}
                columns={[
                  { title: "Proposal topo", dataIndex: "localRef" },
                  {
                    title: "Photo blob",
                    dataIndex: "photoBlobSha256",
                    render: (value: string) => <Typography.Text code>{shortDigest(value)}</Typography.Text>,
                  },
                  {
                    title: "Export bundle",
                    dataIndex: "exportBundleSha256",
                    render: (value: string) => <Typography.Text code>{shortDigest(value)}</Typography.Text>,
                  },
                  {
                    title: "Layer map",
                    dataIndex: "lineMappingSha256",
                    render: (value: string) => <Typography.Text code>{shortDigest(value)}</Typography.Text>,
                  },
                ]}
              />
            </>
          ) : (
            <Space direction="vertical" size={16} className="catalog-media-import-form">
              <Typography.Paragraph type="secondary">
                Rights are Catalog policy evidence. Object keys and technical metadata are read from
                sealed source records and verified by the Catalog importer; they cannot be entered here.
              </Typography.Paragraph>
              {topoChanges.map((change) => (
                <Card key={change.localRef} size="small" title={change.localRef}>
                  <Space direction="vertical" size={12} className="catalog-media-rights-fields">
                    <Input.TextArea
                      aria-label={`Photo rights for ${change.localRef}`}
                      rows={2}
                      maxLength={2_000}
                      showCount
                      placeholder="Rights statement for the protected source photo"
                      value={mediaRights[change.localRef]?.photo ?? ""}
                      onChange={(event) => setMediaRights((current) => ({
                        ...current,
                        [change.localRef]: {
                          photo: event.target.value,
                          export: current[change.localRef]?.export ?? "",
                        },
                      }))}
                    />
                    <Input.TextArea
                      aria-label={`Export rights for ${change.localRef}`}
                      rows={2}
                      maxLength={2_000}
                      showCount
                      placeholder="Rights statement for the rendered Drawpile export"
                      value={mediaRights[change.localRef]?.export ?? ""}
                      onChange={(event) => setMediaRights((current) => ({
                        ...current,
                        [change.localRef]: {
                          photo: current[change.localRef]?.photo ?? "",
                          export: event.target.value,
                        },
                      }))}
                    />
                  </Space>
                </Card>
              ))}
              <Button
                type="primary"
                icon={<Import size={16} />}
                loading={importingMedia}
                disabled={!actionable || topoChanges.some((change) => {
                  const rights = mediaRights[change.localRef];
                  return !rights || rights.photo.trim() === "" || rights.export.trim() === "";
                })}
                onClick={() => void importMedia()}
              >
                Import and verify Catalog media
              </Button>
            </Space>
          )}
        </Card>
      ) : null}

      {detail.decisions.length > 0 ? (
        <Card className="catalog-review-section" title="Decision history">
          <List
            dataSource={detail.decisions}
            renderItem={(decision) => (
              <List.Item>
                <List.Item.Meta
                  title={(
                    <Space wrap>
                      <Tag>{decision.decision}</Tag>
                      <Typography.Text>{decision.localRef ?? "Whole proposal"}</Typography.Text>
                      {decision.catalogVersion ? <Tag color="green">Catalog v{decision.catalogVersion}</Tag> : null}
                    </Space>
                  )}
                  description={(
                    <Space direction="vertical" size={2}>
                      <Typography.Text>{decision.reason}</Typography.Text>
                      <Typography.Text type="secondary">
                        {decision.decidedBy.displayName} · {readableDate(decision.decidedAt)}
                      </Typography.Text>
                    </Space>
                  )}
                />
              </List.Item>
            )}
          />
        </Card>
      ) : null}

      {detail.publication ? (
        <Card
          className="catalog-review-section"
          title={<Space><CheckCircle2 size={18} /> Catalog publication result</Space>}
        >
          <Alert
            type="success"
            showIcon
            message={`Published ${detail.publication.entities.length} canonical entities`}
            description={`By ${detail.publication.publishedBy.displayName} on ${readableDate(detail.publication.publishedAt)}`}
          />
          <Table
            className="catalog-review-result-table"
            rowKey="localRef"
            pagination={false}
            dataSource={detail.publication.entities}
            columns={[
              { title: "Proposal item", dataIndex: "localRef" },
              {
                title: "Catalog entity",
                dataIndex: "entityId",
                render: (value: string) => <Typography.Text code copyable>{value}</Typography.Text>,
              },
              { title: "Version", dataIndex: "version" },
            ]}
          />
        </Card>
      ) : null}

      {actionable ? (
        <Card className="catalog-review-section catalog-review-decision" title="Curator decision">
          <Radio.Group
            value={outcome}
            onChange={(event) => setOutcome(event.target.value as ReviewOutcome)}
          >
            <Space direction="vertical">
              <Radio value="ACCEPT" disabled={!topoMediaReady}>
                <Space><CheckCircle2 size={16} /> Publish reviewed changes to Catalog</Space>
              </Radio>
              <Radio value="REQUEST_CHANGES">
                <Space><MessageSquareWarning size={16} /> Request source changes</Space>
              </Radio>
              <Radio value="REJECT">
                <Space><XCircle size={16} /> Reject proposal</Space>
              </Radio>
            </Space>
          </Radio.Group>
          <Input.TextArea
            aria-label="Curator decision reason"
            rows={4}
            maxLength={10_000}
            showCount
            value={reason}
            placeholder="Record the evidence-based reason for this decision"
            onChange={(event) => setReason(event.target.value)}
          />
          {error ? <Alert showIcon type="error" message="Decision failed" description={error} /> : null}
          <Popconfirm
            title={outcome === "ACCEPT" ? "Publish to the canonical Catalog?" : "Record this proposal decision?"}
            description="This action is audited and the decision evidence is immutable."
            okText={outcome === "ACCEPT" ? "Publish" : "Record decision"}
            disabled={reason.trim() === "" || (outcome === "ACCEPT" && !topoMediaReady)}
            onConfirm={() => void submit()}
          >
            <Button
              type={outcome === "REJECT" ? "default" : "primary"}
              danger={outcome === "REJECT"}
              loading={submitting}
              disabled={reason.trim() === "" || (outcome === "ACCEPT" && !topoMediaReady)}
              icon={outcome === "ACCEPT"
                ? <CheckCircle2 size={16} />
                : outcome === "REQUEST_CHANGES"
                  ? <MessageSquareWarning size={16} />
                  : <XCircle size={16} />}
            >
              {outcome === "ACCEPT" ? "Publish to Catalog" : outcome === "REQUEST_CHANGES" ? "Request changes" : "Reject proposal"}
            </Button>
          </Popconfirm>
        </Card>
      ) : null}
      {!actionable && !detail.archivedContract && !detail.publication ? (
        <Alert
          className="catalog-review-section"
          type={detail.proposal.state === "REJECTED" ? "error" : "warning"}
          showIcon
          message={`Proposal ${stateLabels[detail.proposal.state].toLowerCase()}`}
          description="The immutable decision history above is the authoritative result."
        />
      ) : null}
    </>
  );
}

export function ProposalReview({
  proposalId,
  onSelect,
  onBack,
}: {
  proposalId?: string;
  onSelect: (proposalId: string) => void;
  onBack: () => void;
}) {
  const [sourceFacts,setSourceFacts]=useState(false);
  return proposalId
    ? <ProposalDetail proposalId={proposalId} onBack={onBack} />
    : <><Space style={{marginBottom:16}}><Button type={!sourceFacts?'primary':'default'} onClick={()=>setSourceFacts(false)}>Publication proposals</Button>
      <Button type={sourceFacts?'primary':'default'} onClick={()=>setSourceFacts(true)}>Approved source facts</Button></Space>
      {sourceFacts?<ApprovedSources onProposal={onSelect}/>:<ReviewQueue onSelect={onSelect}/>}</>;
}
