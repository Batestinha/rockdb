import { t } from "./i18n.js";
import { getPreferences } from "./workspace-preferences.js";
import { useWorkspacePreferences } from "./use-workspace-preferences.js";
import { CatalogSourcePresentationPageV2Schema, type CatalogSourcePresentationV2, type CatalogSourcePresentationChangeV2,
  type NormalizedSourceGeometry } from "@topomare/rockdb-contracts";
import { Alert, Button, Card, Descriptions, Empty, Input, List, Pagination, Select, Skeleton, Space, Switch, Table, Tag, Typography } from "antd";
import { FileImage, MapPin } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { catalogRequest } from "./catalog-request.js";
import { fetchSourceRaster } from "./source-raster.js";

const colours = ["#ffdf00", "#13e0fb", "#ff55b4", "#f9a13b", "#91ff80"];
const readableKind = { TOPO: "Source topo", ACCESS_MAP: "Source map", ACCESS_FEATURE: "Geographic feature", PLACE_CONTEXT: "Place observation" };
export function SourceGeometry({ geometry, width, height, colour, selected = false, lineStyle, label }: {
  geometry: NormalizedSourceGeometry; width: number; height: number; colour: string; selected?: boolean; lineStyle?: "SOLID" | "DASHED" | "DOTTED"; label?: string;
}) {
  useWorkspacePreferences();
  const points = geometry.type === "Point" ? [geometry.coordinates] : geometry.type === "LineString" ? geometry.coordinates : geometry.coordinates[0]!;
  const first = points[0]!;
  const paths = geometry.type === "Point" ? [] : geometry.type === "LineString" ? [geometry.coordinates] : geometry.coordinates;
  return <g stroke={colour} fill="none" strokeWidth={selected ? 5 : 3}
    strokeDasharray={lineStyle === "DOTTED" ? "1 6" : lineStyle === "DASHED" ? "8 5" : undefined}
    strokeLinecap={lineStyle === "DOTTED" ? "round" : undefined}>
    {geometry.type === "Point" ? <circle cx={first[0] * width} cy={first[1] * height} r={selected ? 10 : 7} vectorEffect="non-scaling-stroke" />
      : paths.map((path, index) => <polyline key={index} points={path.map(point => `${point[0] * width},${point[1] * height}`).join(" ")}
        fill={geometry.type === "Polygon" ? `${colour}22` : "none"} vectorEffect="non-scaling-stroke" />)}
    {label ? <text x={first[0] * width + 8} y={first[1] * height - 8} fill={colour} stroke="#111" strokeWidth="2"
      paintOrder="stroke" fontSize={Math.max(width / 55, 12)}>{label}</text> : null}
  </g>;
}
function RasterPresentation({ change, rasterUrl }: { change: Extract<CatalogSourcePresentationChangeV2, { entityKind: "TOPO" | "ACCESS_MAP" }>; rasterUrl?: string }) {
  useWorkspacePreferences();
  const [selected, setSelected] = useState<string>(), [overlay, setOverlay] = useState(true);
  const [imageError, setImageError] = useState<string>(), [imageUrl, setImageUrl] = useState<string>();
  const [visible, setVisible] = useState(false), [retry, setRetry] = useState(0);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!container.current) return;
    const observer = new IntersectionObserver(entries => setVisible(entries.some(entry => entry.isIntersecting)), { rootMargin: "300px" });
    observer.observe(container.current); return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setImageUrl(undefined); setImageError(undefined);
    if (!visible || !rasterUrl) return;
    const controller = new AbortController(); let url: string | undefined; let cancelled = false;
    const timer = window.setTimeout(() => controller.abort(new Error("Image request timed out; retry this image.")), 60_000);
    void fetchSourceRaster(rasterUrl, change.raster, controller.signal).then(blob => {
      if (!controller.signal.aborted) { url = URL.createObjectURL(blob); setImageUrl(url); }
    }).catch(error => { if (!cancelled) setImageError(error instanceof Error ? error.message : "Verified source image is unavailable."); }).finally(() => window.clearTimeout(timer));
    return () => { cancelled = true; controller.abort(); window.clearTimeout(timer); if (url) URL.revokeObjectURL(url); };
  }, [visible, rasterUrl, change.raster.sha256, retry]);
  const items = change.entityKind === "TOPO" ? change.lines.map(line => ({ id: line.featureId, label: line.label, geometry: line.geometry,
    caption: `Accepted Catalog target ${line.target.catalogEntityId} · v${line.target.catalogVersion}`, lineStyle: "SOLID" as const, arrows: [] as [number, number][] }))
    : change.items.map(item => ({ id: item.featureId, label: item.label, geometry: item.geometry,
      caption: `${item.featureKind.toLowerCase().replaceAll("_", " ")} · ${item.meaning === "CONFIRMED" ? "meaning confirmed" : "depicted in source"}`,
      lineStyle: item.lineStyle, arrows: item.arrows ?? [] }));
  const { width, height } = change.raster;
  return <Space direction="vertical" size="middle" style={{ width: "100%" }}>
    {change.entityKind === "ACCESS_MAP" ? <Alert showIcon type={change.geography.state === "image_only" ? "info" : "success"}
      message={change.geography.state === "image_only" ? t("Image-only source map") : t("Independently verified geographic alignment")}
      description={change.geography.state === "image_only" ? t("Features describe positions in this image. Geographic coordinates have not been accepted.")
        : t("WGS84 longitude/latitude · uncertainty {0} m · independent checks within 10 m.", change.geography.alignment.uncertaintyMeters.toFixed(2))} /> : null}
    <Space><Switch checked={overlay} onChange={setOverlay} /> <Typography.Text>{t("Show reviewed features")}</Typography.Text></Space>
    <div ref={container} style={{ minHeight: 160, aspectRatio: `${width}/${height}`, maxHeight: "70vh" }}>
    {!rasterUrl ? <Alert type="info" message={t("Prepare source evidence to load the verified image.")} /> : imageError
      ? <Alert type="error" message={imageError} action={<Button onClick={() => setRetry(value => value + 1)}>{t("Retry image")}</Button>} />
      : !imageUrl ? <Skeleton.Image active /> : <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={change.name} style={{ width: "100%", maxHeight: "70vh", background: "#20252a" }}>
        <image href={imageUrl} width={width} height={height} onError={() => setImageError("The verified source image could not be decoded.")} />
        {overlay ? items.map((item, index) => <g key={item.id} onClick={() => setSelected(item.id)}>
          <title>{item.label}: {item.caption}</title>
          <SourceGeometry geometry={item.geometry} width={width} height={height} colour={colours[index % colours.length]!}
            selected={selected === item.id} {...(item.lineStyle ? { lineStyle: item.lineStyle } : {})} label={item.label} />
          {item.arrows.map((point, arrowIndex) => <circle key={arrowIndex} cx={point[0] * width} cy={point[1] * height} r={5}
            fill={colours[index % colours.length]}><title>{t("Arrow position depicted by the source")}</title></circle>)}
        </g>) : null}
      </svg>}</div>
    <List size="small" dataSource={items} renderItem={(item, index) => <List.Item actions={[
      <Button key="select" type={selected === item.id ? "primary" : "default"} onClick={() => { setSelected(item.id); setOverlay(true); }}>{t("Highlight")}</Button>
    ]}><List.Item.Meta title={<Space><Tag color={colours[index % colours.length]!}>{item.label}</Tag></Space>} description={item.caption} /></List.Item>} />
    {change.entityKind === "ACCESS_MAP" && change.connections.length ? <Typography.Paragraph type="secondary">
      {t("Source connections:")}{" "}{change.connections.map(link => `${change.items.find(item => item.featureId === link.fromFeatureId)?.label} → ${change.items.find(item => item.featureId === link.toFeatureId)?.label}`).join("; ")}
    </Typography.Paragraph> : null}
  </Space>;
}
function PlaceObservation({ change }: { change: Extract<CatalogSourcePresentationChangeV2, { entityKind: "PLACE_CONTEXT" }> }) {
  useWorkspacePreferences();
  const observation = change.observation;
  return <Space direction="vertical" size="middle" style={{ width: "100%" }}>
    <Typography.Paragraph><Typography.Text strong>{t("Source wording:")}{" "}</Typography.Text>{observation.sourceWording}</Typography.Paragraph>
    {observation.kind === "ATTRIBUTE" ? <Descriptions size="small" column={1}>
      <Descriptions.Item label={observation.label}>{observation.value === null ? t("Unknown") : typeof observation.value === "boolean" ? observation.value ? t("Yes") : t("No") : observation.value} {observation.unit ?? ""}</Descriptions.Item>
      {observation.startingPoint ? <Descriptions.Item label={t("Starting point")}>{observation.startingPoint.catalogEntityId} · v{observation.startingPoint.catalogVersion}</Descriptions.Item> : null}
      {observation.approach ? <Descriptions.Item label={t("Approach")}>{observation.approach.catalogEntityId} · v{observation.approach.catalogVersion}</Descriptions.Item> : null}
      {observation.uncertainty ? <Descriptions.Item label={t("Uncertainty")}>{observation.uncertainty}</Descriptions.Item> : null}
    </Descriptions> : observation.kind === "RATING" ? <>
      <Typography.Title level={4}>{observation.criterion}: {observation.value} / {observation.scaleMaximum} {observation.unit ?? ""}</Typography.Title>
      <Tag>{t("Subjective source rating")}</Tag><Typography.Text>{observation.declaredScale} · {observation.direction === "HIGHER_MORE" ? t("Higher means more") : observation.direction === "LOWER_MORE" ? t("Lower means more") : t("Unordered categories")}</Typography.Text>
    </> : <>
      <Typography.Title level={4}>{observation.title}</Typography.Title><Typography.Text>{observation.scope}</Typography.Text>
      <Typography.Text type="secondary">{observation.categoryAxis} / {observation.valueAxis} ({observation.unit}){observation.gradeSystem ? ` · ${observation.gradeSystem}` : ""}</Typography.Text>
      <Table size="small" pagination={false} rowKey="category" dataSource={observation.values} columns={[
        { title: observation.categoryAxis, dataIndex: "category" }, { title: `${observation.valueAxis} (${observation.unit})`, dataIndex: "value" },
        { title: t("Evidence"), render: (_: unknown, row: typeof observation.values[number]) => row.basis === "EXPLICIT" ? "Explicit source value" : `Estimated ±${row.uncertainty} ${observation.unit}` }
      ]} />
      {observation.reportedTotal === undefined ? null : <Typography.Text>{t("Source total:")}{" "}{observation.reportedTotal} {observation.unit}</Typography.Text>}
    </>}
    {observation.safetyTopic !== "NONE" ? <Alert type="warning" showIcon message={t("Access or hazard observation")} description={t("This source interpretation was explicitly acknowledged by its reviewer. Check current local conditions before use.")} /> : null}
    <Typography.Text type="secondary">{t("Source work")}{" "}{observation.sourceWorkId}{observation.editionAssertionId ? t(" · edition {0}", observation.editionAssertionId) : ""}</Typography.Text>
  </Space>;
}
export function SourceChangePresentation({ change, rasterUrl }: { change: CatalogSourcePresentationChangeV2; rasterUrl?: string }) {
  useWorkspacePreferences();
  if (change.entityKind === "TOPO" || change.entityKind === "ACCESS_MAP") return <RasterPresentation change={change} {...(rasterUrl ? { rasterUrl } : {})} />;
  if (change.entityKind === "PLACE_CONTEXT") return <PlaceObservation change={change} />;
  const points = change.geometry.type === "Point" ? [change.geometry.coordinates] : change.geometry.type === "LineString" ? change.geometry.coordinates : change.geometry.coordinates.flat();
  const minLon = Math.min(...points.map(point => point[0])), maxLon = Math.max(...points.map(point => point[0]));
  const minLat = Math.min(...points.map(point => point[1])), maxLat = Math.max(...points.map(point => point[1]));
  const normalize = (point: [number, number]): [number, number] => [0.1 + 0.8 * (point[0] - minLon) / (maxLon - minLon || 1), 0.9 - 0.8 * (point[1] - minLat) / (maxLat - minLat || 1)];
  const normalized: NormalizedSourceGeometry = change.geometry.type === "Polygon" ? { type: "Polygon", coordinates: change.geometry.coordinates.map(ring => ring.map(normalize)) }
    : change.geometry.type === "LineString" ? { type: "LineString", coordinates: change.geometry.coordinates.map(normalize) }
    : { type: "Point", coordinates: normalize(change.geometry.coordinates) };
  return <Space direction="vertical" style={{ width: "100%" }}>
    <Alert showIcon type="success" message={t("{0} · geographic uncertainty {1} m", change.featureKind.toLowerCase().replaceAll("_", " "), change.uncertaintyMeters)}
      description={change.origin.kind === "MAP" ? t("Coordinates come from a reviewed map transform with independent check points.") : t("Explicit WGS84 source coordinates have an independent verification.")} />
    {points.length > 1 ? <svg viewBox="0 0 600 250" role="img" aria-label={t("{0} geographic outline", change.name)} style={{ width: "100%", maxHeight: 250, background: "#eef3f7" }}>
      <SourceGeometry geometry={normalized} width={600} height={250} colour="#1762a5" />
      <text x="12" y="20">{t("North ↑ · WGS84 geometry")}</text>
    </svg> : null}
    <Typography.Text>Longitude {minLon.toFixed(6)}{minLon === maxLon ? "" : `…${maxLon.toFixed(6)}`} · latitude {minLat.toFixed(6)}{minLat === maxLat ? "" : `…${maxLat.toFixed(6)}`}</Typography.Text>
    <Typography.Link href={`https://www.openstreetmap.org/?mlat=${(minLat + maxLat) / 2}&mlon=${(minLon + maxLon) / 2}#map=17/${(minLat + maxLat) / 2}/${(minLon + maxLon) / 2}`} target="_blank" rel="noopener noreferrer">{t("Open this location on OpenStreetMap")}</Typography.Link>
  </Space>;
}
export function SourceEvidenceView({ placeId }: { placeId?: string }) {
  useWorkspacePreferences();
  const [query, setQuery] = useState(""), [kind, setKind] = useState<CatalogSourcePresentationChangeV2["entityKind"]>();
  const [offset, setOffset] = useState(0), [page, setPage] = useState<{ items: CatalogSourcePresentationV2[]; total: number }>();
  const [error, setError] = useState<string>(), [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); setPage(undefined); setError(undefined);
    const timeout = window.setTimeout(() => {
      const params = new URLSearchParams({ q: query, limit: "10", offset: String(offset) });
      if (kind) params.set("entityKind", kind); if (placeId) params.set("placeId", placeId);
      void catalogRequest(`/v2/catalog/source-evidence?${params}`, { signal: controller.signal }).then(value => {
        if (!controller.signal.aborted) setPage(CatalogSourcePresentationPageV2Schema.parse(value));
      }).catch(caught => { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Could not load source evidence"); });
    }, 200);
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [query, kind, offset, placeId, refresh]);
  return <Space direction="vertical" size="large" style={{ width: "100%" }}>
    <Space wrap><Input.Search aria-label={t("Find source evidence")} placeholder={t("Find a topo, map or place observation")} value={query}
      onChange={event => { setQuery(event.target.value); setOffset(0); }} />
      <Select allowClear placeholder={t("All source evidence")} value={kind} onChange={value => { setKind(value); setOffset(0); }}
        options={Object.entries(readableKind).map(([value, label]) => ({ value, label }))} style={{ minWidth: 180 }} /></Space>
    {error ? <Alert type="error" showIcon message={t("Source evidence unavailable")} description={error} action={<Button onClick={() => setRefresh(value => value + 1)}>{t("Retry")}</Button>} />
      : !page ? <Skeleton active /> : !page.items.length ? <Empty description={t("No reviewed source evidence has been published here.")} /> : <>
        {page.items.map(item => <Card key={item.id} title={<Space>{item.change.entityKind === "ACCESS_FEATURE" ? <MapPin size={18} /> : <FileImage size={18} />}{item.change.name}</Space>}
          extra={<Space><Tag>{t("Members")}</Tag><Tag>{readableKind[item.change.entityKind]}</Tag><Tag>v{item.version}</Tag></Space>}>
          <SourceChangePresentation change={item.change} {...(item.media ? { rasterUrl: `/v2/catalog/source-evidence/${item.id}/raster` } : {})} />
          <Typography.Paragraph type="secondary">{item.change.review.sourceDocumentIds.length} {t("contributing source documents ·")}{" "}{item.change.review.citationIds.length} {t("citations · published")}{" "}{new Date(item.publishedAt).toLocaleDateString()}</Typography.Paragraph>
        </Card>)}
        <Pagination current={offset / 10 + 1} pageSize={10} total={page.total} showSizeChanger={false} onChange={value => setOffset((value - 1) * 10)} />
      </>}
  </Space>;
}
