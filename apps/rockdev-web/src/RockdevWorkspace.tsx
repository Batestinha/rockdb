import type { RockdevSiteRecord, RockdevSiteState } from "@topomare/contracts";
import {
  Alert,
  Button,
  Card,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Pagination,
  Popover,
  Segmented,
  Select,
  Skeleton,
  Space,
  Tag,
  Typography,
} from "antd";
import {
  ExternalLink,
  Info,
  ListTree,
  Map as MapIcon,
  MapPinPlus,
  RefreshCw,
  Replace,
  Search,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { RockdevMapTileConfig } from "./config.js";
import { createSite, loadSites, transitionSite } from "./site-api.js";
import { SiteMap } from "./SiteMap.js";
import { RockdevMediaPanel } from "./RockdevMediaPanel.js";
import { RockdevHierarchyView } from "./RockdevHierarchyView.js";
import { RockdevPromotionPanel } from "./RockdevPromotionPanel.js";

const states: RockdevSiteState[] = [
  "POTENTIAL_UNVISITED",
  "SCOUTED",
  "BUSTED",
  "DEVELOPMENT_STARTED",
  "DEVELOPMENT_ADVANCED",
];

const statePresentation: Record<RockdevSiteState, { label: string; color: string }> = {
  POTENTIAL_UNVISITED: { label: "Potential · unvisited", color: "blue" },
  SCOUTED: { label: "Scouted potential", color: "purple" },
  BUSTED: { label: "Busted", color: "default" },
  DEVELOPMENT_STARTED: { label: "Development begun", color: "orange" },
  DEVELOPMENT_ADVANCED: { label: "Development advanced", color: "green" },
};

type WorkspaceView = "MAP" | "HIERARCHY";

interface CreateFields {
  name: string;
  longitude: number;
  latitude: number;
}

interface TransitionFields {
  state: RockdevSiteState;
  potential?: number;
  reason: string;
}

function StateTag({ site }: { site: RockdevSiteRecord }) {
  const presentation = statePresentation[site.state];
  return (
    <Tag color={presentation.color}>
      {presentation.label}{site.potential === undefined ? "" : ` · ${site.potential}/3`}
    </Tag>
  );
}

export function RockdevWorkspace({
  merginUrl,
  merginError,
  tileConfig,
  tileError,
  drawpileClientOrigin,
  drawpileConfigurationError,
  catalogReviewUrlTemplate,
  catalogReviewConfigurationError,
}: {
  merginUrl?: string;
  merginError?: string;
  tileConfig?: RockdevMapTileConfig;
  tileError?: string;
  drawpileClientOrigin?: string;
  drawpileConfigurationError?: string;
  catalogReviewUrlTemplate?: string;
  catalogReviewConfigurationError?: string;
}) {
  const [query, setQuery] = useState("");
  const [state, setState] = useState<RockdevSiteState>();
  const [view, setView] = useState<WorkspaceView>("MAP");
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<Awaited<ReturnType<typeof loadSites>>>();
  const [selectedSiteId, setSelectedSiteId] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [reloadVersion, setReloadVersion] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [createMutationId, setCreateMutationId] = useState<string>();
  const [transitionSiteRecord, setTransitionSiteRecord] = useState<RockdevSiteRecord>();
  const [transitionMutationId, setTransitionMutationId] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [createForm] = Form.useForm<CreateFields>();
  const [transitionForm] = Form.useForm<TransitionFields>();
  const transitionState = Form.useWatch("state", transitionForm);
  const limit = 100;

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(undefined);
      void loadSites(
        { query, ...(state ? { state } : {}), limit, offset },
        controller.signal,
      )
        .then((result) => {
          setPage(result);
          setSelectedSiteId((current) =>
            current && result.sites.some((site) => site.id === current) ? current : undefined,
          );
        })
        .catch((caught) => {
          if (!controller.signal.aborted) {
            setError(caught instanceof Error ? caught.message : "Could not load Rockdev locations");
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
  }, [offset, query, reloadVersion, state]);

  const selectedSite = page?.sites.find((site) => site.id === selectedSiteId);
  const stateOptions = useMemo(
    () => states.map((value) => ({ value, label: statePresentation[value].label })),
    [],
  );

  const submitCreate = async () => {
    if (!createMutationId) return;
    const values = await createForm.validateFields();
    setSubmitting(true);
    setError(undefined);
    try {
      const result = await createSite({
        mutationId: createMutationId,
        name: values.name,
        location: { type: "Point", coordinates: [values.longitude, values.latitude] },
      });
      setCreateOpen(false);
      setCreateMutationId(undefined);
      createForm.resetFields();
      setQuery("");
      setState(undefined);
      setOffset(0);
      setSelectedSiteId(result.site.id);
      setReloadVersion((current) => current + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create location");
    } finally {
      setSubmitting(false);
    }
  };

  const submitTransition = async () => {
    if (!transitionSiteRecord || !transitionMutationId) return;
    let values: TransitionFields;
    try {
      values = await transitionForm.validateFields();
    } catch {
      return;
    }
    setSubmitting(true);
    setError(undefined);
    try {
      const result = await transitionSite(transitionSiteRecord.id, {
        mutationId: transitionMutationId,
        expectedStateVersion: transitionSiteRecord.stateVersion,
        state: values.state,
        ...(values.state === "SCOUTED" && values.potential !== undefined
          ? { potential: values.potential }
          : {}),
        reason: values.reason,
        observedAt: new Date().toISOString(),
      });
      setTransitionSiteRecord(undefined);
      setTransitionMutationId(undefined);
      transitionForm.resetFields();
      setSelectedSiteId(result.site.id);
      setReloadVersion((current) => current + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not transition location");
    } finally {
      setSubmitting(false);
    }
  };

  const openTransition = (site: RockdevSiteRecord) => {
    setTransitionSiteRecord(site);
    setTransitionMutationId(crypto.randomUUID());
    const nextState = states.find((candidate) => candidate !== site.state) ?? "BUSTED";
    transitionForm.setFieldsValue({ state: nextState, reason: "" });
  };

  return (
    <>
      <div className="rockdev-heading">
        <div>
          <Typography.Title level={2}>Development locations</Typography.Title>
          <Typography.Paragraph type="secondary">
            The online Rockdev ledger is canonical. Mergin remains the offline field-sync satellite.
          </Typography.Paragraph>
        </div>
        <Space wrap>
          {merginUrl ? (
            <Button icon={<ExternalLink size={16} />} href={merginUrl} target="_blank" rel="noopener noreferrer">
              Open Mergin field project
            </Button>
          ) : (
            <Popover content={merginError ?? "The Mergin project URL is not configured for this build."}>
              <Button icon={<Info size={16} />} disabled>Field project unavailable</Button>
            </Popover>
          )}
          {page?.capabilities.canCreate ? (
            <Button
              type="primary"
              icon={<MapPinPlus size={17} />}
              onClick={() => {
                setCreateMutationId(crypto.randomUUID());
                setCreateOpen(true);
              }}
            >
              Propose location
            </Button>
          ) : null}
        </Space>
      </div>

      <Card className="rockdev-toolbar">
        <Input
          allowClear
          prefix={<Search size={17} />}
          aria-label="Search development locations"
          placeholder="Search location names"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setOffset(0);
          }}
        />
        <Select<RockdevSiteState>
          allowClear
          aria-label="Filter by development state"
          placeholder="All states"
          value={state ?? null}
          options={stateOptions}
          onChange={(value) => {
            setState(value);
            setOffset(0);
          }}
        />
        <Segmented<WorkspaceView>
          aria-label="Choose map or list view"
          value={view}
          onChange={setView}
          options={[
            { value: "MAP", label: "Map", icon: <MapIcon size={15} /> },
            { value: "HIERARCHY", label: "Hierarchy", icon: <ListTree size={15} /> },
          ]}
        />
        <Button
          aria-label="Refresh locations"
          icon={<RefreshCw size={16} />}
          loading={loading}
          onClick={() => setReloadVersion((current) => current + 1)}
        />
      </Card>

      {error ? <Alert className="rockdev-alert" type="error" showIcon message="Rockdev request failed" description={error} /> : null}
      {tileError && view === "MAP" ? (
        <Alert className="rockdev-alert" type="warning" showIcon message="Base map is unavailable" description={tileError} />
      ) : null}
      {createOpen ? (
        <Card className="create-location-card" title="Propose an unvisited potential location">
          <Typography.Paragraph type="secondary">
            Click the map to choose coordinates or enter longitude and latitude. New proposals always begin as unvisited potential locations.
          </Typography.Paragraph>
          <Form<CreateFields> form={createForm} layout="vertical" onFinish={() => void submitCreate()}>
            <div className="create-location-grid">
              <Form.Item name="name" label="Location name" rules={[{ required: true, max: 240, whitespace: true }]}>
                <Input autoFocus placeholder="Working location name" />
              </Form.Item>
              <Form.Item name="longitude" label="Longitude" rules={[{ required: true, type: "number", min: -180, max: 180 }]}>
                <InputNumber className="coordinate-input" precision={6} />
              </Form.Item>
              <Form.Item name="latitude" label="Latitude" rules={[{ required: true, type: "number", min: -90, max: 90 }]}>
                <InputNumber className="coordinate-input" precision={6} />
              </Form.Item>
            </div>
            <Space>
              <Button type="primary" htmlType="submit" loading={submitting}>Create proposal</Button>
              <Button onClick={() => {
                setCreateOpen(false);
                setCreateMutationId(undefined);
                createForm.resetFields();
              }}>Cancel</Button>
            </Space>
          </Form>
        </Card>
      ) : null}

      <div className="rockdev-content-grid">
        <section className="rockdev-results" aria-label="Development locations">
          {loading && !page ? <Skeleton active /> : null}
          {!loading && page?.sites.length === 0 ? <Empty description="No development locations match these filters." /> : null}
          {page && view === "MAP" ? (
            <>
              <SiteMap
                sites={page.sites}
                {...(selectedSiteId ? { selectedSiteId } : {})}
                {...(tileConfig ? { tileConfig } : {})}
                coordinatePicking={createOpen}
                onSelect={setSelectedSiteId}
                onCoordinatePick={(longitude, latitude) => {
                  createForm.setFieldsValue({
                    longitude: Number(longitude.toFixed(6)),
                    latitude: Number(latitude.toFixed(6)),
                  });
                }}
              />
              {tileConfig ? <Typography.Text className="map-attribution" type="secondary">{tileConfig.attribution}</Typography.Text> : null}
            </>
          ) : null}
          {page && view === "HIERARCHY" ? (
            <RockdevHierarchyView
              sites={page.sites}
              {...(selectedSiteId ? { selectedSiteId } : {})}
              onSelectSite={setSelectedSiteId}
            />
          ) : null}
          {page && page.total > 0 ? (
            <Pagination
              className="rockdev-pagination"
              current={Math.floor(offset / limit) + 1}
              pageSize={limit}
              total={page.total}
              showSizeChanger={false}
              showTotal={(total, range) => `${range[0]}–${range[1]} of ${total}`}
              onChange={(nextPage) => setOffset((nextPage - 1) * limit)}
            />
          ) : null}
        </section>

        <aside className="site-detail-panel" aria-label="Selected location details">
          {selectedSite ? (
            <Card title={selectedSite.name}>
              <Space direction="vertical" size="middle" className="site-detail-stack">
                <Space wrap><StateTag site={selectedSite} /><Tag>{selectedSite.source === "DIRECT" ? "Web entry" : "Mergin intake"}</Tag></Space>
                <Typography.Text>
                  {selectedSite.location.coordinates[1].toFixed(6)}, {selectedSite.location.coordinates[0].toFixed(6)}
                </Typography.Text>
                {!selectedSite.acceptsNewBoulderMedia ? (
                  <Alert type="warning" showIcon message="Busted locations cannot accept new boulders, photos, or topo work." />
                ) : null}
                {page?.capabilities.canTransition ? (
                  <Button type="primary" ghost icon={<Replace size={16} />} onClick={() => openTransition(selectedSite)}>
                    Change state
                  </Button>
                ) : null}
                <RockdevMediaPanel
                  siteId={selectedSite.id}
                  {...(drawpileClientOrigin ? { drawpileClientOrigin } : {})}
                  {...(drawpileConfigurationError ? { drawpileConfigurationError } : {})}
                />
                {page?.capabilities.canCurate ? (
                  <RockdevPromotionPanel
                    siteId={selectedSite.id}
                    {...(catalogReviewUrlTemplate ? { catalogReviewUrlTemplate } : {})}
                    {...(catalogReviewConfigurationError
                      ? { catalogReviewConfigurationError }
                      : {})}
                  />
                ) : null}
              </Space>
            </Card>
          ) : (
            <Card><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Select a pin or list item for details." /></Card>
          )}
        </aside>
      </div>

      <Modal
        title={transitionSiteRecord ? `Change state · ${transitionSiteRecord.name}` : "Change location state"}
        open={transitionSiteRecord !== undefined}
        okText="Apply transition"
        confirmLoading={submitting}
        onOk={() => void submitTransition()}
        onCancel={() => {
          setTransitionSiteRecord(undefined);
          setTransitionMutationId(undefined);
          transitionForm.resetFields();
        }}
        destroyOnHidden
      >
        <Form<TransitionFields> form={transitionForm} layout="vertical">
          <Form.Item name="state" label="New state" rules={[{ required: true }]}>
            <Select options={stateOptions.filter((option) => option.value !== transitionSiteRecord?.state)} />
          </Form.Item>
          {transitionState === "SCOUTED" ? (
            <Form.Item name="potential" label="Potential" rules={[{ required: true, type: "number", min: 1, max: 3 }]}>
              <Select options={[1, 2, 3].map((value) => ({ value, label: `${value} / 3` }))} />
            </Form.Item>
          ) : null}
          <Form.Item name="reason" label="Reason" rules={[{ required: true, max: 2000, whitespace: true }]}>
            <Input.TextArea rows={4} placeholder="Why is this state changing?" />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
