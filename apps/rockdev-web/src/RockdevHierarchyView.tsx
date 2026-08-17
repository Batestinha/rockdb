import type { RockdevSiteRecord } from "@topomare/contracts";
import {
  Alert,
  Button,
  Collapse,
  Empty,
  Input,
  Select,
  Skeleton,
  Space,
  Tag,
  Tree,
  Typography,
} from "antd";
import type { TreeDataNode } from "antd";
import {
  ArrowDownAZ,
  ArrowUpAZ,
  FileImage,
  Layers3,
  Mountain,
  Search,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  arrangeBoulders,
  type RockdevHierarchyDirection,
  type RockdevHierarchyFilter,
  type RockdevHierarchySort,
} from "./hierarchy-model.js";
import { loadSiteMedia } from "./media-api.js";

function SiteContents({ siteId }: { siteId: string }) {
  const [media, setMedia] = useState<Awaited<ReturnType<typeof loadSiteMedia>>>();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<RockdevHierarchyFilter>("ALL");
  const [sort, setSort] = useState<RockdevHierarchySort>("NAME");
  const [direction, setDirection] = useState<RockdevHierarchyDirection>("ASC");
  const [error, setError] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    setMedia(undefined);
    setError(undefined);
    void loadSiteMedia(siteId, controller.signal)
      .then(setMedia)
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setError(caught instanceof Error ? caught.message : "Could not load hierarchy content");
        }
      });
    return () => controller.abort();
  }, [siteId]);

  const boulders = useMemo(
    () => arrangeBoulders(media?.boulders ?? [], { query, filter, sort, direction }),
    [direction, filter, media?.boulders, query, sort],
  );
  const tree = useMemo<TreeDataNode[]>(
    () =>
      boulders.map((boulder) => ({
        key: `boulder:${boulder.id}`,
        title: (
          <Space wrap>
            <Mountain size={16} />
            <Typography.Text strong>{boulder.name}</Typography.Text>
            <Tag>{boulder.source === "DIRECT" ? "Web" : "Mergin"}</Tag>
            <Tag>{boulder.photos.length} photos</Tag>
          </Space>
        ),
        children: boulder.photos
          .slice()
          .sort((left, right) => {
            const comparison = Date.parse(left.capturedAt) - Date.parse(right.capturedAt);
            return direction === "ASC" ? comparison : -comparison;
          })
          .map((photo) => ({
            key: `photo:${photo.id}`,
            title: (
              <Space wrap>
                <FileImage size={15} />
                <span>{new Date(photo.capturedAt).toLocaleString()}</span>
                <Tag>{photo.width} × {photo.height}</Tag>
                <Tag color={photo.frozen ? "purple" : "green"}>
                  {photo.frozen ? "Frozen" : "Available"}
                </Tag>
              </Space>
            ),
            children: photo.drawing?.lines
              .slice()
              .sort((left, right) => left.problemName.localeCompare(right.problemName))
              .map((line) => ({
                key: `line:${line.id}`,
                title: (
                  <Space wrap>
                    <Layers3 size={14} />
                    <span>{line.stableCode} · {line.problemName}</span>
                    <Tag>{line.label}</Tag>
                    {line.gradeValue ? <Tag color="blue">{line.gradeSystem} {line.gradeValue}</Tag> : null}
                    <Tag>{line.drawpileLayerId ? `Layer ${line.drawpileLayerId}` : "Provisioning"}</Tag>
                  </Space>
                ),
                isLeaf: true,
              })) ?? [],
          })),
      })),
    [boulders, direction],
  );

  if (error) return <Alert type="error" showIcon message="Could not load working hierarchy" description={error} />;
  if (!media) return <Skeleton active />;
  return (
    <Space direction="vertical" size="middle" className="site-detail-stack">
      <div className="hierarchy-local-toolbar">
        <Input
          allowClear
          prefix={<Search size={16} />}
          aria-label="Search within loaded Rockdev hierarchy"
          placeholder="Search boulders, photo digests, problems, grades, or lines"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Select<RockdevHierarchyFilter>
          aria-label="Filter Rockdev hierarchy content"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "ALL", label: "All content" },
            { value: "BOULDER", label: "Boulders" },
            { value: "PHOTO", label: "Photos" },
            { value: "LINE", label: "Drawing lines" },
          ]}
        />
        <Select<RockdevHierarchySort>
          aria-label="Sort Rockdev hierarchy"
          value={sort}
          onChange={setSort}
          options={[
            { value: "NAME", label: "Name" },
            { value: "NEWEST", label: "Newest photo" },
            { value: "CONTENT", label: "Content count" },
          ]}
        />
        <Button
          aria-label={direction === "ASC" ? "Sort descending" : "Sort ascending"}
          icon={direction === "ASC" ? <ArrowDownAZ size={16} /> : <ArrowUpAZ size={16} />}
          onClick={() => setDirection((current) => current === "ASC" ? "DESC" : "ASC")}
        />
      </div>
      {tree.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No working content matches this local filter." />
      ) : (
        <Tree showLine blockNode virtual height={560} treeData={tree} />
      )}
    </Space>
  );
}

export function RockdevHierarchyView({
  sites,
  selectedSiteId,
  onSelectSite,
}: {
  sites: RockdevSiteRecord[];
  selectedSiteId?: string;
  onSelectSite: (siteId: string) => void;
}) {
  if (sites.length === 0) {
    return <Empty description="No development locations match these filters." />;
  }
  return (
    <Collapse
      accordion
      items={sites.map((site) => ({
        key: site.id,
        label: (
          <Space wrap>
            <Typography.Text strong>{site.name}</Typography.Text>
            <Tag>{site.state.replaceAll("_", " ").toLocaleLowerCase()}</Tag>
            <Tag>{site.source === "DIRECT" ? "Web" : "Mergin"}</Tag>
          </Space>
        ),
        extra: (
          <Button
            type={selectedSiteId === site.id ? "primary" : "link"}
            size="small"
            onClick={(event) => {
              event.stopPropagation();
              onSelectSite(site.id);
            }}
          >
            {selectedSiteId === site.id ? "Selected" : "Open details"}
          </Button>
        ),
        children: <SiteContents siteId={site.id} />,
      }))}
      onChange={(key) => {
        const selected = Array.isArray(key) ? key[0] : key;
        if (selected) onSelectSite(String(selected));
      }}
    />
  );
}
