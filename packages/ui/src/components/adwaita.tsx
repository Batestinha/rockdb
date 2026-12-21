import { Inbox } from "lucide-react";
import type { ReactNode, Ref } from "react";
import type { WorkspaceDestination } from "./workspace-shell.js";

export function AdwaitaHeaderBar({ title, start, end, navigation, headerRef }: {
  title: ReactNode;
  start?: ReactNode;
  end?: ReactNode;
  navigation?: ReactNode;
  headerRef?: Ref<HTMLElement> | undefined;
}) {
  return <header data-ui="adwaita-headerbar" ref={headerRef}>
    <div data-adwaita-header="start">{start}</div>
    <div data-adwaita-header="title">{title}</div>
    <div data-adwaita-header="end">{end}</div>
    {navigation && <div data-adwaita-header="navigation">{navigation}</div>}
  </header>;
}

export function AdwaitaWindowTitle({ title, subtitle }: { title: string; subtitle?: string | undefined }) {
  return <div data-ui="adwaita-window-title">
    <h1 title={title}>{title}</h1>
    {subtitle && <span title={subtitle}>{subtitle}</span>}
  </div>;
}

export function AdwaitaNavigation({ destinations, label, variant = "sidebar", trailing, className }: {
  destinations: readonly WorkspaceDestination[];
  label: string;
  variant?: "sidebar" | "inline" | "bottom";
  trailing?: ReactNode;
  className?: string | undefined;
}) {
  if (!destinations.length && !trailing) return null;
  return <nav className={className} data-roving-list data-ui="adwaita-navigation" data-variant={variant} aria-label={label}>
    {destinations.map(({ id, href, active, icon, label: name, onClick }) =>
      <a key={id} data-roving-item href={href} aria-current={active ? "page" : undefined} onClick={onClick}>
        {icon && <span className="adwaita-navigation-icon" aria-hidden="true">{icon}</span>}
        <span>{name}</span>
      </a>)}
    {trailing}
  </nav>;
}

export function AdwaitaSearchBar({ children }: { children: ReactNode }) {
  return <div data-ui="adwaita-searchbar">{children}</div>;
}

export function AdwaitaBanner({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div data-ui="adwaita-banner">
    <span role="status">{children}</span>
    {action}
  </div>;
}

export function AdwaitaStatusPage({ icon, title, description, action }: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return <div data-ui="adwaita-status-page">
    <span data-adwaita-status-icon aria-hidden="true">{icon ?? <Inbox />}</span>
    <h2>{title}</h2>
    {description && <p>{description}</p>}
    {action && <div data-adwaita-status-action>{action}</div>}
  </div>;
}
