import { useState, type MouseEvent, type ReactNode } from "react";
import { Ellipsis } from "lucide-react";
import { ChevronDown } from "../icons.js";
import { Layout } from "./layout.js";
import { DrawerPanel } from "./overlays.js";

export interface WorkspaceDestination {
  id: string;
  label: string;
  href: string;
  active?: boolean | undefined;
  icon?: ReactNode;
  onClick?: ((event: MouseEvent<HTMLAnchorElement>) => void) | undefined;
}

function Destination({ destination }: { destination: WorkspaceDestination }) {
  return <a data-roving-item href={destination.href} aria-current={destination.active ? "page" : undefined} onClick={destination.onClick}>
    {destination.icon && <span className="workspace-destination-icon" aria-hidden="true">{destination.icon}</span>}
    <span className="workspace-destination-label">{destination.label}</span>
  </a>;
}

export function WorkspacePages({ destinations, label }: { destinations: readonly WorkspaceDestination[]; label: string }) {
  if (!destinations.length) return null;
  return <nav data-roving-list data-ui={"workspace-tabs"} aria-label={label}>
    {destinations.map(destination => <Destination key={destination.id} destination={destination} />)}
  </nav>;
}

export function WorkspacePageMenu({ destinations, label }: { destinations: readonly WorkspaceDestination[]; label: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="workspace-page-menu" aria-label={label}
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <ChevronDown size={18} aria-hidden="true" />
    </button>
    <DrawerPanel open={open} onDismiss={() => setOpen(false)} side="bottom" height="auto" title={label} unmountOnClose>
      <nav data-roving-list data-ui="workspace-page-menu" aria-label={label}>
        {destinations.map(destination => <Destination key={destination.id} destination={{
          ...destination,
          onClick: event => { destination.onClick?.(event); setOpen(false); },
        }} />)}
      </nav>
    </DrawerPanel>
  </>;
}

export function WorkspaceMobileBar({ destinations, label, moreLabel, moreOpen, allowMore, onMore }: {
  destinations: readonly WorkspaceDestination[];
  label: string;
  moreLabel: string;
  moreOpen: boolean;
  allowMore?: boolean | undefined;
  onMore: () => void;
}) {
  const showMore = allowMore || destinations.length > 5;
  const primary = showMore ? destinations.slice(0, 4) : destinations;
  return <nav data-roving-list data-ui="workspace-mobile-bar" aria-label={label}>
    {primary.map(destination => <Destination key={destination.id} destination={destination} />)}
    {showMore && <button type="button" data-roving-item aria-expanded={moreOpen} aria-haspopup="dialog"
      data-active={destinations.slice(4).some(destination => destination.active) || undefined} onClick={onMore}>
      <span className="workspace-destination-icon" aria-hidden="true"><Ellipsis size={22} /></span>
      <span className="workspace-destination-label">{moreLabel}</span>
    </button>}
  </nav>;
}

export function WorkspaceShell({
  className, mobile, detail, chromePanel, adwaita, children,
}: {
  className?: string | undefined;
  mobile: boolean;
  detail?: boolean | undefined;
  chromePanel?: ReactNode;
  adwaita: {
    sidebar: ReactNode;
    header: ReactNode;
    bottom?: ReactNode;
    mobileSidebar?: ReactNode;
    mobileSidebarOpen?: boolean | undefined;
  };
  children: ReactNode;
}) {
  const sidebarOpen = mobile && adwaita.mobileSidebarOpen === true;
  return <Layout className={className} data-workspace-shell="adwaita"
    data-workspace-detail={detail || undefined} data-workspace-desktop={mobile ? undefined : "split"}>
    {!mobile && <aside data-workspace-area="adwaita-sidebar">{adwaita.sidebar}</aside>}
    {sidebarOpen && <Layout data-workspace-area="adwaita-stack">{adwaita.mobileSidebar}</Layout>}
    <Layout data-workspace-area="main" hidden={sidebarOpen}>
      {adwaita.header}
      {chromePanel}
      <Layout data-workspace-area="body">{children}</Layout>
      {mobile && !detail && adwaita.bottom}
    </Layout>
  </Layout>;
}
