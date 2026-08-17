import type {
  RockdevPromotionSnapshotResponse,
  RockdevPromotionSnapshotStatusResponse,
} from "@topomare/contracts";
import {
  Alert,
  Button,
  Card,
  Descriptions,
  List,
  Select,
  Space,
  Tag,
  Typography,
} from "antd";
import { ExternalLink, FileCheck2, RefreshCw, Send } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { configuredCatalogReviewUrl } from "./config.js";
import {
  createPromotionSnapshot,
  loadPromotionReadiness,
  loadPromotionStatus,
  submitPromotionSnapshot,
} from "./promotion-api.js";

type Visibility = "PRIVATE" | "MEMBERS" | "PUBLIC";

const blockerLabels = {
  SITE_BUSTED: "Location is busted",
  SITE_STATE_NOT_DEVELOPMENT: "Development has not begun",
  NO_BOULDERS: "No accepted boulders",
  INVALID_HIERARCHY: "Area hierarchy is invalid",
  INVALID_KIND_MAPPING: "Catalog kind mapping is invalid",
  DELETED_MEDIA_INCLUDED: "A topo depends on deleted media",
  PHOTO_NOT_PROTECTED: "A photo is awaiting immutable verification",
  TOPO_EXPORT_UNVERIFIED: "A topo export is not verified",
  LINE_METADATA_INCOMPLETE: "Line metadata or layer mapping is incomplete",
  PROPOSAL_TOO_LARGE: "The proposal exceeds the versioned contract limit",
} as const;

export function RockdevPromotionPanel({
  siteId,
  catalogReviewUrlTemplate,
  catalogReviewConfigurationError,
}: {
  siteId: string;
  catalogReviewUrlTemplate?: string;
  catalogReviewConfigurationError?: string;
}) {
  const [visibility, setVisibility] = useState<Visibility>("MEMBERS");
  const [readiness, setReadiness] = useState<
    Awaited<ReturnType<typeof loadPromotionReadiness>>
  >();
  const [latest, setLatest] = useState<RockdevPromotionSnapshotStatusResponse>();
  const [newSnapshot, setNewSnapshot] = useState<RockdevPromotionSnapshotResponse>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [reloadVersion, setReloadVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    setNewSnapshot(undefined);
    void Promise.all([
      loadPromotionReadiness(siteId, controller.signal),
      loadPromotionStatus(siteId, controller.signal),
    ])
      .then(([nextReadiness, status]) => {
        setReadiness(nextReadiness);
        setLatest(status.latestSnapshot);
        if (status.latestSnapshot) setVisibility(status.latestSnapshot.visibility);
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setError(caught instanceof Error ? caught.message : "Could not load promotion review");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [reloadVersion, siteId]);

  const currentLatest = latest && readiness &&
      latest.aggregateRevision === readiness.aggregateRevision
    ? latest
    : undefined;
  const reviewed = newSnapshot ?? currentLatest;
  const submitted = currentLatest?.catalogProposal !== undefined;
  const reviewLink = useMemo(() => {
    if (!catalogReviewUrlTemplate || !latest?.catalogProposal) return undefined;
    try {
      return configuredCatalogReviewUrl(
        catalogReviewUrlTemplate,
        latest.catalogProposal.id,
      );
    } catch {
      return undefined;
    }
  }, [catalogReviewUrlTemplate, latest?.catalogProposal]);

  const refresh = useCallback(() => {
    setReloadVersion((current) => current + 1);
  }, []);

  const createSnapshot = async () => {
    if (!readiness?.ready) return;
    setBusy(true);
    setError(undefined);
    try {
      const created = await createPromotionSnapshot(siteId, {
        expectedAggregateRevision: readiness.aggregateRevision,
        visibility,
      });
      setNewSnapshot(created);
      const status = await loadPromotionStatus(siteId);
      setLatest(status.latestSnapshot);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create review snapshot");
    } finally {
      setBusy(false);
    }
  };

  const submitSnapshot = async () => {
    if (!reviewed || submitted) return;
    setBusy(true);
    setError(undefined);
    try {
      await submitPromotionSnapshot(reviewed.snapshotId, {
        expectedSnapshotSha256: reviewed.snapshotSha256,
        expectedAggregateRevision: reviewed.aggregateRevision,
        visibility: reviewed.visibility,
      });
      setNewSnapshot(undefined);
      const [nextReadiness, status] = await Promise.all([
        loadPromotionReadiness(siteId),
        loadPromotionStatus(siteId),
      ]);
      setReadiness(nextReadiness);
      setLatest(status.latestSnapshot);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not submit Catalog proposal");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      size="small"
      title={<Space><FileCheck2 size={17} />Catalog promotion</Space>}
      extra={
        <Button
          type="text"
          aria-label="Refresh catalog promotion readiness"
          icon={<RefreshCw size={16} />}
          loading={loading}
          onClick={refresh}
        />
      }
    >
      <Space direction="vertical" size="middle" className="site-detail-stack">
        <Typography.Paragraph type="secondary" className="promotion-copy">
          Rockdev remains the working ledger. A curator first freezes an exact aggregate
          revision, then submits only that immutable snapshot to Catalog review.
        </Typography.Paragraph>
        {error ? <Alert type="error" showIcon message="Promotion request failed" description={error} /> : null}
        {readiness?.ready ? (
          <Alert
            type="success"
            showIcon
            message={`Revision ${readiness.aggregateRevision} is ready for review`}
          />
        ) : readiness ? (
          <Alert
            type="warning"
            showIcon
            message={`Revision ${readiness.aggregateRevision} is not ready`}
            description={
              <List
                size="small"
                dataSource={readiness.blockers}
                renderItem={(blocker) => (
                  <List.Item>
                    <Typography.Text>
                      {blockerLabels[blocker.code]}: {blocker.detail}
                    </Typography.Text>
                  </List.Item>
                )}
              />
            }
          />
        ) : null}

        <Space wrap>
          <Select<Visibility>
            aria-label="Catalog visibility for reviewed snapshot"
            value={visibility}
            disabled={busy || submitted}
            onChange={setVisibility}
            options={[
              { value: "PRIVATE", label: "Private" },
              { value: "MEMBERS", label: "Members" },
              { value: "PUBLIC", label: "Public" },
            ]}
          />
          <Button
            icon={<FileCheck2 size={16} />}
            disabled={!readiness?.ready || busy || submitted}
            loading={busy}
            onClick={() => void createSnapshot()}
          >
            Freeze reviewed snapshot
          </Button>
        </Space>

        {reviewed ? (
          <Card size="small" type="inner" title="Exact reviewed boundary">
            <Descriptions size="small" column={1}>
              <Descriptions.Item label="Revision">{reviewed.aggregateRevision}</Descriptions.Item>
              <Descriptions.Item label="Visibility">{reviewed.visibility}</Descriptions.Item>
              <Descriptions.Item label="Snapshot">
                <Typography.Text code copyable={{ text: reviewed.snapshotId }}>
                  {reviewed.snapshotId}
                </Typography.Text>
              </Descriptions.Item>
              <Descriptions.Item label="SHA-256">
                <Typography.Text code copyable={{ text: reviewed.snapshotSha256 }}>
                  {reviewed.snapshotSha256.slice(0, 16)}…
                </Typography.Text>
              </Descriptions.Item>
            </Descriptions>
            {"counts" in reviewed ? (
              <Space wrap>
                <Tag>{reviewed.counts.boulders} boulders</Tag>
                <Tag>{reviewed.counts.photos} photos</Tag>
                <Tag>{reviewed.counts.topos} verified topos</Tag>
                <Tag>{reviewed.counts.lines} lines</Tag>
                <Tag>{reviewed.counts.proposalChanges} proposal changes</Tag>
              </Space>
            ) : null}
          </Card>
        ) : null}

        {currentLatest?.catalogProposal ? (
          <Alert
            type={currentLatest.catalogProposal.state === "ACCEPTED" ? "success" : "info"}
            showIcon
            message={`Catalog review: ${currentLatest.catalogProposal.state.replaceAll("_", " ").toLocaleLowerCase()}`}
            description={
              <Space direction="vertical">
                <Typography.Text copyable={{ text: currentLatest.catalogProposal.id }}>
                  Proposal {currentLatest.catalogProposal.id}
                </Typography.Text>
                {reviewLink ? (
                  <Button
                    type="link"
                    icon={<ExternalLink size={15} />}
                    href={reviewLink}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open Catalog review result
                  </Button>
                ) : null}
              </Space>
            }
          />
        ) : reviewed ? (
          <Button
            type="primary"
            icon={<Send size={16} />}
            disabled={busy}
            loading={busy}
            onClick={() => void submitSnapshot()}
          >
            Submit this exact snapshot to Catalog review
          </Button>
        ) : null}
        {currentLatest?.catalogProposal && !reviewLink ? (
          <Alert
            type="warning"
            showIcon
            message="Catalog review link unavailable"
            description={
              catalogReviewConfigurationError ??
              "The Catalog review URL template is not configured for this build. The proposal ID remains available above."
            }
          />
        ) : null}
        {latest?.catalogProposal && currentLatest === undefined ? (
          <Alert
            type="info"
            showIcon
            message={`Earlier revision Catalog review: ${latest.catalogProposal.state.replaceAll("_", " ").toLocaleLowerCase()}`}
            description={
              <Space direction="vertical">
                <Typography.Text>
                  Working changes do not modify proposal {latest.catalogProposal.id}; the current
                  revision can be reviewed as a new snapshot.
                </Typography.Text>
                {reviewLink ? (
                  <Button
                    type="link"
                    icon={<ExternalLink size={15} />}
                    href={reviewLink}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open earlier Catalog review result
                  </Button>
                ) : null}
              </Space>
            }
          />
        ) : null}
      </Space>
    </Card>
  );
}
