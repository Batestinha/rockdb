import * as React from "react";
import { Accordion as BaseAccordion } from "@base-ui/react/accordion";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { Upload as UploadIcon } from "lucide-react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronRight as Caret, Check } from "../icons.js";
import { cn } from "../lib/cn.js";
import { Empty, Skeleton } from "./feedback.js";

/* Card ---------------------------------------------------------------------------------------- */

export interface CardProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  title?: React.ReactNode | undefined;
  extra?: React.ReactNode | undefined;
  size?: "small" | "default" | undefined;
  hoverable?: boolean | undefined;
  loading?: boolean | undefined;
  variant?: "outlined" | "borderless" | "filled" | undefined;
  actions?: React.ReactNode[] | undefined;
  cover?: React.ReactNode | undefined;
  bodyStyle?: React.CSSProperties | undefined;
}

export function Card({ title, extra, size, hoverable, loading, variant, actions, cover, bodyStyle, className, children, ...rest }: CardProps) {
  const small = size === "small";

  const outlined = variant === "outlined";
  return (
    <div
      data-ui="card"
      data-row-hover={Boolean(rest.onClick || hoverable) || undefined}
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-lg text-window-fg",
        outlined ? "border border-divider bg-window-bg" : variant === "filled" ? "bg-popover-bg" : "bg-card-bg",
        hoverable && "ui-state cursor-pointer",
        className,
      )}
      {...rest}
    >
      {cover}
      {title || extra ? (
        <div className={cn("flex min-h-12 items-center gap-3", small ? "px-3 pt-3" : "px-4 pt-4")}>
          {title ? <div data-ui="card-title" className={cn("min-w-0 flex-1", small ? "text-row-heading font-medium" : "text-heading font-medium")}>{title}</div> : <span className="flex-1" />}
          {extra ? <div className="flex shrink-0 items-center gap-2">{extra}</div> : null}
        </div>
      ) : null}
      <div data-ui="card-body" className={cn("min-w-0 flex-1", small ? "p-3" : "p-4")} style={bodyStyle}>
        {loading ? <Skeleton /> : children}
      </div>
      {actions?.length ? <div className="flex items-center justify-end gap-2 px-4 pb-3">{actions}</div> : null}
    </div>
  );
}

/* List ---------------------------------------------------------------------------------------- */

export interface RecordListProps<T> extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  records?: readonly T[] | undefined;
  renderRow?: ((item: T, index: number) => React.ReactNode) | undefined;
  size?: "small" | "default" | "large" | undefined;
  loading?: boolean | undefined;
  header?: React.ReactNode | undefined;
  footer?: React.ReactNode | undefined;
  boxed?: boolean | undefined;
  emptyMessage?: React.ReactNode;
  getRowKey?: string | ((item: T) => React.Key) | undefined;
  pager?: RowPager | undefined;
}
const ListContext = React.createContext<{ size: "small" | "default" | "large"; segmented: boolean }>({ size: "default", segmented: false });

export function RecordList<T>({ records = [], renderRow, size = "default", loading, header, footer, boxed, emptyMessage, getRowKey, pager, className, children, ...rest }: RecordListProps<T>) {
  const { visible, controls } = useRowPage(records, pager);
  const keyOf = (item: T, index: number): React.Key =>
    typeof getRowKey === "function" ? getRowKey(item) : getRowKey ? String((item as Record<string, unknown>)[getRowKey]) : index;
  return (

    <ListContext.Provider value={{ size, segmented: Boolean(boxed) }}>
      <div data-ui="list" className={cn("min-w-0", className)} {...rest}>
        {header ? <div className="px-1 pb-2 text-row-heading font-medium">{header}</div> : null}
        {loading ? <Skeleton className="px-4" /> : visible.length === 0 && !children ? (
          <Empty compact description={emptyMessage ?? "No data"} />
        ) : (
          <ul role="list" className={cn("m-0 list-none p-0", boxed && "adw-boxed flex flex-col")}>
            {visible.map((item, index) => <React.Fragment key={keyOf(item, index)}>{renderRow?.(item, index)}</React.Fragment>)}
            {children}
          </ul>
        )}
        {footer ? <div className="px-4 py-2">{footer}</div> : null}
        {controls && <div className="flex justify-end px-2 py-2">{controls}</div>}
      </div>
    </ListContext.Provider>
  );
}
export interface ListItemProps extends Omit<React.LiHTMLAttributes<HTMLLIElement>, "title"> { actions?: React.ReactNode[] | undefined; extra?: React.ReactNode | undefined }
function ListItem({ actions, extra, className, children, ...rest }: ListItemProps) {
  const { size, segmented } = React.useContext(ListContext);
  return (
    <li
      data-ui="list-item"
      className={cn(
        "flex min-w-0 items-center gap-4",
        size === "small" ? "min-h-12 px-3 py-1" : size === "large" ? "min-h-18 px-6 py-3" : "min-h-14 px-4 py-2",
        segmented && "bg-card-bg first:rounded-t-lg last:rounded-b-lg",
        "max-sm:flex-wrap",
        className,
      )}
      {...rest}
    >
      <div className="flex min-w-0 flex-1 items-center gap-4">{children}</div>
      {extra ? <div className="shrink-0">{extra}</div> : null}
      {actions?.length ? <ul className="m-0 flex shrink-0 list-none flex-wrap items-center gap-1 p-0">{actions.map((a, i) => <li key={i}>{a}</li>)}</ul> : null}
    </li>
  );
}
function ListItemMeta({ avatar, title, description, className, ...rest }: Omit<React.HTMLAttributes<HTMLDivElement>, "title"> & { avatar?: React.ReactNode; title?: React.ReactNode; description?: React.ReactNode }) {
  return (
    <div data-ui="list-item-meta" className={cn("flex min-w-0 flex-1 items-start gap-4", className)} {...rest}>
      {avatar ? <div className="shrink-0">{avatar}</div> : null}
      <div className="min-w-0 flex-1">
        {title ? <div className="text-row-text text-window-fg">{title}</div> : null}
        {description ? <div className="text-body text-dim-fg">{description}</div> : null}
      </div>
    </div>
  );
}
export { ListItem as ListRow, ListItemMeta as ListRowContent };

/* Descriptions -------------------------------------------------------------------------------- */

export interface DescriptionsItemType { key?: React.Key | undefined; label?: React.ReactNode; children?: React.ReactNode; span?: number | undefined }
export interface DescriptionsProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  items?: DescriptionsItemType[] | undefined;
  column?: number | Partial<Record<"xs" | "sm" | "md" | "lg" | "xl" | "xxl", number>> | undefined;
  size?: "small" | "middle" | "default" | undefined;
  bordered?: boolean | undefined;
  title?: React.ReactNode | undefined;
  layout?: "horizontal" | "vertical" | undefined;
  extra?: React.ReactNode | undefined;
}
function DescriptionsItem(_: DescriptionsItemType & { className?: string | undefined }) { return null; }
/** Label/value pairs as a responsive grid; one column on phones. */
function DescriptionsRoot({ items, column = 3, size, bordered, title, layout = "horizontal", extra, className, children, ...rest }: DescriptionsProps) {
  const entries: DescriptionsItemType[] = items ?? React.Children.toArray(children).filter(React.isValidElement).map((child, index) => {
    const props = (child as React.ReactElement<DescriptionsItemType>).props;
    return { key: child.key ?? index, label: props.label, children: props.children, span: props.span };
  });
  const cols = typeof column === "number" ? column : column.lg ?? column.md ?? 3;
  void layout; void size;
  return (
    <div data-ui="descriptions" className={cn("min-w-0", className)} {...rest}>
      {title || extra ? <div className="mb-3 flex items-center gap-2"><div className="flex-1 text-heading font-medium">{title}</div>{extra}</div> : null}
      {/* USER 12-14: facts, not a table. Each is a label over its value; as many columns as fit (at most `column`),
          one on phones. `bordered` puts them on a tonal tile instead of drawing cell lines. */}
      <dl
        className={cn("m-0 grid gap-x-8 gap-y-4", bordered && "rounded-lg bg-popover-bg p-4")}
        style={{ gridTemplateColumns: `repeat(auto-fill, minmax(max(11rem, calc((100% - ${(cols - 1) * 2}rem) / ${cols})), 1fr))` }}
      >
        {entries.map((entry, index) => (
          <div
            key={entry.key ?? index}
            className="flex min-w-0 flex-col gap-0.5"
            style={(entry.span ?? 1) > 1 ? { gridColumn: `span ${Math.min(entry.span ?? 1, cols)} / span ${Math.min(entry.span ?? 1, cols)}` } : undefined}
          >
            <dt data-ui="descriptions-label" className="text-caption text-dim-fg">{entry.label}</dt>
            <dd className="m-0 min-w-0 break-words text-row-text text-window-fg">{entry.children}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
export { DescriptionsRoot as Descriptions, DescriptionsItem as DescriptionItem };

interface AccordionSection {
  key: React.Key;
  label?: React.ReactNode;
  children?: React.ReactNode;
  extra?: React.ReactNode;
  className?: string | undefined;
}

export interface AccordionProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "onChange" | "defaultValue"> {
  sections: readonly (AccordionSection | null | undefined | false)[];
  value?: React.Key | React.Key[] | undefined;
  defaultValue?: React.Key | React.Key[] | undefined;
  onValueChange?: ((keys: string[]) => void) | undefined;
  single?: boolean | undefined;
  flat?: boolean | undefined;
  size?: "small" | "middle" | "large" | undefined;
}

const asKeys = (keys: React.Key | React.Key[] | undefined): string[] | undefined =>
  keys === undefined ? undefined : (Array.isArray(keys) ? keys : [keys]).map(String);

export function Accordion({ sections, value, defaultValue, onValueChange, single, flat, size, className, ...rest }: AccordionProps) {
  const small = size === "small";
  return (
    <BaseAccordion.Root<string> data-ui="collapse" className={cn("min-w-0", !flat && "adw-boxed flex flex-col", className)} {...rest}
      multiple={!single} value={asKeys(value)} defaultValue={asKeys(defaultValue)} onValueChange={onValueChange}>
      {sections.filter((section): section is AccordionSection => !!section).map((section) => (
        <BaseAccordion.Item key={section.key} value={String(section.key)} data-ui="collapse-item"
          className={cn(!flat && "bg-card-bg first:rounded-t-lg last:rounded-b-lg", section.className)}>
          <div className={cn("flex items-center gap-2", small ? "min-h-10 px-3" : "min-h-12 px-4", flat && "px-0")}>
            <BaseAccordion.Header className="m-0 min-w-0 flex-1">
              <BaseAccordion.Trigger data-ui="collapse-header"
                className="ui-state group -mx-2 flex min-h-10 w-full min-w-0 items-center gap-2 rounded-sm px-2 text-start text-row-heading font-medium text-window-fg disabled:opacity-38 pointer-coarse:min-h-12">
                <ChevronDown aria-hidden className="size-[18px] shrink-0 -rotate-90 text-dim-fg group-data-[panel-open]:rotate-0" />
                <span className="min-w-0 flex-1">{section.label}</span>
              </BaseAccordion.Trigger>
            </BaseAccordion.Header>
            {section.extra && <div className="shrink-0">{section.extra}</div>}
          </div>
          <BaseAccordion.Panel data-ui="collapse-panel" className={cn(small ? "px-3 pb-3" : "px-4 pb-4", flat && "px-0")}>
            {section.children}
          </BaseAccordion.Panel>
        </BaseAccordion.Item>
      ))}
    </BaseAccordion.Root>
  );
}

interface TabView {
  key: string;
  label?: React.ReactNode;
  children?: React.ReactNode;
  disabled?: boolean | undefined;
  icon?: React.ReactNode;
}

export interface ViewTabsProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "onChange" | "defaultValue"> {
  views: readonly (TabView | null | undefined | false)[];
  value?: string | undefined;
  defaultValue?: string | undefined;
  onValueChange?: ((key: string) => void) | undefined;
  size?: "small" | "middle" | "large" | undefined;
  orientation?: "horizontal" | "vertical" | undefined;
}

export function ViewTabs({ views, value, defaultValue, onValueChange, size, orientation = "horizontal", className, ...rest }: ViewTabsProps) {
  const tabs = views.filter((tab): tab is TabView => !!tab);
  const vertical = orientation === "vertical";
  return <BaseTabs.Root data-ui="tabs" orientation={orientation} value={value}
    defaultValue={defaultValue ?? tabs.find(tab => !tab.disabled)?.key ?? null}
    onValueChange={(key) => { if (typeof key === "string") onValueChange?.(key); }}
    className={cn("flex min-w-0", vertical ? "flex-row gap-4 max-sm:flex-col" : "flex-col", className)} {...rest}>
    <BaseTabs.List className={cn("flex min-w-0 overflow-x-auto", vertical ? "flex-col border-e border-divider max-sm:flex-row max-sm:border-e-0 max-sm:border-b" : "border-b border-divider")}>
      {tabs.map((tab) => <BaseTabs.Tab key={tab.key} value={tab.key} disabled={tab.disabled} data-ui="tab"
        className={cn(
          "ui-state relative inline-flex shrink-0 items-center gap-2 whitespace-nowrap px-4 text-row-heading font-medium text-dim-fg data-[active]:text-accent disabled:opacity-38 [&_svg]:size-[18px]",
          size === "small" ? "h-10" : size === "large" ? "h-14" : "h-12",
          vertical ? "justify-start rounded-s-sm max-sm:rounded-none data-[active]:after:absolute data-[active]:after:inset-y-2 data-[active]:after:end-0 data-[active]:after:w-0.5 data-[active]:after:bg-accent max-sm:data-[active]:after:inset-x-2 max-sm:data-[active]:after:inset-y-auto max-sm:data-[active]:after:bottom-0 max-sm:data-[active]:after:h-0.5 max-sm:data-[active]:after:w-auto"
            : "data-[active]:after:absolute data-[active]:after:inset-x-4 data-[active]:after:bottom-0 data-[active]:after:h-[3px] data-[active]:after:rounded-t-full data-[active]:after:bg-accent",
        )}>
        {tab.icon}{tab.label}
      </BaseTabs.Tab>)}
    </BaseTabs.List>
    <div className="min-w-0 flex-1 pt-4">
      {tabs.map((tab) => <BaseTabs.Panel key={tab.key} value={tab.key} data-ui="tab-panel">{tab.children}</BaseTabs.Panel>)}
    </div>
  </BaseTabs.Root>;
}

/* Pagination ---------------------------------------------------------------------------------- */

export interface PagerProps extends Omit<React.HTMLAttributes<HTMLElement>, "onChange"> {
  page?: number | undefined;
  defaultPage?: number | undefined;
  pageSize?: number | undefined;
  total?: number | undefined;
  onPageChange?: ((page: number, pageSize: number) => void) | undefined;
  pageSizes?: Array<number | string> | undefined;
  renderSummary?: ((total: number, range: [number, number]) => React.ReactNode) | undefined;
  compact?: boolean | undefined;
  disabled?: boolean | undefined;
}
export function Pager({ page: current, defaultPage = 1, pageSize = 10, total = 0, onPageChange, pageSizes, renderSummary, compact, disabled, className, ...rest }: PagerProps) {
  const [inner, setInner] = React.useState(defaultPage);
  const page = current ?? inner;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const go = (p: number, s = pageSize) => { const next = Math.max(1, Math.min(Math.max(1, Math.ceil(total / s)), p)); if (current === undefined) setInner(next); onPageChange?.(next, s); };
  const range: [number, number] = [total === 0 ? 0 : (page - 1) * pageSize + 1, Math.min(total, page * pageSize)];
  const shortcuts = [...new Set([1, page - 1, page, page + 1, pages])].filter(number => number >= 1 && number <= pages);
  const numbers = shortcuts.flatMap((number, index): Array<number | "…"> =>
    index && number - shortcuts[index - 1]! > 1 ? ["…", number] : [number]);
  const btn = "ui-state inline-flex h-8 min-w-8 items-center justify-center rounded-full px-2 text-control disabled:opacity-38 pointer-coarse:min-h-11 pointer-coarse:min-w-11";
  return (
    <nav data-ui="pagination" aria-label="Pagination" className={cn("flex flex-wrap items-center gap-1 text-body", className)} {...rest}>
      {renderSummary ? <span className="me-2 text-dim-fg">{renderSummary(total, range)}</span> : null}
      <button type="button" aria-label="Previous page" className={btn} disabled={disabled || page <= 1} onClick={() => go(page - 1)}><ChevronLeft aria-hidden className="size-[18px]" /></button>
      {compact ? <span className="px-2">{page} / {pages}</span> : numbers.map((n, i) => n === "…" ? <span key={`e${i}`} className="px-1 text-dim-fg">…</span> : (
        <button key={n} type="button" aria-current={n === page ? "page" : undefined} disabled={disabled}
          className={cn(btn, n === page && "bg-accent-tint text-accent-ink")} onClick={() => go(n)}>{n}</button>
      ))}
      <button type="button" data-ui="pagination-next" aria-label="Next page" className={btn} disabled={disabled || page >= pages} onClick={() => go(page + 1)}><ChevronRight aria-hidden className="size-[18px]" /></button>
      {pageSizes?.length ? (
        <select aria-label="Page size" className="ms-2 h-8 rounded-xs border border-frame bg-transparent px-2 text-body text-window-fg" value={pageSize} disabled={disabled}
          onChange={(e) => go(1, Number(e.target.value))}>
          {pageSizes.map((s) => <option key={String(s)} value={Number(s)}>{s} / page</option>)}
        </select>
      ) : null}
    </nav>
  );
}

type RowPager = Pick<PagerProps, "page" | "pageSize" | "total" | "onPageChange" | "renderSummary" | "pageSizes" | "compact">;

function useRowPage<T>(records: readonly T[], pager?: RowPager) {
  const [page, setPage] = React.useState(1);
  const [size, setSize] = React.useState<number>();
  const pageSize = size ?? pager?.pageSize ?? 10;
  const total = pager?.total ?? records.length;
  const current = Math.max(1, Math.min(pager?.page ?? page, Math.ceil(total / pageSize)));
  const visible = pager && pager.total === undefined
    ? records.slice((current - 1) * pageSize, current * pageSize)
    : records;
  const controls = pager && (total > pageSize || Boolean(pager.pageSizes?.length)) ? (
    <Pager {...pager} page={current} pageSize={pageSize} total={total}
      onPageChange={(nextPage, nextSize) => {
        setPage(nextPage);
        if (!pager.onPageChange && pager.total === undefined) setSize(nextSize);
        pager.onPageChange?.(nextPage, nextSize);
      }} />
  ) : null;
  return { visible, controls };
}

/* Table --------------------------------------------------------------------------------------- */

export interface DataColumn<T> {
  key?: React.Key | undefined;
  title?: React.ReactNode;
  field?: string | number | ReadonlyArray<string | number> | undefined;
  render?: ((value: any, record: T, index: number) => React.ReactNode) | undefined;
  width?: number | string | undefined;
  align?: "left" | "right" | "center" | undefined;
  ellipsis?: boolean | undefined;
  className?: string | undefined;
  compare?: boolean | ((a: T, b: T) => number) | undefined;
  initialSort?: "ascend" | "descend" | undefined;
}
export type DataColumns<T = any> = Array<DataColumn<T>>;
export interface DataTableProps<T> extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  columns?: DataColumns<T> | undefined;
  records?: readonly T[] | undefined;
  getRowKey?: string | ((record: T) => React.Key) | undefined;
  pager?: RowPager | undefined;
  size?: "small" | "middle" | "large" | undefined;
  loading?: boolean | undefined;
  minTableWidth?: number | string | undefined;
  emptyMessage?: React.ReactNode;
  rowProps?: ((record: T, index?: number) => React.HTMLAttributes<HTMLTableRowElement>) | undefined;
  rowClassName?: string | ((record: T, index: number) => string) | undefined;
}
const valueAt = (record: unknown, index: DataColumn<unknown>["field"]) => {
  if (index === undefined) return undefined;
  const path = Array.isArray(index) ? index : [index];
  return path.reduce<unknown>((cur, k) => (cur === null || cur === undefined ? undefined : (cur as Record<string | number, unknown>)[k as string]), record);
};
/** Plain data table for narrow, predictable data; scrolls horizontally inside its own box on small screens. */
export function DataTable<T>({ columns = [], records = [], getRowKey = "key", pager, size = "middle", loading, minTableWidth, emptyMessage, rowProps: getRowProps, rowClassName, className, ...rest }: DataTableProps<T>) {
  const [sort, setSort] = React.useState<{ index: number; order: "ascend" | "descend" } | null>(() => {
    const i = columns.findIndex((c) => c.initialSort);
    return i >= 0 ? { index: i, order: columns[i]!.initialSort! } : null;
  });
  const cols = columns;
  const keyOf = (record: T, index: number): React.Key => (typeof getRowKey === "function" ? getRowKey(record) : ((record as Record<string, unknown>)[getRowKey] as React.Key) ?? index);
  const ordered = [...records];
  if (sort) {
    const col = cols[sort.index];
    const compare = col?.compare;
    if (compare) {
      const cmp = typeof compare === "function" ? compare : (a: T, b: T) => String(valueAt(a, col.field)).localeCompare(String(valueAt(b, col.field)), undefined, { numeric: true });
      ordered.sort((a, b) => (sort.order === "ascend" ? cmp(a, b) : -cmp(a, b)));
    }
  }
  const { visible: rows, controls } = useRowPage(ordered, pager);
  const cell = size === "small" ? "px-3 py-2" : size === "large" ? "px-4 py-4" : "px-4 py-3";
  return (
    <div data-ui="table" className={cn("min-w-0", className)} {...rest}>
      <div className="min-w-0 overflow-x-auto rounded-md border border-divider">
        <table className="w-full border-collapse text-body" style={{ minWidth: minTableWidth }}>
          <thead className="sticky top-0 bg-card-bg">
            <tr>
              {cols.map((col, index) => {
                const sortable = !!col.compare;
                const active = sort?.index === index;
                return (
                  <th key={String(col.key ?? col.field ?? index)} scope="col" style={{ width: col.width, textAlign: col.align ?? "left" }}
                    aria-sort={active ? (sort!.order === "ascend" ? "ascending" : "descending") : undefined}
                    className={cn(cell, "border-b border-divider text-control font-medium text-dim-fg", col.className)}>
                    {sortable ? (
                      <button type="button" className="inline-flex items-center gap-1" onClick={() => setSort(active && sort!.order === "descend" ? null : { index, order: active ? "descend" : "ascend" })}>
                        {col.title}
                        <ChevronDown aria-hidden className={cn("size-4", !active && "opacity-40", active && sort!.order === "ascend" && "rotate-180")} />
                      </button>
                    ) : col.title}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={Math.max(1, cols.length)} className="p-4"><Skeleton title={false} /></td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={Math.max(1, cols.length)}><Empty compact description={emptyMessage ?? "No data"} /></td></tr>
            ) : rows.map((record, index) => {
              const key = keyOf(record, index);
              const rowProps = getRowProps?.(record, index) ?? {};
              return (
                <tr {...rowProps} key={key}
                  className={cn("border-b border-divider last:border-b-0 hover:bg-hover", typeof rowClassName === "function" ? rowClassName(record, index) : rowClassName, rowProps.className)}>
                    {cols.map((col, ci) => {
                      const value = valueAt(record, col.field);
                      const content = col.render ? col.render(value, record, index) : (value as React.ReactNode);
                      return (
                        <td key={String(col.key ?? col.field ?? ci)} style={{ textAlign: col.align ?? "left" }}
                          className={cn(cell, "align-top text-window-fg", col.ellipsis && "max-w-0 truncate", col.className)}>
                          {content}
                        </td>
                      );
                    })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {controls && <div className="flex justify-end pt-2">{controls}</div>}
    </div>
  );
}

/* Steps & Timeline ---------------------------------------------------------------------------- */

export interface StepItem { title?: React.ReactNode; description?: React.ReactNode; status?: "wait" | "process" | "finish" | "error" | undefined; icon?: React.ReactNode | undefined; disabled?: boolean | undefined; subTitle?: React.ReactNode }
export interface StepsProps extends Omit<React.HTMLAttributes<HTMLOListElement>, "onChange"> {
  items?: StepItem[] | undefined;
  current?: number | undefined;
  status?: "wait" | "process" | "finish" | "error" | undefined;
  direction?: "horizontal" | "vertical" | undefined;
  size?: "small" | "default" | undefined;
  onChange?: ((current: number) => void) | undefined;
}
export function Steps({ items = [], current = 0, status = "process", direction = "horizontal", size, onChange, className, ...rest }: StepsProps) {
  return (
    <ol data-ui="steps" className={cn("m-0 flex list-none gap-4 p-0", direction === "vertical" ? "flex-col" : "flex-row flex-wrap max-sm:flex-col", className)} {...rest}>
      {items.map((step, index) => {
        const state = step.status ?? (index < current ? "finish" : index === current ? status : "wait");
        const dot = cn("inline-flex size-6 shrink-0 items-center justify-center rounded-full text-caption font-medium",
          state === "finish" && "bg-accent-tint text-accent-ink", state === "process" && "bg-accent text-accent-fg",
          state === "error" && "bg-error text-accent-fg", state === "wait" && "border border-frame text-dim-fg");
        const body = (
          <>
            <span className={dot}>{step.icon ?? (state === "finish" ? <Check aria-hidden className="size-4" /> : index + 1)}</span>
            <span className="min-w-0">
              <span className={cn("block text-row-heading", state === "wait" ? "text-dim-fg" : "text-window-fg", size === "small" && "text-control")}>{step.title}{step.subTitle ? <span className="ms-2 text-dim-fg">{step.subTitle}</span> : null}</span>
              {step.description ? <span className="block text-body-small text-dim-fg">{step.description}</span> : null}
            </span>
          </>
        );
        return (
          <li key={index} aria-current={index === current ? "step" : undefined} className={cn("flex min-w-0 items-start gap-2", direction === "horizontal" && "flex-1")}>
            {onChange && !step.disabled ? <button type="button" className="flex items-start gap-2 text-start" onClick={() => onChange(index)}>{body}</button> : body}
          </li>
        );
      })}
    </ol>
  );
}

export interface TimelineItem { key?: React.Key | undefined; children?: React.ReactNode; label?: React.ReactNode; color?: string | undefined; dot?: React.ReactNode | undefined }
export function Timeline({ items = [], className, ...rest }: Omit<React.HTMLAttributes<HTMLOListElement>, "children"> & { items?: TimelineItem[] | undefined }) {
  return (
    <ol data-ui="timeline" className={cn("m-0 list-none p-0", className)} {...rest}>
      {items.map((item, index) => (
        <li key={item.key ?? index} className="relative flex gap-3 pb-4 last:pb-0">
          <span className="relative flex w-3 shrink-0 justify-center">
            {index < items.length - 1 ? <span aria-hidden className="absolute top-4 bottom-[-4px] w-px bg-divider" /> : null}
            {item.dot ?? <span aria-hidden className="mt-1.5 size-2.5 rounded-full border-2" style={{ borderColor: item.color && !item.color.startsWith("#") ? `var(--ui-${item.color === "green" ? "success" : item.color === "red" ? "error" : item.color === "gray" ? "outline" : "primary"})` : item.color ?? "var(--ui-accent)" }} />}
          </span>
          <div className="min-w-0 flex-1 text-body">{item.label ? <div className="text-caption text-dim-fg">{item.label}</div> : null}{item.children}</div>
        </li>
      ))}
    </ol>
  );
}

/* Image --------------------------------------------------------------------------------------- */

export interface ImageProps extends React.ImgHTMLAttributes<HTMLImageElement> { preview?: boolean | object | undefined; fallback?: string | undefined }
function ImageRoot({ preview = true, fallback, className, onError, src, ...rest }: ImageProps) {
  const [failed, setFailed] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const shown = failed && fallback !== undefined ? fallback : src;
  if (failed && fallback === "") return null;
  return (
    <>
      <img data-ui="image" src={shown} className={cn("max-w-full", preview && "cursor-zoom-in", className)} onClick={() => preview && setOpen(true)}
        onError={(e) => { setFailed(true); onError?.(e); }} {...rest} />
      {open ? (
        <div role="dialog" aria-label="Image preview" className="fixed inset-0 z-[1100] flex items-center justify-center bg-[var(--ui-scrim)] p-4" onClick={() => setOpen(false)}
          onKeyDown={(e) => e.key === "Escape" && setOpen(false)} tabIndex={-1}>
          <img src={shown} alt={rest.alt ?? ""} className="max-h-full max-w-full object-contain" />
        </div>
      ) : null}
    </>
  );
}
export { ImageRoot as Image };

/* Tree ---------------------------------------------------------------------------------------- */

export interface TreeDataNode { key: React.Key; title?: React.ReactNode; children?: TreeDataNode[] | undefined; isLeaf?: boolean | undefined; disabled?: boolean | undefined; icon?: React.ReactNode | undefined; selectable?: boolean | undefined }
export interface TreeProps extends Omit<React.HTMLAttributes<HTMLUListElement>, "onSelect"> {
  treeData?: TreeDataNode[] | undefined;
  selectedKeys?: React.Key[] | undefined;
  expandedKeys?: React.Key[] | undefined;
  defaultExpandAll?: boolean | undefined;
  onSelect?: ((keys: React.Key[], info: { node: TreeDataNode; selected: boolean }) => void) | undefined;
  onExpand?: ((keys: React.Key[], info: { node: TreeDataNode; expanded: boolean }) => void) | undefined;
  loadData?: ((node: TreeDataNode) => Promise<void>) | undefined;
  loadedKeys?: React.Key[] | undefined;
  showLine?: boolean | undefined;
  height?: number | undefined;
}

function collectKeys(nodes: TreeDataNode[]): React.Key[] { return nodes.flatMap((n) => [n.key, ...collectKeys(n.children ?? [])]); }
export function Tree({ treeData = [], selectedKeys, expandedKeys, defaultExpandAll, onSelect, onExpand, loadData, loadedKeys, showLine, height, className, style, ...rest }: TreeProps) {
  const [innerExpanded, setInnerExpanded] = React.useState<React.Key[]>(() => (defaultExpandAll ? collectKeys(treeData) : []));
  const [loading, setLoading] = React.useState<Set<React.Key>>(new Set());
  const expanded = expandedKeys ?? innerExpanded;
  const toggle = async (node: TreeDataNode) => {
    const isOpen = expanded.includes(node.key);
    const next = isOpen ? expanded.filter((k) => k !== node.key) : [...expanded, node.key];
    if (!isOpen && loadData && !node.isLeaf && !(node.children?.length) && !loadedKeys?.includes(node.key)) {
      setLoading((s) => new Set(s).add(node.key));
      try { await loadData(node); } finally { setLoading((s) => { const n = new Set(s); n.delete(node.key); return n; }); }
    }
    if (expandedKeys === undefined) setInnerExpanded(next);
    onExpand?.(next, { node, expanded: !isOpen });
  };
  const render = (nodes: TreeDataNode[], depth: number): React.ReactNode => nodes.map((node) => {
    const isOpen = expanded.includes(node.key);
    const isSelected = selectedKeys?.includes(node.key) ?? false;
    const hasChildren = !node.isLeaf && (!!node.children?.length || !!loadData);
    return (
      <li key={node.key} role="treeitem" aria-expanded={hasChildren ? isOpen : undefined} aria-selected={isSelected} className="m-0 list-none">
        <div className={cn("flex min-h-9 items-center gap-1 rounded-sm pe-3", isSelected && "bg-selected text-accent-ink")} style={{ paddingInlineStart: depth * 24 }}>
          {hasChildren ? (
            <button type="button" aria-label={isOpen ? "Collapse" : "Expand"}
              data-roving-item={(node.disabled || node.selectable === false) || undefined}
              tabIndex={node.disabled || node.selectable === false ? undefined : -1}
              onKeyDown={event => {
                if (event.key === "ArrowLeft" && isOpen || event.key === "ArrowRight" && !isOpen) {
                  event.preventDefault();
                  void toggle(node);
                }
              }}
              className="ui-state inline-flex size-8 shrink-0 items-center justify-center rounded-full text-dim-fg" onClick={() => void toggle(node)}>
              <Caret aria-hidden className={cn("size-4", isOpen && "rotate-90", loading.has(node.key) && "opacity-40")} />
            </button>
          ) : <span className={cn("inline-block w-8 shrink-0", showLine && "border-s border-divider ms-4 w-4")} />}
          <button type="button" data-roving-item aria-current={isSelected || undefined} disabled={node.disabled || node.selectable === false}
            onKeyDown={event => {
              if (hasChildren && (event.key === "ArrowLeft" && isOpen || event.key === "ArrowRight" && !isOpen)) {
                event.preventDefault();
                void toggle(node);
              }
            }}
            className="ui-state min-h-8 min-w-0 flex-1 truncate rounded-full px-2 text-start text-body disabled:cursor-default"
            onClick={() => onSelect?.(isSelected ? [] : [node.key], { node, selected: !isSelected })}>
            {node.icon}{node.title}
          </button>
        </div>
        {isOpen && node.children?.length ? <ul role="group" className="m-0 p-0">{render(node.children, depth + 1)}</ul> : null}
      </li>
    );
  });
  return (
    <ul data-ui="tree" data-roving-list role="tree" className={cn("m-0 p-0", height !== undefined && "overflow-auto", className)} style={height !== undefined ? { maxHeight: height, ...style } : style} {...rest}>
      {render(treeData, 0)}
    </ul>
  );
}

export interface FileDropProps {
  accept?: string | undefined;
  multiple?: boolean | undefined;
  limit?: number | undefined;
  onFiles?: ((files: File[]) => void) | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
  children?: React.ReactNode;
}

export function FileDrop({ accept, multiple, limit, onFiles, disabled, className, children }: FileDropProps) {
  const input = React.useRef<HTMLInputElement>(null);
  const [over, setOver] = React.useState(false);
  const take = (list: FileList | null) => {
    const files = Array.from(list ?? []).slice(0, limit ?? (multiple ? undefined : 1));
    if (files.length) onFiles?.(files);
  };
  return (
    <div
      data-ui="upload-dragger"
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled || undefined}
      className={cn("flex cursor-pointer flex-col items-center gap-2 rounded-md border-2 border-dashed border-frame p-6 text-center text-dim-fg", over && "border-accent bg-accent-tint/30", disabled && "cursor-default opacity-38", className)}
      onClick={() => !disabled && input.current?.click()}
      onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && !disabled) { e.preventDefault(); input.current?.click(); } }}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); if (!disabled) take(e.dataTransfer.files); }}
    >
      <input ref={input} type="file" hidden accept={accept} multiple={multiple} disabled={disabled} onChange={(e) => { take(e.target.files); e.target.value = ""; }} />
      {children ?? <><UploadIcon aria-hidden className="size-8" /><span>Click or drop files here</span></>}
    </div>
  );
}
