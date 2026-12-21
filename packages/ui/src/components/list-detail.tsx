import type { CSSProperties, ReactNode } from "react";
import { SearchField, type SearchProps } from "./inputs.js";

export function ListSearch(props: SearchProps) {
  return <div data-ui="list-search" data-list-view="">
    <SearchField allowClear aria-keyshortcuts="/ Control+k" {...props} />
  </div>;
}

export function ListSection({ title, children }: { title: string; children: ReactNode }) {
  return <section data-ui="list-section" role="group" aria-label={title}>
    <h3 data-ui="list-section-title">{title}</h3>
    {children}
  </section>;
}

export function WorkspaceCollection({ children, className }: { children: ReactNode; className?: string | undefined }) {
  return <div data-ui="workspace-collection" className={className}>{children}</div>;
}

export function ListDetail({ list, detail, selected, className, railClassName, detailClassName, style }: {
  list: ReactNode;
  detail?: ReactNode;
  selected?: boolean | undefined;
  className?: string | undefined;
  railClassName?: string | undefined;
  detailClassName?: string | undefined;
  style?: CSSProperties | undefined;
}) {
  return <div data-ui="list-detail" data-list-view="" data-selected={selected || undefined}
    data-has-detail={Boolean(detail) || undefined} className={className} style={style}>
    <aside data-roving-list data-list-pane="list" className={railClassName}>{list}</aside>
    {detail && <section data-list-pane="detail" className={detailClassName}>{detail}</section>}
  </div>;
}
