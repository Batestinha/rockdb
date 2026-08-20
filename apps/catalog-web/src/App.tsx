import type {
  CatalogReadEntityKind,
  CatalogSearchPage,
  CatalogSearchResult,
  CatalogSearchSort,
  CatalogSortDirection,
  CatalogTreeNode,
} from "@topomare/rockdb-contracts";
import { apiRequest, AppShell, AuthGate } from "@topomare/rockdb-web-ui";
import {
  Alert,
  Button,
  Empty,
  Input,
  List,
  Pagination,
  Segmented,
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
  CircleDot,
  FileCheck2,
  ImageIcon,
  ListTree,
  MapPin,
  Mountain,
  Search,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ProposalReview } from "./ProposalReview.js";

type View = "Browse" | "Search" | "Review";
type TreeSort = "NAME" | "KIND" | "UPDATED";

interface SearchScope {
  id: string;
  name: string;
}

interface CatalogTreeDataNode extends TreeDataNode {
  catalogNode: CatalogTreeNode;
  children?: CatalogTreeDataNode[];
}

const placeLabels: Record<NonNullable<CatalogTreeNode["placeKind"]>, string> = {
  REGION: "Region",
  AREA: "Area",
  CRAG: "Crag",
  SECTOR: "Sector",
  BOULDER: "Boulder",
};

function entityLabel(entity: Pick<CatalogTreeNode, "entityKind" | "placeKind">): string {
  if (entity.entityKind === "PROBLEM") return "Problem";
  if (entity.entityKind === "TOPO") return "Topo";
  return placeLabels[entity.placeKind ?? "AREA"];
}

async function fetchTree(input: {
  parentId?: string;
  sort: TreeSort;
  direction: CatalogSortDirection;
}): Promise<CatalogTreeNode[]> {
  const params = new URLSearchParams({ sort: input.sort, direction: input.direction });
  if (input.parentId) params.set("parentId", input.parentId);
  const response = await apiRequest(`/v1/catalog/tree?${params.toString()}`);
  if (!response.ok) throw new Error(`catalog tree failed (${response.status})`);
  return ((await response.json()) as { nodes: CatalogTreeNode[] }).nodes;
}

function toTreeNode(node: CatalogTreeNode): CatalogTreeDataNode {
  const grade = node.gradeSystem && node.gradeValue
    ? `${node.gradeSystem} ${node.gradeValue}`
    : node.gradeValue;
  return {
    key: node.id,
    catalogNode: node,
    title: (
      <span className="catalog-tree-title">
        {node.entityKind === "PROBLEM" ? <CircleDot size={15} /> : <MapPin size={15} />}
        <span>{node.name}</span>
        <Tag bordered={false}>{entityLabel(node)}</Tag>
        {grade ? <Tag color="blue">{grade}</Tag> : null}
      </span>
    ),
    isLeaf: node.childCount === 0,
  };
}

function BrowseView({ onSearchWithin }: { onSearchWithin: (scope: SearchScope) => void }) {
  const [nodes, setNodes] = useState<CatalogTreeDataNode[]>();
  const [selected, setSelected] = useState<CatalogTreeNode>();
  const [sort, setSort] = useState<TreeSort>("NAME");
  const [direction, setDirection] = useState<CatalogSortDirection>("ASC");
  const [error, setError] = useState<string>();

  useEffect(() => {
    setNodes(undefined);
    setSelected(undefined);
    setError(undefined);
    void fetchTree({ sort, direction })
      .then((result) => setNodes(result.map(toTreeNode)))
      .catch((caught) => setError(caught instanceof Error ? caught.message : "Tree failed"));
  }, [direction, sort]);

  const loadData = async (treeNode: CatalogTreeDataNode) => {
    const children = (await fetchTree({
      parentId: treeNode.catalogNode.id,
      sort,
      direction,
    })).map(toTreeNode);
    const addChildren = (items: CatalogTreeDataNode[]): CatalogTreeDataNode[] =>
      items.map((item) =>
        item.key === treeNode.key
          ? { ...item, children }
          : { ...item, ...(item.children ? { children: addChildren(item.children) } : {}) },
      );
    setNodes((current) => addChildren(current ?? []));
  };

  if (error) {
    return <Alert type="error" showIcon message="Could not load the catalog" description={error} />;
  }
  if (!nodes) return <Skeleton active />;
  if (nodes.length === 0) return <Empty description="No climbing areas have been published yet." />;
  return (
    <>
      <div className="catalog-toolbar">
        <Space wrap>
          <Typography.Text type="secondary">Sort hierarchy</Typography.Text>
          <Select<TreeSort>
            aria-label="Sort hierarchy"
            value={sort}
            onChange={setSort}
            options={[
              { value: "NAME", label: "Name" },
              { value: "KIND", label: "Content type" },
              { value: "UPDATED", label: "Recently updated" },
            ]}
          />
          <Button
            aria-label={direction === "ASC" ? "Sort descending" : "Sort ascending"}
            icon={direction === "ASC" ? <ArrowDownAZ size={17} /> : <ArrowUpAZ size={17} />}
            onClick={() => setDirection((current) => current === "ASC" ? "DESC" : "ASC")}
          >
            {direction === "ASC" ? "Ascending" : "Descending"}
          </Button>
        </Space>
        {selected?.entityKind === "PLACE" ? (
          <Button type="primary" ghost onClick={() => onSearchWithin(selected)}>
            Search within {selected.name}
          </Button>
        ) : null}
      </div>
      <Tree<CatalogTreeDataNode>
        showLine
        blockNode
        loadData={loadData}
        treeData={nodes}
        onSelect={(_keys, info) => setSelected(info.node.catalogNode)}
      />
    </>
  );
}

function resultPath(result: CatalogSearchResult): string {
  return result.ancestors.map((ancestor) => ancestor.name).join(" / ");
}

function SearchView({ scope, onClearScope }: {
  scope?: SearchScope;
  onClearScope: () => void;
}) {
  const [query, setQuery] = useState("");
  const [entityKind, setEntityKind] = useState<CatalogReadEntityKind>();
  const [placeKind, setPlaceKind] = useState<CatalogSearchResult["placeKind"]>();
  const [gradeSystem, setGradeSystem] = useState("");
  const [sort, setSort] = useState<CatalogSearchSort>("NAME");
  const [direction, setDirection] = useState<CatalogSortDirection>("ASC");
  const [limit, setLimit] = useState(25);
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<CatalogSearchPage>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({
        q: query,
        sort,
        direction,
        limit: String(limit),
        offset: String(offset),
      });
      if (entityKind) params.set("entityKind", entityKind);
      if (placeKind && entityKind !== "PROBLEM") params.set("placeKind", placeKind);
      if (gradeSystem.trim()) params.set("gradeSystem", gradeSystem.trim());
      if (scope) params.set("ancestorId", scope.id);
      setLoading(true);
      setError(undefined);
      void apiRequest(`/v1/catalog/search?${params.toString()}`, { signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error(`catalog search failed (${response.status})`);
          setPage((await response.json()) as CatalogSearchPage);
        })
        .catch((caught) => {
          if (!controller.signal.aborted) {
            setError(caught instanceof Error ? caught.message : "Search failed");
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
  }, [direction, entityKind, gradeSystem, limit, offset, placeKind, query, scope, sort]);

  const updateEntityKind = (value: CatalogReadEntityKind | undefined) => {
    setEntityKind(value);
    if (value !== "PLACE") setPlaceKind(undefined);
    setOffset(0);
  };

  return (
    <>
      <Input
        size="large"
        allowClear
        prefix={<Search size={18} />}
        value={query}
        placeholder="Search names, aliases, descriptions and grades"
        onChange={(event) => {
          const nextQuery = event.target.value;
          if (query.trim() === "" && nextQuery.trim() !== "" && sort === "NAME") {
            setSort("RELEVANCE");
            setDirection("DESC");
          } else if (nextQuery.trim() === "" && sort === "RELEVANCE") {
            setSort("NAME");
            setDirection("ASC");
          }
          setQuery(nextQuery);
          setOffset(0);
        }}
      />
      <div className="catalog-filter-grid">
        <Select<CatalogReadEntityKind>
          allowClear
          aria-label="Content type"
          placeholder="All content"
          value={entityKind ?? null}
          onChange={updateEntityKind}
          options={[
            { value: "PLACE", label: "Places" },
            { value: "PROBLEM", label: "Problems" },
            { value: "TOPO", label: "Topos" },
          ]}
        />
        <Select
          allowClear
          disabled={entityKind !== undefined && entityKind !== "PLACE"}
          aria-label="Place type"
          placeholder="All place types"
          value={placeKind}
          onChange={(value) => {
            setPlaceKind(value);
            setOffset(0);
          }}
          options={Object.entries(placeLabels).map(([value, label]) => ({ value, label }))}
        />
        <Input
          allowClear
          aria-label="Grade system"
          placeholder="Grade system"
          value={gradeSystem}
          onChange={(event) => {
            setGradeSystem(event.target.value);
            setOffset(0);
          }}
        />
        <Select<CatalogSearchSort>
          aria-label="Sort results"
          value={sort}
          onChange={(value) => {
            setSort(value);
            setOffset(0);
          }}
          options={[
            { value: "RELEVANCE", label: "Relevance" },
            { value: "NAME", label: "Name" },
            { value: "KIND", label: "Content type" },
            { value: "GRADE", label: "Grade" },
            { value: "UPDATED", label: "Last updated" },
          ]}
        />
        <Select<CatalogSortDirection>
          aria-label="Sort direction"
          value={direction}
          onChange={(value) => {
            setDirection(value);
            setOffset(0);
          }}
          options={[
            { value: "DESC", label: "Descending" },
            { value: "ASC", label: "Ascending" },
          ]}
        />
      </div>
      <div className="catalog-result-summary">
        <Typography.Text type="secondary">
          {page ? `${page.total.toLocaleString()} matching records` : "Searching…"}
        </Typography.Text>
        {scope ? (
          <Tag closable onClose={onClearScope} color="geekblue">
            Within {scope.name}
          </Tag>
        ) : null}
      </div>
      {error ? <Alert type="error" showIcon message="Search failed" description={error} /> : null}
      <List
        loading={loading}
        dataSource={page?.results ?? []}
        locale={{ emptyText: loading ? "Searching…" : "No matching climbing records." }}
        renderItem={(result) => {
          const path = resultPath(result);
          const grade = result.gradeSystem && result.gradeValue
            ? `${result.gradeSystem} ${result.gradeValue}`
            : result.gradeValue;
          return (
            <List.Item className="catalog-result">
              <List.Item.Meta
                avatar={result.entityKind === "PROBLEM"
                  ? <CircleDot className="catalog-result-icon" size={22} />
                  : result.entityKind === "TOPO"
                    ? <ImageIcon className="catalog-result-icon" size={22} />
                    : <MapPin className="catalog-result-icon" size={22} />}
                title={<Typography.Text strong>{result.name}</Typography.Text>}
                description={(
                  <Space direction="vertical" size={2}>
                    {path ? <Typography.Text type="secondary">{path}</Typography.Text> : null}
                    {result.summary ? <Typography.Text>{result.summary}</Typography.Text> : null}
                  </Space>
                )}
              />
              <Space wrap>
                <Tag>{entityLabel(result)}</Tag>
                {grade ? <Tag color="blue">{grade}</Tag> : null}
                {result.topoMedia ? (
                  <Tag color="purple">
                    {result.topoMedia.export.width}×{result.topoMedia.export.height} catalog media
                  </Tag>
                ) : null}
              </Space>
            </List.Item>
          );
        }}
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

function Catalog({ userName }: { userName: string }) {
  const proposalIdFromLocation = () => {
    const match = window.location.pathname.match(
      /^\/review\/proposals\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/?$/iu,
    );
    return match?.[1];
  };
  const [view, setView] = useState<View>(() =>
    window.location.pathname.startsWith("/review/proposals") ? "Review" : "Browse",
  );
  const [reviewProposalId, setReviewProposalId] = useState<string | undefined>(proposalIdFromLocation);
  const [scope, setScope] = useState<SearchScope>();
  const viewOptions = useMemo(() => [
    { value: "Browse" as const, label: "Browse", icon: <ListTree size={16} /> },
    { value: "Search" as const, label: "Search", icon: <Search size={16} /> },
    { value: "Review" as const, label: "Review proposals", icon: <FileCheck2 size={16} /> },
  ], []);

  useEffect(() => {
    const onPopState = () => {
      if (window.location.pathname.startsWith("/review/proposals")) {
        setView("Review");
        setReviewProposalId(proposalIdFromLocation());
      } else {
        setReviewProposalId(undefined);
        setView("Browse");
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const selectView = (nextView: View) => {
    setView(nextView);
    if (nextView === "Review") {
      setReviewProposalId(undefined);
      window.history.pushState({}, "", "/review/proposals");
    } else if (window.location.pathname.startsWith("/review/proposals")) {
      setReviewProposalId(undefined);
      window.history.pushState({}, "", "/");
    }
  };
  return (
    <AppShell title="Climbing Catalog" subtitle="Canonical Topo Maré climbing information" userName={userName}>
      <div className="catalog-heading">
        <div>
          <Typography.Title level={2}><Mountain size={24} /> Explore</Typography.Title>
          <Typography.Paragraph type="secondary">
            Browse the hierarchy or search published areas, boulders and problems.
          </Typography.Paragraph>
        </div>
        <Segmented<View> value={view} onChange={selectView} options={viewOptions} />
      </div>
      <section className="catalog-panel">
        {view === "Browse" ? (
          <BrowseView onSearchWithin={(nextScope) => {
            setScope(nextScope);
            setView("Search");
          }} />
        ) : view === "Search" ? (
          <SearchView
            {...(scope ? { scope } : {})}
            onClearScope={() => setScope(undefined)}
          />
        ) : (
          <ProposalReview
            {...(reviewProposalId ? { proposalId: reviewProposalId } : {})}
            onSelect={(proposalId) => {
              setReviewProposalId(proposalId);
              window.history.pushState({}, "", `/review/proposals/${proposalId}`);
            }}
            onBack={() => {
              setReviewProposalId(undefined);
              window.history.pushState({}, "", "/review/proposals");
            }}
          />
        )}
      </section>
    </AppShell>
  );
}

export function App() {
  return <AuthGate>{(session) => <Catalog userName={session.user.displayName} />}</AuthGate>;
}
