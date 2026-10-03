import { WorkspacePreferences } from "./WorkspacePreferences.js";
import { t } from "./i18n.js";
import { getPreferences } from "./workspace-preferences.js";
import { useWorkspacePreferences } from "./use-workspace-preferences.js";
import { CatalogSearchPageSchema, CatalogTreePageSchema } from "@topomare/rockdb-contracts";
import type {
  CatalogReadEntityKind,
  CatalogSearchPage,
  CatalogSearchResult,
  CatalogSearchSort,
  CatalogSortDirection,
  CatalogTreeNode,
  CatalogTreePage,
  CharacteristicFilter,
  CharacteristicKey,
  CharacteristicStars,
} from "@topomare/rockdb-contracts";
import { AppShell, AuthGate } from "@topomare/rockdb-web-ui";
import {
  Alert,
  Button,
  Descriptions,
  Empty,
  Input,
  InputNumber,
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
import { useEffect, useMemo, useRef, useState } from "react";
import { catalogRequest } from "./catalog-request.js";
import {SectorApproaches} from './SectorApproaches.js';
import { ProposalReview } from "./ProposalReview.js";
import {CharacteristicTags} from "./Characteristics.js";
import { SourceEvidenceView } from "./SourceEvidence.js";

type View = "Browse" | "Search" | "Sources" | "Review";
type TreeSort = "NAME" | "KIND" | "UPDATED";

interface SearchScope {
  id: string;
  name: string;
}

interface CatalogTreeDataNode extends TreeDataNode {
  catalogNode: CatalogTreeNode;
  pageOffset?: number;
  children?: CatalogTreeDataNode[];
}

const placeLabels: Record<NonNullable<CatalogTreeNode["placeKind"]>, string> = {
  REGION: "Region",
  AREA: "Area",
  CRAG: "Crag",
  SECTOR: "Sector",
  WALL: "Wall",
  BOULDER: "Boulder",
};

function entityLabel(entity: Pick<CatalogTreeNode, "entityKind" | "placeKind">): string {
  if (entity.entityKind === "PROBLEM") return t("Problem");
  if (entity.entityKind === "ROUTE") return t("Route");
  if (entity.entityKind === "PITCH") return t("Pitch");
  if (entity.entityKind === "TOPO") return t("Topo");
  if (entity.entityKind === "ACCESS_FEATURE") return t("Access feature");
  if (entity.entityKind === "ACCESS_MAP") return t("Access map");
  if (entity.entityKind === "PLACE_CONTEXT") return t("Place context");
  return t(placeLabels[entity.placeKind ?? "AREA"]);
}

async function fetchTree(input: {
  parentId?: string;
  sort: TreeSort;
  direction: CatalogSortDirection;
  offset: number;
  signal: AbortSignal;
}): Promise<CatalogTreePage> {
  const params = new URLSearchParams({ sort: input.sort, direction: input.direction, limit: "100", offset: String(input.offset) });
  if (input.parentId) params.set("parentId", input.parentId);
  const page = CatalogTreePageSchema.parse(await catalogRequest(`/v3/catalog/tree?${params}`, { signal: input.signal }));
  if (page.parentId !== (input.parentId ?? null) || page.limit !== 100 || page.offset !== input.offset) {
    throw new Error("Catalog returned a different hierarchy page");
  }
  return page;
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
  useWorkspacePreferences();
  const [nodes, setNodes] = useState<CatalogTreeDataNode[]>();
  const [selected, setSelected] = useState<CatalogTreeNode>();
  const [sort, setSort] = useState<TreeSort>("NAME");
  const [direction, setDirection] = useState<CatalogSortDirection>("ASC");
  const [error, setError] = useState<string>();
  const [rootPage, setRootPage] = useState<CatalogTreePage>();
  const [loadingRoot, setLoadingRoot] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const generation = useRef<AbortController | null>(null);
  const pending = useRef(new Set<string>());

  const loadPage = async (parent: CatalogTreeNode | undefined, offset: number) => {
    const controller = generation.current;
    const key = `${parent?.id ?? "root"}:${offset}`;
    if (!controller || controller.signal.aborted || pending.current.has(key)) return;
    pending.current.add(key);
    if (!parent) setLoadingRoot(true);
    try {
      const page = await fetchTree({ ...(parent ? { parentId: parent.id } : {}), sort, direction, offset, signal: controller.signal });
      if (controller.signal.aborted) return;
      const append = (current: CatalogTreeDataNode[]): CatalogTreeDataNode[] => {
        const byId = new Map(current.filter(item => item.pageOffset === undefined).map(item => [item.key, item]));
        for (const node of page.nodes) {
          const previous = byId.get(node.id);
          byId.set(node.id, { ...toTreeNode(node), ...(previous?.children ? { children: previous.children } : {}) });
        }
        const items = [...byId.values()];
        const nextOffset = page.offset + page.nodes.length;
        if (parent && page.nodes.length > 0 && nextOffset < page.total) {
          items.push({ key: `page:${parent.id}:${nextOffset}`, catalogNode: parent, pageOffset: nextOffset,
            selectable: false, isLeaf: true,
            title: <Button type="link" onClick={(event) => {
              event.stopPropagation();
              void loadPage(parent, nextOffset).catch(() => undefined);
            }}>{t("Load more under")}{" "}{parent.name}</Button> });
        }
        return items;
      };
      if (parent) {
        const update = (items: CatalogTreeDataNode[]): CatalogTreeDataNode[] => items.map(item =>
          item.key === parent.id ? { ...item, children: append(offset === 0 ? [] : item.children ?? []) }
            : { ...item, ...(item.children ? { children: update(item.children) } : {}) });
        setNodes(current => update(current ?? []));
      } else {
        setNodes(current => append(offset === 0 ? [] : current ?? []));
        setRootPage(page);
      }
      setError(undefined);
    } catch (caught) {
      if (!controller.signal.aborted) {
        setError(caught instanceof Error ? caught.message : "Tree failed");
        throw caught;
      }
    } finally {
      if (generation.current === controller) {
        pending.current.delete(key);
        if (!parent) setLoadingRoot(false);
      }
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    generation.current = controller;
    pending.current.clear();
    setNodes(undefined);
    setRootPage(undefined);
    setSelected(undefined);
    setError(undefined);
    void loadPage(undefined, 0).catch(() => undefined);
    return () => controller.abort();
  }, [direction, sort, refresh]);

  if (!nodes) return error ? <Alert type="error" showIcon message={t("Could not load the catalog")} description={error}
    action={<Button onClick={() => setRefresh(value => value + 1)}>{t("Retry")}</Button>} /> : <Skeleton active />;
  const nextRootOffset = rootPage ? rootPage.offset + rootPage.nodes.length : 0;
  return (
    <>
      <div className="catalog-toolbar">
        <Space wrap>
          <Typography.Text type="secondary">{t("Sort hierarchy")}</Typography.Text>
          <Select<TreeSort> aria-label={t("Sort hierarchy")} value={sort} onChange={setSort} options={[
            { value: "NAME", label: t("Name") }, { value: "KIND", label: t("Content type") }, { value: "UPDATED", label: t("Recently updated") },
          ]} />
          <Button aria-label={direction === "ASC" ? t("Sort descending") : t("Sort ascending")}
            icon={direction === "ASC" ? <ArrowDownAZ size={17} /> : <ArrowUpAZ size={17} />}
            onClick={() => setDirection(current => current === "ASC" ? "DESC" : "ASC")}>
            {direction === "ASC" ? t("Ascending") : t("Descending")}
          </Button>
          <Button onClick={() => setRefresh(value => value + 1)}>{t("Refresh")}</Button>
        </Space>
        {selected && ["PLACE", "ROUTE"].includes(selected.entityKind) ? (
          <Button type="primary" ghost onClick={() => onSearchWithin(selected)}>{t("Search within")}{" "}{selected.name}</Button>
        ) : null}
      </div>
      {error ? <Alert type="error" showIcon message={t("Could not load this page")} description={error} /> : null}
      {nodes.length === 0 ? <Empty description={t("No climbing areas have been published yet.")} /> : (
        <Tree<CatalogTreeDataNode> key={`${sort}:${direction}:${refresh}`} showLine blockNode
          loadData={node => loadPage(node.catalogNode, 0)} treeData={nodes}
          onSelect={(_keys, info) => { if (info.node.pageOffset === undefined) setSelected(info.node.catalogNode); }} />
      )}
      {rootPage && rootPage.nodes.length > 0 && nextRootOffset < rootPage.total ? (
        <Button loading={loadingRoot} onClick={() => { void loadPage(undefined, nextRootOffset).catch(() => undefined); }}>{t("Load more places")}</Button>
      ) : null}
      {selected?.entityKind === "PLACE" ? <section><Typography.Title level={3}>{t("Source evidence around")}{" "}{selected.name}</Typography.Title>
        <SourceEvidenceView key={selected.id} placeId={selected.id} /></section> : null}
      {selected?.entityKind === "PROBLEM" ? <section>
        <Typography.Title level={3}>{selected.name}</Typography.Title>
        <CharacteristicTags values={selected.characteristics}/>
      </section> : null}
      {selected?.entityKind==='PLACE'&&selected.placeKind==='SECTOR'?<SectorApproaches key={selected.id} sectorId={selected.id}/>:null}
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
  useWorkspacePreferences();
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
  const [characteristicKeys,setCharacteristicKeys]=useState<CharacteristicKey[]>([]);
  const [acceptedStars,setAcceptedStars]=useState<CharacteristicStars[]>([]);
  const [minimumHighballHeight,setMinimumHighballHeight]=useState<number>();
  const [usableTideHeight,setUsableTideHeight]=useState<number>();
  const characteristicFilters=useMemo<CharacteristicFilter[]>(()=>characteristicKeys.map(key=>{
    if(key==="HIGHBALL")return {key,...(minimumHighballHeight?{minimumKnownHeightMetres:minimumHighballHeight}:{})};
    if(key==="TIDE_DEPENDENT")return {key,...(usableTideHeight!==undefined?{usableAtHeightMetres:usableTideHeight}:{})};
    return {key,...(acceptedStars.length?{acceptedStars}:{})};
  }),[acceptedStars,characteristicKeys,minimumHighballHeight,usableTideHeight, getPreferences().language]);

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
      if (placeKind && (!entityKind || entityKind === "PLACE")) params.set("placeKind", placeKind);
      if (gradeSystem.trim()) params.set("gradeSystem", gradeSystem.trim());
      if (scope) params.set("ancestorId", scope.id);
      if(characteristicFilters.length)params.set("characteristics",JSON.stringify(characteristicFilters));
      setLoading(true);
      setError(undefined);
      void catalogRequest(`/v3/catalog/search?${params}`, { signal: controller.signal })
        .then((body) => {
          const next = CatalogSearchPageSchema.parse(body);
          if (next.limit !== limit || next.offset !== offset) throw new Error("Catalog returned a different search page");
          if (!controller.signal.aborted) setPage(next);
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
  }, [characteristicFilters,direction, entityKind, gradeSystem, limit, offset, placeKind, query, scope, sort]);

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
        placeholder={t("Search names, aliases, descriptions and grades")}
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
          aria-label={t("Content type")}
          placeholder={t("All content")}
          value={entityKind ?? null}
          onChange={updateEntityKind}
          options={[
            { value: "PLACE", label: t("Places") },
            { value: "PROBLEM", label: t("Problems") },
            { value: "ROUTE", label: t("Routes") },
            { value: "PITCH", label: t("Pitches") },
            { value: "TOPO", label: "Topos" },
            { value: "ACCESS_FEATURE", label: t("Access features") },
            { value: "ACCESS_MAP", label: t("Access maps") },
            { value: "PLACE_CONTEXT", label: t("Place context") },
          ]}
        />
        <Select
          allowClear
          disabled={entityKind !== undefined && entityKind !== "PLACE"}
          aria-label={t("Place type")}
          placeholder={t("All place types")}
          value={placeKind}
          onChange={(value) => {
            setPlaceKind(value);
            setOffset(0);
          }}
          options={Object.entries(placeLabels).map(([value, label]) => ({ value, label: t(label) }))}
        />
        <Input
          allowClear
          aria-label={t("Grade system")}
          placeholder={t("Grade system")}
          value={gradeSystem}
          onChange={(event) => {
            setGradeSystem(event.target.value);
            setOffset(0);
          }}
        />
        <Select<CharacteristicKey[]>
          mode="multiple"
          allowClear
          aria-label={t("Required characteristics")}
          placeholder={t("Characteristic presence")}
          value={characteristicKeys}
          onChange={value=>{setCharacteristicKeys(value);setOffset(0);}}
          options={[
            {value:"LANDING",label:t("Landing")},{value:"HIGHBALL",label:"Highball"},
            {value:"TIDE_DEPENDENT",label:t("Tide dependent")},{value:"APPROACH_DISTANCE",label:t("Approach distance")},
            {value:"APPROACH_STEEPNESS",label:t("Approach steepness")},{value:"APPROACH_SAFETY",label:t("Approach safety")},
          ]}
        />
        <Select<CharacteristicStars[]>
          mode="multiple"
          allowClear
          aria-label={t("Accepted characteristic stars")}
          placeholder={t("Any stars")}
          value={acceptedStars}
          onChange={value=>{setAcceptedStars(value);setOffset(0);}}
          options={[{value:3,label:t("★★★ · 3 of 3")},{value:2,label:t("★★ · 2 of 3")},
            {value:1,label:t("★ · 1 of 3")}]}
        />
        <InputNumber<number>
          aria-label={t("Minimum known highball height in metres")}
          placeholder={t("Min highball m")}
          min={0.01} max={100} step={0.1}
          value={minimumHighballHeight??null}
          onChange={value=>{setMinimumHighballHeight(value??undefined);setOffset(0);}}
          disabled={!characteristicKeys.includes("HIGHBALL")}
        />
        <InputNumber<number>
          aria-label={t("Usable tide height in metres")}
          placeholder={t("Usable tide m")}
          min={0} max={20} step={0.1}
          value={usableTideHeight??null}
          onChange={value=>{setUsableTideHeight(value??undefined);setOffset(0);}}
          disabled={!characteristicKeys.includes("TIDE_DEPENDENT")}
        />
        <Select<CatalogSearchSort>
          aria-label={t("Sort results")}
          value={sort}
          onChange={(value) => {
            setSort(value);
            setOffset(0);
          }}
          options={[
            { value: "RELEVANCE", label: t("Relevance") },
            { value: "NAME", label: t("Name") },
            { value: "KIND", label: t("Content type") },
            { value: "GRADE", label: t("Grade") },
            { value: "UPDATED", label: t("Last updated") },
          ]}
        />
        <Select<CatalogSortDirection>
          aria-label={t("Sort direction")}
          value={direction}
          onChange={(value) => {
            setDirection(value);
            setOffset(0);
          }}
          options={[
            { value: "DESC", label: t("Descending") },
            { value: "ASC", label: t("Ascending") },
          ]}
        />
      </div>
      <div className="catalog-result-summary">
        <Typography.Text type="secondary">
          {page ? t("{0} matching records", page.total.toLocaleString()) : t("Searching…")}
        </Typography.Text>
        {scope ? (
          <Tag closable onClose={onClearScope} color="geekblue">
            {t("Within")}{" "}{scope.name}
          </Tag>
        ) : null}
      </div>
      {error ? <Alert type="error" showIcon message={t("Search failed")} description={error} /> : null}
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
                    {result.characteristics.length>0?<CharacteristicTags values={result.characteristics}/>:null}
                  </Space>
                )}
              />
              <Space wrap>
                <Tag>{entityLabel(result)}</Tag>
                {result.routeType ? <Tag>{result.routeType === "MULTIPITCH" ? t("Multipitch") : t("Sport")}</Tag> : null}
                {result.lengthMetres ? <Tag>{result.lengthMetres} m</Tag> : null}
                {grade ? <Tag color="blue">{grade}</Tag> : null}
                {result.sourceMedia ? <Tag color="purple">{result.sourceMedia.width}×{result.sourceMedia.height} {t("source raster")}</Tag> : null}
                {result.sourceUncertaintyMeters !== undefined ? <Tag>±{result.sourceUncertaintyMeters} m</Tag> : null}
                {result.topoMedia ? (
                  <Tag color="purple">
                    {result.topoMedia.export.width}×{result.topoMedia.export.height} {t("catalog media")}{" "}</Tag>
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
  useWorkspacePreferences();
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
    { value: "Browse" as const, label: t("Browse"), icon: <ListTree size={16} /> },
    { value: "Search" as const, label: t("Search"), icon: <Search size={16} /> },
    { value: "Sources" as const, label: t("Source evidence"), icon: <ImageIcon size={16} /> },
    { value: "Review" as const, label: t("Review proposals"), icon: <FileCheck2 size={16} /> },
  ], [getPreferences().language]);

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
    <AppShell title={t("Climbing Catalog")} subtitle={t("Canonical Topo Maré climbing information")} userName={userName} headerActions={<WorkspacePreferences />}>
      <div className="catalog-heading">
        <div>
          <Typography.Title level={2}><Mountain size={24} /> {t("Explore")}</Typography.Title>
          <Typography.Paragraph type="secondary">
            {t("Browse the hierarchy or search published areas, boulders and problems.")}{" "}</Typography.Paragraph>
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
        ) : view === "Sources" ? <SourceEvidenceView /> : (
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
  useWorkspacePreferences();
  return <AuthGate>{(session) => <Catalog userName={session.user.displayName} />}</AuthGate>;
}
