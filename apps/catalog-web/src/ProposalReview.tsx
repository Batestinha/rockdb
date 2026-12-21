import { Alert, BodyParagraph, BodyText, Button, Card, ComboBox, ConfirmAction, DataTable, DescriptionItem, Descriptions, Empty, Heading, Input, ListRow, ListRowContent, Pager, Radio, RadioGroup, RecordList, Segmented, Skeleton, Space, Tag, TextArea, type DataColumns } from "@topomare/ui";
import { t } from "./i18n.js";
import { getPreferences } from "./workspace-preferences.js";
import { useWorkspacePreferences } from "./use-workspace-preferences.js";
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
  CatalogEntityReferenceV2,
} from "@topomare/rockdb-contracts";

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
  useWorkspacePreferences();
  const target = change.targetCatalogEntityId
    ? referencedEntities.get(change.targetCatalogEntityId)
    : undefined;
  if ("review" in change) return <Descriptions size="small" column={1}>
    <DescriptionItem label={t("Publication")}>{t("Members ·")}{" "}{change.review.sourceDocumentIds.length} {t("source documents ·")}{" "}{change.review.citationIds.length} {t("citations")}</DescriptionItem>
    <DescriptionItem label={t("Final Stamp")}>{change.review.finalStampId} {t("· revision")}{" "}{change.review.subjectRevision}</DescriptionItem>
    <DescriptionItem label={t("Reviewer")}>{change.review.reviewerId}</DescriptionItem>
    <DescriptionItem label={t("Place")}>{sourceReference(change.place)}</DescriptionItem>
    {"raster" in change ? <DescriptionItem label={t("Source image")}>{change.raster.width} × {change.raster.height} · {shortDigest(change.raster.sha256)}</DescriptionItem> : null}
  </Descriptions>;
  if (change.entityKind === "PLACE") {
    return (
      <Descriptions size="small" column={{ xs: 1, md: 2 }}>
        <DescriptionItem label={t("Type")}>{change.placeKind}</DescriptionItem>
        <DescriptionItem label={t("Visibility")}>{change.visibility}</DescriptionItem>
        <DescriptionItem label={t("Local reference")}>
          <BodyText code copyable>{change.localRef}</BodyText>
        </DescriptionItem>
        <DescriptionItem label={t("Aliases")}>
          {change.aliases.length > 0 ? change.aliases.join(", ") : t("None")}
        </DescriptionItem>
        <DescriptionItem label={t("Parent")}>
          {change.parent ? sourceReference(change.parent) : t("Top level")}
        </DescriptionItem>
        <DescriptionItem label={t("Coordinates")}>
          {change.location
            ? `${change.location.coordinates[1].toFixed(6)}, ${change.location.coordinates[0].toFixed(6)}`
            : t("Not supplied")}
        </DescriptionItem>
        {change.targetCatalogEntityId ? (
          <DescriptionItem label={t("Observed Catalog target")} span={2}>
            {referencedEntityLabel(target)} {t("· expected version")}{" "}{change.baseCatalogVersion}
          </DescriptionItem>
        ) : null}
      </Descriptions>
    );
  }
  if (change.entityKind === "PROBLEM") {
    return (
      <Descriptions size="small" column={{ xs: 1, md: 2 }}>
        <DescriptionItem label={t("Boulder")}>{sourceReference(change.boulder)}</DescriptionItem>
        {"stableCode" in change ? <DescriptionItem label={t("Problem code")}>{change.stableCode}</DescriptionItem> : null}
        <DescriptionItem label={t("Visibility")}>{change.visibility}</DescriptionItem>
        <DescriptionItem label={t("Grade")}>
          {[change.gradeSystem, change.gradeValue].filter(Boolean).join(" ") || t("Not supplied")}
        </DescriptionItem>
        <DescriptionItem label={t("Local reference")}>
          <BodyText code copyable>{change.localRef}</BodyText>
        </DescriptionItem>
        <DescriptionItem label={t("Description")} span={2}>
          {change.description || t("Not supplied")}
        </DescriptionItem>
        {"characteristics" in change?<DescriptionItem label={t("Characteristics")} span={2}>
          <CharacteristicTags values={change.characteristics}/>
        </DescriptionItem>:problemSafetyItems("safety" in change?change.safety:undefined,Boolean(change.targetCatalogEntityId))}
        {change.targetCatalogEntityId ? (
          <DescriptionItem label={t("Observed Catalog target")} span={2}>
            {referencedEntityLabel(target)} {t("· expected version")}{" "}{change.baseCatalogVersion}
          </DescriptionItem>
        ) : null}
      </Descriptions>
    );
  }
  if (change.entityKind === "ROUTE" || change.entityKind === "PITCH") {
    return (
      <Descriptions size="small" column={{ xs: 1, md: 2 }}>
        <DescriptionItem label={change.entityKind === "ROUTE" ? t("Place") : t("Route")}>
          {sourceReference(change.entityKind === "ROUTE" ? change.place : change.route)}
        </DescriptionItem>
        <DescriptionItem label={change.entityKind === "ROUTE" ? t("Route type") : t("Pitch number")}>
          {change.entityKind === "ROUTE" ? change.routeType : change.pitchNumber}
        </DescriptionItem>
        <DescriptionItem label={t("Visibility")}>{change.visibility}</DescriptionItem>
        <DescriptionItem label={t("Grade")}>
          {[change.gradeSystem, change.gradeValue].filter(Boolean).join(" ") || t("Not supplied")}
        </DescriptionItem>
        <DescriptionItem label={t("Length")}>{change.lengthMetres ? `${change.lengthMetres} m` : t("Not supplied")}</DescriptionItem>
        <DescriptionItem label={t("Local reference")}><BodyText code copyable>{change.localRef}</BodyText></DescriptionItem>
        <DescriptionItem label={t("Description")} span={2}>{change.description || t("Not supplied")}</DescriptionItem>
        {change.targetCatalogEntityId ? (
          <DescriptionItem label={t("Observed Catalog target")} span={2}>
            {referencedEntityLabel(target)} {t("· expected version")}{" "}{change.baseCatalogVersion}
          </DescriptionItem>
        ) : null}
      </Descriptions>
    );
  }
  if(change.entityKind==='ACCESS_FEATURE'&&'paths' in change){
    return <Space direction="vertical" style={{width:'100%'}}>
      {change.retirement?<Alert tone="warning" withIcon title={t("Retire this approach for every owning Sector")} detail={change.retirement.reason} />:null}
      <Descriptions size="small" column={{xs:1,md:2}}>
        <DescriptionItem label={t("Feature")}>{t("Shared Sector approach")}</DescriptionItem>
        <DescriptionItem label={t("Parking")}>{sourceReference(change.parking)}</DescriptionItem>
        <DescriptionItem label={t("Owning Sectors")}>{change.owners.length}</DescriptionItem>
        <DescriptionItem label={t("Reusable segments")}>{change.segments.length}</DescriptionItem>
      </Descriptions>
      {change.owners.map(owner=>{const path=change.paths.find(p=>p.pathId===owner.pathId)!;
        const arrival='entryPoint' in path?sourceReference(path.entryPoint as CatalogEntityReferenceV2):(()=>{const point=path.coordinates.at(-1)!;
          return `${point[1].toFixed(6)}, ${point[0].toFixed(6)}`;})();
        return <Card size="small" key={`${sourceReference(owner.sector)}:${owner.pathId}`} title={sourceReference(owner.sector)}>
          <Space wrap><Tag>{owner.preferenceTier===null?t("Unranked"):t("Preference tier {0}", owner.preferenceTier)}</Tag>
            <Tag>{Math.round(path.distanceMetres)} m</Tag><BodyText>{t("Arrival:")}{" "}{arrival}</BodyText></Space>
          <BodyParagraph style={{whiteSpace:'pre-wrap'}}>{path.notes}</BodyParagraph>
          <Space wrap>{path.characteristics.map(c=><Tag key={c.key} {...(c.status==='NEEDS_REVIEW'?{color:'orange'}:{})}>
            {c.key==='APPROACH_STEEPNESS'?t("Steepness"):t("Safety")}: {c.value.stars}{c.status==='NEEDS_REVIEW'?t(" · Geometry needs review"):''}</Tag>)}</Space>
        </Card>;})}
    </Space>;
  }
  if(change.entityKind==="ACCESS_FEATURE"){
    return <Descriptions size="small" column={{xs:1,md:2}}>
      <DescriptionItem label={t("Feature")}>{change.featureKind}</DescriptionItem>
      <DescriptionItem label={t("Visibility")}>{change.visibility}</DescriptionItem>
      {change.featureKind==="PARKING"?<>
        <DescriptionItem label={t("Served places")} span={2}>{change.servedPlaces.map(sourceReference).join("; ")}</DescriptionItem>
        <DescriptionItem label={t("Capacity")}>{change.capacity??t("Not recorded")}</DescriptionItem>
      </>:change.featureKind==="SECTOR_MARKER"?
        <DescriptionItem label={t("Sector")}>{sourceReference(change.place)}</DescriptionItem>:<>
          <DescriptionItem label={t("Parking")}>{sourceReference(change.parking)}</DescriptionItem>
          <DescriptionItem label={t("Destination")}>{sourceReference(change.destination.kind==="BOULDER"
            ?change.destination.boulder:change.destination.accessPoint)}</DescriptionItem>
          <DescriptionItem label={t("Direction")}>{change.direction}</DescriptionItem>
          <DescriptionItem label={t("Distance")}>{Math.round(change.distanceMetres)} m</DescriptionItem>
        </>}
      <DescriptionItem label={t("Characteristics")} span={2}><CharacteristicTags values={change.characteristics}/></DescriptionItem>
      <DescriptionItem label={t("Notes")} span={2}>{change.notes||t("Not supplied")}</DescriptionItem>
    </Descriptions>;
  }
  return (
    <Descriptions size="small" column={{ xs: 1, md: 2 }}>
      <DescriptionItem label={t("Photo blob")}>
        <BodyText code copyable={{ text: change.photoBlobSha256 }}>
          {shortDigest(change.photoBlobSha256)}
        </BodyText>
      </DescriptionItem>
      <DescriptionItem label={t("Background pixels")}>
        <BodyText code copyable={{ text: change.backgroundPixelSha256 }}>
          {shortDigest(change.backgroundPixelSha256)}
        </BodyText>
      </DescriptionItem>
      <DescriptionItem label={t("Export bundle")}>
        <BodyText code copyable={{ text: change.exportBundleSha256 }}>
          {shortDigest(change.exportBundleSha256)}
        </BodyText>
      </DescriptionItem>
      <DescriptionItem label={t("Drawing document")}>
        <BodyText code copyable>{change.drawingDocumentId}</BodyText>
      </DescriptionItem>
      <DescriptionItem label={t("Visibility")}>{change.visibility}</DescriptionItem>
      <DescriptionItem label={t("Lines")} span={2}>
        {change.lines.map((line) => `${line.label} (${sourceReference(line.problem)})`).join("; ")}
      </DescriptionItem>
      {change.targetCatalogEntityId ? (
        <DescriptionItem label={t("Observed Catalog target")} span={2}>
          {referencedEntityLabel(target)} {t("· expected version")}{" "}{change.baseCatalogVersion}
        </DescriptionItem>
      ) : null}
    </Descriptions>
  );
}

function ReviewQueue({ onSelect }: { onSelect: (proposalId: string) => void }) {
  useWorkspacePreferences();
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
          <Heading level={3}>{t("Publication proposals")}</Heading>
          <BodyParagraph type="secondary">
            {t("Review immutable evidence from climbing ingest and Rockdev. Nothing is published until a Catalog curator makes an explicit decision.")}{" "}</BodyParagraph>
        </div>
        <Tag color="purple" icon={<FileCheck2 size={14} />}>{t("Catalog-owned publication")}</Tag>
      </div>
      <Input size="large" allowClear prefix={<Search size={18} />} value={query} placeholder={t("Search names, source records, local references, or evidence")} onChange={(event) => {
          setQuery(event.target.value);
          setOffset(0);
        }} />
      <div className="catalog-review-filters">
        <ComboBox<CatalogProposalSource> clearable aria-label={t("Proposal source")} placeholder={t("All sources")} value={sourceSystem ?? null} onChange={(value) => { setSourceSystem(value); setOffset(0); }} options={Object.entries(sourceLabels).map(([value, label]) => ({ value, label }))} />
        <ComboBox<CatalogProposalState> clearable aria-label={t("Proposal state")} placeholder={t("All states")} value={state ?? null} onChange={(value) => { setState(value); setOffset(0); }} options={Object.entries(stateLabels).map(([value, label]) => ({ value, label }))} />
        <ComboBox clearable aria-label={t("Proposed content type")} placeholder={t("All content types")} value={entityKind} onChange={(value) => { setEntityKind(value); setOffset(0); }} options={[
            { value: "PLACE", label: t("Places") },
            { value: "PROBLEM", label: t("Problems") },
            { value: "ROUTE", label: t("Routes") },
            { value: "PITCH", label: t("Pitches") },
            { value: "TOPO", label: "Topos" },
            { value: "ACCESS_FEATURE", label: t("Geographic features") },
            { value: "ACCESS_MAP", label: t("Source maps") },
            { value: "PLACE_CONTEXT", label: t("Place observations") },
          ]} />
        <ComboBox<CatalogProposalReviewSort> aria-label={t("Sort proposals")} value={sort} onChange={(value) => { setSort(value); setOffset(0); }} options={[
            { value: "SUBMITTED", label: t("Submitted") },
            { value: "UPDATED", label: t("Last decision") },
            { value: "SOURCE", label: t("Source") },
            { value: "STATE", label: t("State") },
          ]} />
        <ComboBox<CatalogSortDirection> aria-label={t("Proposal sort direction")} value={direction} onChange={(value) => { setDirection(value); setOffset(0); }} options={[
            { value: "DESC", label: t("Descending") },
            { value: "ASC", label: t("Ascending") },
          ]} />
      </div>
      <div className="catalog-result-summary">
        <BodyText type="secondary">
          {page ? t("{0} proposals you may review", page.total.toLocaleString()) : t("Loading queue…")}
        </BodyText>
      </div>
      {error ? <Alert withIcon tone="error" title={t("Could not load proposals")} detail={error} /> : null}
      <RecordList loading={loading} records={page?.proposals ?? []} emptyMessage={loading
            ? "Loading proposals…"
            : <Empty description={t("No proposals match your access and filters.")} />} renderRow={(proposal) => (
          <ListRow className="catalog-review-row" actions={[
              <Button key="review" variant="primary" flat onClick={() => onSelect(proposal.id)}>
                {t("Review")}{" "}</Button>,
            ]}>
            <ListRowContent avatar={proposal.changes.topos > 0 ? <Image size={22} /> : <FileText size={22} />} title={(
                <Space wrap>
                  <BodyText strong>{proposal.title}</BodyText>
                  <Tag color={stateColors[proposal.state]}>{stateLabels[proposal.state]}</Tag>
                  <Tag>{sourceLabels[proposal.sourceSystem]}</Tag>
                </Space>
              )} description={(
                <Space direction="vertical" size={3}>
                  <BodyText type="secondary">
                    {proposal.sourceRecordId} · {proposal.sourceVersion}
                  </BodyText>
                  <BodyText type="secondary">
                    {proposal.changes.total} {t("changes (")}{[
                      [proposal.changes.places, "places"], [proposal.changes.problems, "problems"],
                      [proposal.changes.routes, "routes"], [proposal.changes.pitches, "pitches"],
                      [proposal.changes.topos, "topos"], [proposal.changes.accessFeatures, "geographic features"],
                      [proposal.changes.accessMaps, "source maps"], [proposal.changes.placeContexts, "place observations"],
                    ].filter(([count]) => typeof count === "number" && count > 0).map(([count, label]) => `${count} ${label}`).join(", ")}) · {proposal.evidenceCount} {t("evidence records")}{" "}</BodyText>
                  <BodyText type="secondary">
                    {t("Submitted")}{" "}{readableDate(proposal.submittedAt)} {t("by")}{" "}{proposal.submittedBy.displayName}
                  </BodyText>
                </Space>
              )} />
          </ListRow>
        )} />
      {page && page.total > 0 ? (
        <Pager className="catalog-pagination" page={Math.floor(offset / limit) + 1} pageSize={limit} total={page.total} pageSizes={[10, 25, 50, 100]} renderSummary={(total, range) => `${range[0]}–${range[1]} of ${total}`} onPageChange={(nextPage, nextLimit) => {
            setLimit(nextLimit);
            setOffset((nextPage - 1) * nextLimit);
          }} />
      ) : null}
    </>
  );
}

function ProposalDetail({ proposalId, onBack }: { proposalId: string; onBack: () => void }) {
  useWorkspacePreferences();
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
    [detail, getPreferences().language],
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

  if (loading && !detail) return <Skeleton paragraph={{ rows: 12 }} />;
  if (!detail) {
    return (
      <>
        <Button icon={<ArrowLeft size={16} />} onClick={onBack}>{t("Back to proposals")}</Button>
        <Alert className="catalog-review-alert" tone="error" withIcon title={t("Could not load this proposal")} detail={error} />
      </>
    );
  }

  const changeColumns: DataColumns<ProposalChange> = [
    {
      title: t("Proposed change"),
      key: "change",
      render: (_, change) => (
        <Space direction="vertical" size={8} className="catalog-review-change">
          <Space>{changeIcon(change)}<BodyText strong>{changeTitle(change)}</BodyText><Tag>{change.entityKind}</Tag></Space>
          <ChangeMetadata change={change} referencedEntities={referencedEntities} />
        </Space>
      ),
    },
    {
      title: t("Publication action"),
      key: "decision",
      width: 310,
      render: (_, change) => {
        if (!actionable) return <BodyText type="secondary">{t("Read-only")}</BodyText>;
        if (change.entityKind === "TOPO" && "photoBlobSha256" in change) {
          return (
            <Space direction="vertical" size={4}>
              <Tag color={importedTopoRefs.has(change.localRef) ? "green" : "orange"}>
                {importedTopoRefs.has(change.localRef)
                  ? t("Catalog media verified")
                  : t("Media import checkpoint required")}
              </Tag>
              {change.targetCatalogEntityId && change.baseCatalogVersion ? (
                <BodyText>{t("Update Catalog topo v")}{change.baseCatalogVersion}</BodyText>
              ) : (
                <BodyText>{t("Create a canonical Catalog topo")}</BodyText>
              )}
            </Space>
          );
        }
        const draft = drafts[change.localRef];
        if (change.targetCatalogEntityId && change.baseCatalogVersion) {
          const target = referencedEntities.get(change.targetCatalogEntityId);
          return (
            <Space direction="vertical" size={4}>
              <Tag color="blue">{t("Update observed target")}</Tag>
              <BodyText>{referencedEntityLabel(target)}</BodyText>
              {target && target.currentVersion !== change.baseCatalogVersion ? (
                <BodyText type="danger">
                  {t("Target advanced from version")}{" "}{change.baseCatalogVersion}{t("; refresh the source proposal.")}{" "}</BodyText>
              ) : null}
            </Space>
          );
        }
        return (
          <Space direction="vertical" size={8} className="catalog-review-decision-cell">
            <Segmented<"CREATE" | "MERGE"> value={draft?.action === "MERGE" ? "MERGE" : "CREATE"} options={[
                { value: "CREATE", label: t("Create new") },
                { value: "MERGE", label: t("Merge existing") },
              ]} onChange={(action) => setDrafts((current) => ({
                ...current,
                [change.localRef]: action === "CREATE" ? { action } : { action },
              }))} />
            {draft?.action === "MERGE" ? (
              <ComboBox<string> searchable filter={false} aria-label={t("Catalog merge target for {0}", changeTitle(change))} placeholder={t("Type at least 2 characters")} loading={mergeLoading === change.localRef} value={draft.targetEntityId ?? null} onQueryChange={(value) => void searchTargets(change, value)} onChange={(targetEntityId) => {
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
                }} options={(mergeTargets[change.localRef] ?? []).map((candidate) => ({
                  value: candidate.id,
                  label: `${candidate.name} · ${candidate.entityKind}${candidate.placeKind ? `/${candidate.placeKind}` : ""} · ${candidate.ancestors.map(item => item.name).join(" / ")} · v${candidate.version}`,
                }))} />
            ) : null}
          </Space>
        );
      },
    },
  ];

  return (
    <>
      <div className="catalog-review-detail-heading">
        <Button icon={<ArrowLeft size={16} />} onClick={onBack}>{t("Back to proposals")}</Button>
        <Tag color={stateColors[detail.proposal.state]}>{stateLabels[detail.proposal.state]}</Tag>
      </div>
      <Heading level={3}>{detail.proposal.title}</Heading>
      {detail.archivedContract ? <Alert tone="info" withIcon title={t("Historical proposal")} detail={t("This retained proposal is read-only. Submit any new changes from the source review.")} /> : null}
      <Descriptions bordered size="small" column={{ xs: 1, md: 2 }}>
        <DescriptionItem label={t("Source")}>{sourceLabels[detail.proposal.sourceSystem]}</DescriptionItem>
        <DescriptionItem label={t("State")}>{stateLabels[detail.proposal.state]}</DescriptionItem>
        <DescriptionItem label={t("Source record")}>
          <BodyText code copyable>{detail.proposal.sourceRecordId}</BodyText>
        </DescriptionItem>
        <DescriptionItem label={t("Source version")}>
          <BodyText code copyable>{detail.proposal.sourceVersion}</BodyText>
        </DescriptionItem>
        <DescriptionItem label={t("Submitted by")}>{detail.proposal.submittedBy.displayName}</DescriptionItem>
        <DescriptionItem label={t("Submitted")}>{readableDate(detail.proposal.submittedAt)}</DescriptionItem>
        <DescriptionItem label={t("Immutable payload digest")} span={2}>
          <BodyText code copyable={{ text: detail.proposal.payloadSha256 }}>
            {detail.proposal.payloadSha256}
          </BodyText>
        </DescriptionItem>
      </Descriptions>

      <Card className="catalog-review-section" title={<Space><FileText size={18} /> {t("Evidence")}</Space>}>
        <RecordList records={detail.envelope.provenance} renderRow={(evidence) => (
            <ListRow>
              <ListRowContent title={<Space><Tag>{evidence.kind}</Tag><BodyText code copyable>{evidence.reference}</BodyText></Space>} description={(
                  <Space direction="vertical" size={2}>
                    {evidence.citation ? <BodyText>{evidence.citation}</BodyText> : null}
                    {evidence.observedAt ? (
                      <BodyText type="secondary">{t("Observed")}{" "}{readableDate(evidence.observedAt)}</BodyText>
                    ) : null}
                  </Space>
                )} />
            </ListRow>
          )} />
      </Card>

      <Card className="catalog-review-section" title={t("Proposed changes ({0})", detail.envelope.changes.length)}>
        {sourceChanges.length ? <Space direction="vertical" size="large" style={{ width: "100%" }}>
          <Alert tone="info" withIcon title={t("Reviewed RockIngest source evidence")} detail={t("Publication rechecks the exact source revision, dependencies and human Final Stamp. Catalog copies and verifies the source image through its dedicated media service.")} />
          {actionable ? <Button busy={importingMedia} onClick={async () => {
            setImportingMedia(true); setError(undefined);
            try {
              await catalogRequest(`/v2/catalog/review/proposals/${proposalId}/source-evidence`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
              load();
            } catch (caught) { setError(caught instanceof Error ? caught.message : "Source verification failed"); }
            finally { setImportingMedia(false); }
          }}>{t("Verify source evidence")}{sourceChanges.some(change => "raster" in change) ? t(" and prepare image") : ""}</Button> : null}
          {sourceChanges.map(change => <SourceChangePresentation key={change.localRef} change={change}
            {...(detail.sourceMedia ? { rasterUrl: `/v2/catalog/review/proposals/${proposalId}/source-raster` } : {})} />)}
          {detail.sourceMedia ? <BodyText type="secondary">{t("Image copied by Catalog media ·")}{" "}{readableDate(detail.sourceMedia.copiedAt)}</BodyText> : null}
        </Space> : null}
        {containsTopo ? (
          <Alert className="catalog-review-alert" tone={topoMediaReady ? "success" : "warning"} withIcon title={topoMediaReady
              ? t("Topo media is owned and verified by Catalog")
              : t("Topo publication requires a Catalog media checkpoint")} detail={topoMediaReady
              ? t("The protected photo, rendered PNG, and exact drawing-layer evidence are checkpointed for atomic publication.")
              : t("Import and verify each protected photo and rendered export into Catalog-owned storage before publishing.")} />
        ) : null}
        <DataTable getRowKey="localRef" columns={changeColumns} records={detail.envelope.changes} pager={{ pageSize: 20,  pageSizes: [10, 20, 50, 100] }} minTableWidth={900} />
      </Card>

      {containsTopo ? (
        <Card className="catalog-review-section" title={<Space><Import size={18} /> {t("Catalog media import")}</Space>}>
          {detail.mediaImport ? (
            <>
              <Alert tone="success" withIcon title={t("{0} topo media checkpoints verified", detail.mediaImport.checkpoints.length)} detail={t("Imported {0} · receipt {1}", readableDate(detail.mediaImport.importedAt), shortDigest(detail.mediaImport.resultSha256))} />
              <DataTable className="catalog-review-result-table" getRowKey="checkpointId" records={detail.mediaImport.checkpoints} columns={[
                  { title: t("Proposal topo"), field: "localRef" },
                  {
                    title: t("Photo blob"),
                    field: "photoBlobSha256",
                    render: (value: string) => <BodyText code>{shortDigest(value)}</BodyText>,
                  },
                  {
                    title: t("Export bundle"),
                    field: "exportBundleSha256",
                    render: (value: string) => <BodyText code>{shortDigest(value)}</BodyText>,
                  },
                  {
                    title: t("Layer map"),
                    field: "lineMappingSha256",
                    render: (value: string) => <BodyText code>{shortDigest(value)}</BodyText>,
                  },
                ]} />
            </>
          ) : (
            <Space direction="vertical" size={16} className="catalog-media-import-form">
              <BodyParagraph type="secondary">
                {t("Rights are Catalog policy evidence. Object keys and technical metadata are read from sealed source records and verified by the Catalog importer; they cannot be entered here.")}{" "}</BodyParagraph>
              {topoChanges.map((change) => (
                <Card key={change.localRef} size="small" title={change.localRef}>
                  <Space direction="vertical" size={12} className="catalog-media-rights-fields">
                    <TextArea aria-label={t("Photo rights for {0}", change.localRef)} rows={2} maxLength={2_000} showCount placeholder={t("Rights statement for the protected source photo")} value={mediaRights[change.localRef]?.photo ?? ""} onChange={(event) => setMediaRights((current) => ({
                        ...current,
                        [change.localRef]: {
                          photo: event.target.value,
                          export: current[change.localRef]?.export ?? "",
                        },
                      }))} />
                    <TextArea aria-label={t("Export rights for {0}", change.localRef)} rows={2} maxLength={2_000} showCount placeholder={t("Rights statement for the rendered Drawpile export")} value={mediaRights[change.localRef]?.export ?? ""} onChange={(event) => setMediaRights((current) => ({
                        ...current,
                        [change.localRef]: {
                          photo: current[change.localRef]?.photo ?? "",
                          export: event.target.value,
                        },
                      }))} />
                  </Space>
                </Card>
              ))}
              <Button variant="primary" icon={<Import size={16} />} busy={importingMedia} disabled={!actionable || topoChanges.some((change) => {
                  const rights = mediaRights[change.localRef];
                  return !rights || rights.photo.trim() === "" || rights.export.trim() === "";
                })} onClick={() => void importMedia()}>
                {t("Import and verify Catalog media")}{" "}</Button>
            </Space>
          )}
        </Card>
      ) : null}

      {detail.decisions.length > 0 ? (
        <Card className="catalog-review-section" title={t("Decision history")}>
          <RecordList records={detail.decisions} renderRow={(decision) => (
              <ListRow>
                <ListRowContent title={(
                    <Space wrap>
                      <Tag>{decision.decision}</Tag>
                      <BodyText>{decision.localRef ?? t("Whole proposal")}</BodyText>
                      {decision.catalogVersion ? <Tag color="green">{t("Catalog v")}{decision.catalogVersion}</Tag> : null}
                    </Space>
                  )} description={(
                    <Space direction="vertical" size={2}>
                      <BodyText>{decision.reason}</BodyText>
                      <BodyText type="secondary">
                        {decision.decidedBy.displayName} · {readableDate(decision.decidedAt)}
                      </BodyText>
                    </Space>
                  )} />
              </ListRow>
            )} />
        </Card>
      ) : null}

      {detail.publication ? (
        <Card className="catalog-review-section" title={<Space><CheckCircle2 size={18} /> {t("Catalog publication result")}</Space>}>
          <Alert tone="success" withIcon title={t("Published {0} canonical entities", detail.publication.entities.length)} detail={t("By {0} on {1}", detail.publication.publishedBy.displayName, readableDate(detail.publication.publishedAt))} />
          <DataTable className="catalog-review-result-table" getRowKey="localRef" records={detail.publication.entities} columns={[
              { title: t("Proposal item"), field: "localRef" },
              {
                title: t("Catalog entity"),
                field: "entityId",
                render: (value: string) => <BodyText code copyable>{value}</BodyText>,
              },
              { title: t("Version"), field: "version" },
            ]} />
        </Card>
      ) : null}

      {actionable ? (
        <Card className="catalog-review-section catalog-review-decision" title={t("Curator decision")}>
          <RadioGroup value={outcome} onChange={(event) => setOutcome(event.target.value as ReviewOutcome)}>
            <Space direction="vertical">
              <Radio value="ACCEPT" disabled={!topoMediaReady}>
                <Space><CheckCircle2 size={16} /> {t("Publish reviewed changes to Catalog")}</Space>
              </Radio>
              <Radio value="REQUEST_CHANGES">
                <Space><MessageSquareWarning size={16} /> {t("Request source changes")}</Space>
              </Radio>
              <Radio value="REJECT">
                <Space><XCircle size={16} /> {t("Reject proposal")}</Space>
              </Radio>
            </Space>
          </RadioGroup>
          <TextArea aria-label={t("Curator decision reason")} rows={4} maxLength={10_000} showCount value={reason} placeholder={t("Record the evidence-based reason for this decision")} onChange={(event) => setReason(event.target.value)} />
          {error ? <Alert withIcon tone="error" title={t("Decision failed")} detail={error} /> : null}
          <ConfirmAction title={outcome === "ACCEPT" ? t("Publish to the canonical Catalog?") : t("Record this proposal decision?")} detail={t("This action is audited and the decision evidence is immutable.")} disabled={reason.trim() === "" || (outcome === "ACCEPT" && !topoMediaReady)} confirm={{ label: outcome === "ACCEPT" ? t("Publish") : t("Record decision"), onPress: () => void submit() }}>
            <Button variant={outcome === "REJECT" ? "default" : "primary"} destructive={outcome === "REJECT"} busy={submitting} disabled={reason.trim() === "" || (outcome === "ACCEPT" && !topoMediaReady)} icon={outcome === "ACCEPT"
                ? <CheckCircle2 size={16} />
                : outcome === "REQUEST_CHANGES"
                  ? <MessageSquareWarning size={16} />
                  : <XCircle size={16} />}>
              {outcome === "ACCEPT" ? t("Publish to Catalog") : outcome === "REQUEST_CHANGES" ? t("Request changes") : t("Reject proposal")}
            </Button>
          </ConfirmAction>
        </Card>
      ) : null}
      {!actionable && !detail.archivedContract && !detail.publication ? (
        <Alert className="catalog-review-section" tone={detail.proposal.state === "REJECTED" ? "error" : "warning"} withIcon title={t("Proposal {0}", stateLabels[detail.proposal.state].toLowerCase())} detail={t("The immutable decision history above is the authoritative result.")} />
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
  useWorkspacePreferences();
  const [sourceFacts,setSourceFacts]=useState(false);
  return proposalId
    ? <ProposalDetail proposalId={proposalId} onBack={onBack} />
    : <><Space style={{marginBottom:16}}><Button variant={!sourceFacts?'primary':'default'} onClick={()=>setSourceFacts(false)}>{t("Publication proposals")}</Button>
      <Button variant={sourceFacts?'primary':'default'} onClick={()=>setSourceFacts(true)}>{t("Approved source facts")}</Button></Space>
      {sourceFacts?<ApprovedSources onProposal={onSelect}/>:<ReviewQueue onSelect={onSelect}/>}</>;
}
