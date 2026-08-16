import type { CatalogSearchResult, CatalogTreeNode } from "@topomare/contracts";
import { apiRequest, AppShell, AuthGate } from "@topomare/web-ui";
import { Alert, Empty, Input, List, Segmented, Skeleton, Tag, Tree, Typography } from "antd";
import type { TreeDataNode } from "antd";
import { ListTree, Search } from "lucide-react";
import { useEffect, useState } from "react";

type View = "Browse" | "Search";

async function fetchTree(parentId?: string): Promise<CatalogTreeNode[]> {
  const params = parentId ? `?parentId=${encodeURIComponent(parentId)}` : "";
  const response = await apiRequest(`/v1/catalog/tree${params}`);
  if (!response.ok) throw new Error(`catalog tree failed (${response.status})`);
  return ((await response.json()) as { nodes: CatalogTreeNode[] }).nodes;
}

function toTreeNode(node: CatalogTreeNode): TreeDataNode {
  return {
    key: node.id,
    title: `${node.name} · ${node.placeKind.toLowerCase()}`,
    isLeaf: !node.hasChildren,
  };
}

function BrowseView() {
  const [nodes, setNodes] = useState<TreeDataNode[]>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    void fetchTree().then((result) => setNodes(result.map(toTreeNode))).catch((caught) => {
      setError(caught instanceof Error ? caught.message : "Tree failed");
    });
  }, []);

  const loadData = async (treeNode: TreeDataNode) => {
    const children = (await fetchTree(String(treeNode.key))).map(toTreeNode);
    const addChildren = (items: TreeDataNode[]): TreeDataNode[] =>
      items.map((item) =>
        item.key === treeNode.key
          ? { ...item, children }
          : { ...item, ...(item.children ? { children: addChildren(item.children) } : {}) },
      );
    setNodes((current) => addChildren(current ?? []));
  };

  if (error) return <Alert type="error" showIcon message="Could not load the catalog" description={error} />;
  if (!nodes) return <Skeleton active />;
  if (nodes.length === 0) return <Empty description="No climbing areas have been published yet." />;
  return <Tree showLine loadData={loadData} treeData={nodes} />;
}

function SearchView() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CatalogSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  const search = async (value: string) => {
    setQuery(value);
    setLoading(true);
    setError(undefined);
    try {
      const response = await apiRequest(`/v1/catalog/search?q=${encodeURIComponent(value)}`);
      if (!response.ok) throw new Error(`catalog search failed (${response.status})`);
      setResults(((await response.json()) as { results: CatalogSearchResult[] }).results);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Search failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Input.Search
        size="large"
        allowClear
        value={query}
        placeholder="Search areas, boulders and problems"
        enterButton="Search"
        onChange={(event) => setQuery(event.target.value)}
        onSearch={(value) => void search(value)}
      />
      {error ? <Alert style={{ marginTop: 20 }} type="error" showIcon message="Search failed" description={error} /> : null}
      <List
        style={{ marginTop: 20 }}
        loading={loading}
        dataSource={results}
        locale={{ emptyText: query ? "No matching climbing records." : "Enter a search term." }}
        renderItem={(result) => (
          <List.Item>
            <List.Item.Meta
              title={result.name}
              description={result.placeKind?.toLowerCase() ?? "problem"}
            />
            <Tag>{result.visibility.toLowerCase()}</Tag>
          </List.Item>
        )}
      />
    </>
  );
}

function Catalog({ userName }: { userName: string }) {
  const [view, setView] = useState<View>("Browse");
  return (
    <AppShell title="Climbing Catalog" subtitle="Canonical Topo Maré climbing information" userName={userName}>
      <div className="catalog-heading">
        <div>
          <Typography.Title level={2}>Explore</Typography.Title>
          <Typography.Paragraph type="secondary">
            Published areas, boulders, problems and topos.
          </Typography.Paragraph>
        </div>
        <Segmented<View>
          value={view}
          onChange={setView}
          options={[
            { value: "Browse", label: "Browse", icon: <ListTree size={16} /> },
            { value: "Search", label: "Search", icon: <Search size={16} /> },
          ]}
        />
      </div>
      <section className="catalog-panel">{view === "Browse" ? <BrowseView /> : <SearchView />}</section>
    </AppShell>
  );
}

export function App() {
  return <AuthGate>{(session) => <Catalog userName={session.user.displayName} />}</AuthGate>;
}
