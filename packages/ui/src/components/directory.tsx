import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Ellipsis } from "lucide-react";
import { Check, Search } from "../icons.js";
import { Button } from "./button.js";
import { ListSearch } from "./list-detail.js";
import { DrawerPanel, ActionMenu, useMediaQuery, type ActionMenuItem } from "./overlays.js";

export function DirectorySearchButton({ open, onClick, label = "Search" }: {
  open: boolean; onClick: () => void; label?: string | undefined;
}) {
  return <Button data-ui="directory-search-trigger" variant="text" icon={<Search size={20} />} aria-label={label}
    aria-expanded={open} aria-keyshortcuts="/ Control+k" onClick={onClick}></Button>;
}

export function DirectorySearch({ value, onChange, onClose, label }: {
  value: string; onChange: (value: string) => void; onClose: () => void; label: string;
}) {
  return <div data-ui="directory-search" data-list-view="" role="search" aria-label={label}>
    <ListSearch value={value} onChange={event => onChange(event.target.value)} aria-label={label} placeholder={label}
      autoFocus onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }} />
  </div>;
}

export function DirectorySection({ title, children }: { title: string; children: ReactNode }) {
  return <section data-ui="directory-section" aria-label={title}>
    <h2 data-ui="directory-heading">{title}</h2>
    <div>{children}</div>
  </section>;
}

/** Row actions stay beside the row. The same actions are also available by long-press on touch. */
export function DirectoryItem({ actions, label, children, roving = false }: { actions: ActionMenuItem[]; label: string; children: ReactNode; roving?: boolean }) {
  const phone = useMediaQuery("(max-width: 760px)");
  const [open, setOpen] = useState(false);
  const press = useRef<{ id: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | undefined>(undefined);
  const suppressClick = useRef(false);
  useEffect(() => () => { if (press.current) clearTimeout(press.current.timer); }, []);
  const cancel = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = undefined;
  };
  const button = <Button variant="text" icon={<Ellipsis size={18} />} aria-label={label} aria-haspopup={phone ? "dialog" : "menu"}
    aria-expanded={open} tabIndex={roving ? -1 : undefined} aria-keyshortcuts="Shift+F10" />;
  return <div data-ui="directory-item"
    onKeyDown={event => {
      if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
      if (!event.currentTarget.contains(event.target as Node)) return;
      event.preventDefault();
      setOpen(true);
    }}
    onPointerDown={event => {
      if (event.pointerType !== "touch" || (event.target as Element).closest("[data-directory-actions]")) return;
      cancel();
      suppressClick.current = false;
      const { pointerId, clientX, clientY } = event;
      press.current = { id: pointerId, x: clientX, y: clientY, timer: setTimeout(() => {
        suppressClick.current = true;
        press.current = undefined;
        setOpen(true);
      }, 500) };
    }}
    onPointerMove={event => {
      const current = press.current;
      if (current?.id === event.pointerId && Math.hypot(event.clientX - current.x, event.clientY - current.y) > 10) cancel();
    }}
    onPointerUp={cancel} onPointerCancel={cancel} onPointerLeave={cancel}
    onContextMenu={event => {
      if (!event.currentTarget.contains(event.target as Node)) return;
      event.preventDefault();
      if (press.current) suppressClick.current = true;
      cancel();
      setOpen(true);
    }}
    onClickCapture={event => {
      if (suppressClick.current && event.currentTarget.contains(event.target as Node)) {
        suppressClick.current = false;
        if (!(event.target as Element).closest("[data-directory-actions]")) {
          event.preventDefault();
          event.stopPropagation();
        }
      }
    }}>
    <div data-directory-content>{children}</div>
    <div data-directory-actions>
      {<ActionMenu placement="bottomRight" open={open} onOpenChange={setOpen} actions={actions}>{button}</ActionMenu>}
    </div>
  </div>;
}

export function DirectoryToolGroup({ label, children }: { label: string; children: ReactNode }) {
  return <div data-ui="directory-tool-group" role="toolbar" aria-label={label}>{children}</div>;
}

export function WorkspaceFilterChips<T extends string>({ label, value, options, onChange, children }: {
  label: string;
  value: T | null;
  options: readonly { value: T; label: string }[];
  onChange: (choice: T) => void;
  children?: ReactNode;
}) {
  return <DirectoryToolGroup label={label}>
    {options.map(option => <Button key={option.value} size="small"
      data-ui="workspace-filter-chip" aria-pressed={option.value === value}
      variant={option.value === value ? "primary" : "default"}
      icon={option.value === value ? <Check size={14} aria-hidden /> : undefined}
      onClick={() => onChange(option.value)}>{option.label}</Button>)}
    {children}
  </DirectoryToolGroup>;
}
