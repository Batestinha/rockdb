import * as React from "react";
import { renderSVG } from "uqr";
import { ChevronLeft, ChevronRight } from "../icons.js";
import { cn } from "../lib/cn.js";
import { DisabledContext } from "./form-context.js";
import { OverlayHost, PortalTargetContext, toast, dialogs } from "./overlays.js";

export function ControlScope({ disabled, popupLayer, children }: {
  disabled?: boolean;
  popupLayer?: number;
  children?: React.ReactNode;
}) {
  const inheritedDisabled = React.useContext(DisabledContext);
  const portal = React.useContext(PortalTargetContext);
  let content = children;
  if (disabled !== undefined) content = <DisabledContext.Provider value={disabled || inheritedDisabled}>{content}</DisabledContext.Provider>;
  if (popupLayer !== undefined) content = <PortalTargetContext.Provider value={{ ...portal, zBase: popupLayer }}>{content}</PortalTargetContext.Provider>;
  return <>{content}</>;
}

const appApi = { toast, dialogs };
const AppContext = React.createContext(appApi);
export interface AppProps extends React.HTMLAttributes<HTMLDivElement> { component?: React.ElementType | false | undefined }
function AppRoot({ component = "div", className, children, ...rest }: AppProps) {
  const body = (
    <AppContext.Provider value={appApi}>
      {children}
      <OverlayHost />
    </AppContext.Provider>
  );
  if (component === false) return body;
  const Tag = component;
  return <Tag data-ui="app" className={cn("text-body text-window-fg", className)} {...rest}>{body}</Tag>;
}
export { AppRoot as Application };
export function useFeedback() { return React.useContext(AppContext); }

/* QRCode -------------------------------------------------------------------------------------- */

export interface QRCodeProps extends React.HTMLAttributes<HTMLDivElement> { value: string; size?: number | undefined; color?: string | undefined; bgColor?: string | undefined }
export function QRCode({ value, size = 160, color = "#000", bgColor = "#fff", className, style, ...rest }: QRCodeProps) {
  const svg = React.useMemo(() => renderSVG(value, { blackColor: color, whiteColor: bgColor, border: 2 }), [value, color, bgColor]);
  return (
    <div data-ui="qrcode" role="img" aria-label="QR code" className={cn("inline-block overflow-hidden rounded-sm [&_svg]:size-full", className)}
      style={{ width: size, height: size, background: bgColor, ...style }} dangerouslySetInnerHTML={{ __html: svg }} {...rest} />
  );
}

function isoDay(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export interface CalendarProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "onSelect"> {
  locale?: "pt-PT" | "en-US";
  onSelect?: (day: string) => void;
  renderDay?: (day: string) => React.ReactNode;
  value?: string;
}

export function Calendar({ locale = "en-US", onSelect, renderDay, value, className, ...rest }: CalendarProps) {
  const [picked, setPicked] = React.useState(() => isoDay(new Date()));
  const selected = value ?? picked;
  const [cursor, setCursor] = React.useState(() => {
    const d = new Date(selected + "T12:00");
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [focus, setFocus] = React.useState(selected);
  const grid = React.useRef<HTMLDivElement>(null);
  const moving = React.useRef(false);
  React.useLayoutEffect(() => {
    if (moving.current) grid.current?.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus();
    moving.current = false;
  }, [focus, cursor]);
  function move(day: Date, event: React.KeyboardEvent) {
    const offsets: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 7, ArrowUp: -7,
      Home: -((day.getDay() + 6) % 7), End: 6 - ((day.getDay() + 6) % 7) };
    const delta = offsets[event.key];
    if (delta === undefined) return;
    event.preventDefault();
    const next = new Date(day.getFullYear(), day.getMonth(), day.getDate() + delta);
    moving.current = true;
    setFocus(isoDay(next));
    if (next.getMonth() !== cursor.getMonth()) setCursor(new Date(next.getFullYear(), next.getMonth(), 1));
  }
  const first = new Date(cursor);
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(first.getFullYear(), first.getMonth(), 1 - offset);
  const days = Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const today = isoDay(new Date());
  const monthLabel = cursor.toLocaleDateString(locale, { month: "long", year: "numeric" });
  const weekdays = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(locale, { weekday: "short" }));
  return (
    <div data-ui="calendar" className={cn("min-w-0", className)} {...rest}>
      <div className="mb-2 flex items-center gap-2">
        <button type="button" aria-label={locale === "pt-PT" ? "Mês anterior" : "Previous month"} className="ui-state inline-flex size-10 items-center justify-center rounded-md" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))}><ChevronLeft aria-hidden className="size-5" /></button>
        <div className="flex-1 text-center text-heading capitalize">{monthLabel}</div>
        <button type="button" aria-label={locale === "pt-PT" ? "Mês seguinte" : "Next month"} className="ui-state inline-flex size-10 items-center justify-center rounded-md" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))}><ChevronRight aria-hidden className="size-5" /></button>
      </div>
      <div ref={grid} role="group" aria-label={monthLabel} className="grid grid-cols-7 gap-px overflow-hidden rounded-md border border-divider bg-divider">
        {weekdays.map((w) => <div key={w} aria-hidden="true" className="bg-card-bg px-2 py-1 text-center text-caption text-dim-fg">{w}</div>)}
        {days.map((day) => {
          const key = isoDay(day);
          const inMonth = day.getMonth() === cursor.getMonth();
          return (
            <button key={key} type="button" aria-label={day.toLocaleDateString(locale, { dateStyle: "long" })} aria-pressed={key === selected}
              tabIndex={key === (focus.slice(0, 7) === isoDay(first).slice(0, 7) ? focus : isoDay(first)) ? 0 : -1}
              onKeyDown={event => move(day, event)}
              className={cn("flex min-h-20 flex-col items-stretch gap-1 bg-window-bg p-1 text-start align-top max-sm:min-h-12", !inMonth && "text-muted", key === selected && "bg-selected")}
              onClick={() => { setFocus(key); setPicked(key); onSelect?.(key); }}>
              <span className={cn("inline-flex size-7 items-center justify-center self-end rounded-full text-control", key === today && "bg-accent text-accent-fg")}>{day.getDate()}</span>
              <span className="calendar-content min-w-0 overflow-hidden text-body-small">{renderDay?.(key)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* Mentions ------------------------------------------------------------------------------------ */

export interface MentionsProps extends Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange" | "onSelect"> {
  value?: string | undefined;
  onChange?: ((value: string) => void) | undefined;
  onSearch?: ((text: string, prefix: string) => void) | undefined;
  options?: Array<{ value: string; label?: React.ReactNode; key?: string | undefined }> | undefined;
  prefix?: string | undefined;
  filterOption?: unknown;
}
/** Text area that suggests options after "@"; picking one inserts "@value ". */
export function Mentions({ value = "", onChange, onSearch, options = [], prefix = "@", filterOption: _f, className, rows = 3, ...rest }: MentionsProps) {
  const area = React.useRef<HTMLTextAreaElement>(null);
  const [query, setQuery] = React.useState<string | null>(null);
  const detect = (text: string, caret: number) => {
    const before = text.slice(0, caret);
    const at = before.lastIndexOf(prefix);
    if (at >= 0 && !/\s/.test(before.slice(at + prefix.length))) { const q = before.slice(at + prefix.length); setQuery(q); onSearch?.(q, prefix); }
    else setQuery(null);
  };
  const pick = (option: string) => {
    const el = area.current; if (!el) return;
    const caret = el.selectionStart ?? value.length;
    const before = value.slice(0, caret); const at = before.lastIndexOf(prefix);
    const next = `${value.slice(0, at)}${prefix}${option} ${value.slice(caret)}`;
    onChange?.(next); setQuery(null);
    requestAnimationFrame(() => { el.focus(); const pos = at + prefix.length + option.length + 1; el.setSelectionRange(pos, pos); });
  };
  return (
    <div data-ui="mentions" className={cn("relative", className)}>
      <span className="ui-field items-stretch px-0">
        <textarea ref={area} rows={rows} value={value} className="resize-y px-3"
          onChange={(e) => { onChange?.(e.target.value); detect(e.target.value, e.target.selectionStart); }} {...rest} />
      </span>
      {query !== null && options.length ? (
        <div role="listbox" className="ui-menu absolute inset-x-0 top-full mt-1">
          {options.map((o) => (
            <div key={o.key ?? o.value} role="option" aria-selected={false} className="ui-menu-item" onMouseDown={(e) => { e.preventDefault(); pick(o.value); }}>{o.label ?? o.value}</div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
