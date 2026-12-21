import * as React from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Info, Inbox, Loader2, XCircle, Ban, SearchX } from "lucide-react";
import { X } from "../icons.js";
import { cn } from "../lib/cn.js";

/* Alert --------------------------------------------------------------------------------------- */

export type AlertTone = "success" | "info" | "warning" | "error";
const alertTone: Record<AlertTone, { box: string; icon: React.ReactNode }> = {
  success: { box: "bg-[var(--ui-success-container)] [&_[data-alert-icon]]:text-success", icon: <CheckCircle2 aria-hidden /> },
  info: { box: "bg-[var(--ui-info-container)] [&_[data-alert-icon]]:text-info", icon: <Info aria-hidden /> },
  warning: { box: "bg-[var(--ui-warning-container)] [&_[data-alert-icon]]:text-warning", icon: <AlertTriangle aria-hidden /> },
  error: { box: "bg-[var(--ui-error-container)] [&_[data-alert-icon]]:text-error", icon: <AlertCircle aria-hidden /> },
};

export interface AlertProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  tone?: AlertTone | undefined;

  title?: React.ReactNode | undefined;
  detail?: React.ReactNode | undefined;
  withIcon?: boolean | undefined;
  icon?: React.ReactNode | undefined;
  action?: React.ReactNode | undefined;
  dismissible?: boolean | undefined;
  onDismiss?: ((event: React.MouseEvent<HTMLButtonElement>) => void) | undefined;
}

export function Alert({ tone: kind = "info", title, detail, withIcon, icon, action, dismissible, onDismiss, className, role, ...rest }: AlertProps) {
  const [closed, setClosed] = React.useState(false);
  if (closed) return null;
  const tone = alertTone[kind];
  return (
    <div
      data-ui="alert"
      data-type={kind}
      role={role ?? (kind === "error" || kind === "warning" ? "alert" : "status")}
      className={cn("flex items-start gap-3 rounded-lg p-4 text-body text-window-fg", tone.box, className)}
      {...rest}
    >
      {withIcon || icon ? <span data-alert-icon className="shrink-0 [&_svg[width='24']]:size-6">{icon ?? tone.icon}</span> : null}
      <div className="min-w-0 flex-1">
        {title ? <div className={cn(detail ? "text-heading font-medium" : "")}>{title}</div> : null}
        {detail ? <div className="mt-1 text-dim-fg">{detail}</div> : null}
      </div>
      {action ? <div className="shrink-0 self-center">{action}</div> : null}
      {dismissible ? (
        <button
          type="button"
          aria-label="Close"
          className="ui-state -me-1 inline-flex size-8 shrink-0 items-center justify-center rounded-full text-dim-fg [&_svg]:size-4"
          onClick={(event) => { onDismiss?.(event); if (!event.defaultPrevented) setClosed(true); }}
        >
          <X aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

/* Tag ----------------------------------------------------------------------------------------- */

const tagColors: Record<string, string> = {
  success: "var(--ui-success)", green: "var(--ui-success)", cyan: "var(--ui-success)",
  processing: "var(--ui-info)", blue: "var(--ui-info)", purple: "var(--ui-info)",
  warning: "var(--ui-warning)", gold: "var(--ui-warning)", orange: "var(--ui-warning)", yellow: "var(--ui-warning)", lime: "var(--ui-success)",
  error: "var(--ui-error)", red: "var(--ui-error)",
  default: "var(--ui-dim-fg)",
};

export interface TagProps extends React.HTMLAttributes<HTMLSpanElement> {
  color?: string | undefined;
  icon?: React.ReactNode | undefined;
  closable?: boolean | undefined;
  closeIcon?: React.ReactNode | undefined;
  onClose?: ((event: React.MouseEvent<HTMLButtonElement>) => void) | undefined;
}


export function Tag({ color, icon, closable, closeIcon, onClose, className, style, children, ...rest }: TagProps) {
  const [closed, setClosed] = React.useState(false);
  if (closed) return null;
  const tint = color ? tagColors[color] ?? color : undefined;
  return (
    <span
      data-ui="tag"
      data-color={color}
      className={cn(

        // USER 12-14: tonal, not outlined: rows of outlined tags read as table cells.
        "inline-flex h-7 max-w-full items-center gap-1.5 rounded-sm px-2.5 align-middle text-caption font-medium whitespace-nowrap",
        "[&_svg[width='24']]:size-4",
        !tint && "bg-popover-bg text-dim-fg",
        className,
      )}
      style={tint ? { color: tint, background: `color-mix(in srgb, ${tint} var(--ui-tag-tint, 16%), var(--ui-window-bg))`, ...style } : style}
      {...rest}
    >
      {icon}
      <span className="min-w-0 truncate">{children}</span>
      {closable ? (
        <button
          type="button"
          aria-label="Remove"
          className="-me-1 inline-flex size-5 items-center justify-center rounded-full opacity-70 hover:opacity-100 [&_svg]:size-4"
          onClick={(event) => { onClose?.(event); if (!event.defaultPrevented) setClosed(true); }}
        >
          {closeIcon ?? <X aria-hidden />}
        </button>
      ) : null}
    </span>
  );
}

/* Empty --------------------------------------------------------------------------------------- */

export interface EmptyProps extends React.HTMLAttributes<HTMLDivElement> { compact?: boolean; description?: React.ReactNode | false | undefined; image?: React.ReactNode | undefined }
function EmptyRoot({ compact: simple = false, description, image, className, children, ...rest }: EmptyProps) {
  const art = image === undefined ? <Inbox aria-hidden className={simple ? "size-8" : "size-12"} /> : image;
  return (
    <div data-ui="empty" className={cn("flex flex-col items-center gap-2 px-4 text-center text-dim-fg", simple ? "py-4" : "py-8", className)} {...rest}>
      <span className="text-muted">{art}</span>
      {description === false ? null : <div className="text-body">{description ?? "No data"}</div>}
      {children ? <div className="mt-2">{children}</div> : null}
    </div>
  );
}
export { EmptyRoot as Empty };

/* Spin ---------------------------------------------------------------------------------------- */

export interface LoadingIndicatorProps extends React.HTMLAttributes<HTMLDivElement> {
  busy?: boolean | undefined;
  size?: "small" | "default" | "large" | undefined;
  label?: React.ReactNode | undefined;
  fullScreen?: boolean | undefined;
}
/** Loading indicator without motion: a static progress glyph plus text, announced as busy. */
export function LoadingIndicator({ busy = true, size = "default", label, fullScreen, className, children, ...rest }: LoadingIndicatorProps) {
  const indicator = (
    <span role="status" aria-live="polite" className="inline-flex flex-col items-center gap-2 text-accent">
      <Loader2 aria-hidden className={size === "small" ? "size-4" : size === "large" ? "size-10" : "size-6"} />
      {label ? <span className="text-body text-dim-fg">{label}</span> : <span className="sr-only">Loading</span>}
    </span>
  );
  if (fullScreen) {
    return busy ? <div data-ui="spin" className={cn("fixed inset-0 z-[1100] flex items-center justify-center bg-[var(--ui-scrim)]", className)} {...rest}>{indicator}</div> : null;
  }
  if (children === undefined) {
    return busy ? <div data-ui="spin" className={cn("inline-flex items-center justify-center p-2", className)} {...rest}>{indicator}</div> : null;
  }
  return (
    <div data-ui="spin" aria-busy={busy || undefined} className={cn("relative", className)} {...rest}>
      <div className={cn(busy && "pointer-events-none opacity-50")}>{children}</div>
      {busy ? <div className="absolute inset-0 flex items-center justify-center">{indicator}</div> : null}
    </div>
  );
}

/* Skeleton ------------------------------------------------------------------------------------ */

export interface SkeletonProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  loading?: boolean | undefined;
  title?: boolean | undefined;
  paragraph?: boolean | { rows?: number | undefined } | undefined;
}
const bar = "h-4 rounded-xs bg-popover-bg";
function SkeletonRoot({ loading = true, title = true, paragraph = true, className, children, ...rest }: SkeletonProps) {
  if (!loading && children !== undefined) return <>{children}</>;
  const rows = paragraph === false ? 0 : typeof paragraph === "object" ? paragraph.rows ?? 3 : 3;
  return (
    <div data-ui="skeleton" aria-busy="true" aria-label="Loading" className={cn("flex flex-col gap-3 py-2", className)} {...rest}>
      {title ? <div className={cn(bar, "w-2/5")} /> : null}
      {Array.from({ length: rows }, (_, index) => <div key={index} className={cn(bar, index === rows - 1 && rows > 1 ? "w-3/5" : "w-full")} />)}
    </div>
  );
}
function SkeletonImage({ className, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return <div data-ui="skeleton-image" aria-hidden className={cn("size-24 rounded-md bg-popover-bg", className)} {...rest} />;
}
export { SkeletonRoot as Skeleton, SkeletonImage };

/* Result -------------------------------------------------------------------------------------- */

export interface ResultProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  status?: "success" | "error" | "info" | "warning" | "404" | "403" | "500" | undefined;
  title?: React.ReactNode | undefined;
  subTitle?: React.ReactNode | undefined;
  extra?: React.ReactNode | undefined;
  icon?: React.ReactNode | undefined;
}
const resultIcon: Record<string, React.ReactNode> = {
  success: <CheckCircle2 aria-hidden className="text-success" />,
  error: <XCircle aria-hidden className="text-error" />,
  warning: <AlertTriangle aria-hidden className="text-warning" />,
  info: <Info aria-hidden className="text-info" />,
  "403": <Ban aria-hidden className="text-warning" />,
  "404": <SearchX aria-hidden className="text-dim-fg" />,
  "500": <XCircle aria-hidden className="text-error" />,
};
export function Result({ status = "info", title, subTitle, extra, icon, className, children, ...rest }: ResultProps) {
  return (
    <div data-ui="result" className={cn("flex flex-col items-center gap-3 px-6 py-12 text-center", className)} {...rest}>
      <span className="[&_svg]:size-14">{icon ?? resultIcon[status]}</span>
      {title ? <div className="text-title-3 text-window-fg">{title}</div> : null}
      {subTitle ? <div className="text-body text-dim-fg">{subTitle}</div> : null}
      {extra ? <div className="mt-3 flex flex-wrap justify-center gap-2">{extra}</div> : null}
      {children}
    </div>
  );
}

/* Badge --------------------------------------------------------------------------------------- */

export interface BadgeProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, "color"> {
  count?: React.ReactNode | undefined;
  overflowCount?: number | undefined;
  showZero?: boolean | undefined;
  dot?: boolean | undefined;
  status?: "success" | "processing" | "default" | "error" | "warning" | undefined;
  text?: React.ReactNode | undefined;
  color?: string | undefined;
  size?: "default" | "small" | undefined;
}
const statusColor: Record<string, string> = {
  success: "var(--ui-success)", processing: "var(--ui-info)", default: "var(--ui-muted-fg)", error: "var(--ui-error)", warning: "var(--ui-warning)",
};

export function Badge({ count, overflowCount = 99, showZero, dot, status, text, color, size, className, children, ...rest }: BadgeProps) {
  if (status || (text !== undefined && children === undefined)) {
    return (
      <span data-ui="badge" className={cn("inline-flex items-center gap-2 text-body", className)} {...rest}>
        <span className="size-2 rounded-full" style={{ background: color ?? statusColor[status ?? "default"] }} />
        {text}
      </span>
    );
  }
  const numeric = typeof count === "number";
  const hidden = count === undefined || count === null || (numeric && count === 0 && !showZero);
  const label = numeric && count > overflowCount ? `${overflowCount}+` : count;
  const indicator = hidden && !dot ? null : (
    <span
      data-ui="badge-count"
      className={cn(
        // A custom colour is a neutral pill (e.g. the chat list's muted counts): surface text reads on it in both schemes.
        "inline-flex items-center justify-center rounded-full font-medium", color ? "text-window-fg" : "text-accent-fg",
        dot ? "size-1.5" : size === "small" ? "h-4 min-w-4 px-1 text-caption-small" : "h-4 min-w-4 px-1 text-caption-small",
        children !== undefined && "absolute -end-1 -top-1",
      )}
      style={{ background: color ?? "var(--ui-error)" }}
    >
      {dot ? null : label}
    </span>
  );
  if (children === undefined) return <span data-ui="badge" className={cn("inline-flex", className)} {...rest}>{indicator}</span>;
  return <span data-ui="badge" className={cn("relative inline-flex", className)} {...rest}>{children}{indicator}</span>;
}

/* Avatar -------------------------------------------------------------------------------------- */

export interface AvatarProps extends React.HTMLAttributes<HTMLSpanElement> {
  src?: string | undefined;
  alt?: string | undefined;
  size?: number | "small" | "default" | "large" | undefined;
  icon?: React.ReactNode | undefined;
  shape?: "circle" | "square" | undefined;
}
export function Avatar({ src, alt, size = "default", icon, shape = "circle", className, style, children, ...rest }: AvatarProps) {
  const px = typeof size === "number" ? size : size === "small" ? 32 : size === "large" ? 56 : 40;
  const [failed, setFailed] = React.useState(false);
  return (
    <span
      data-ui="avatar"
      className={cn("inline-flex shrink-0 items-center justify-center overflow-hidden bg-accent-tint text-accent-ink", shape === "circle" ? "rounded-full" : "rounded-sm", className)}
      style={{ width: px, height: px, fontSize: px * 0.42, ...style }}
      {...rest}
    >
      {src && !failed ? <img src={src} alt={alt ?? ""} className="size-full object-cover" onError={() => setFailed(true)} /> : icon ?? children}
    </span>
  );
}

/* Statistic ----------------------------------------------------------------------------------- */

export interface StatisticProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title" | "prefix"> {
  title?: React.ReactNode | undefined;
  value?: React.ReactNode | undefined;
  prefix?: React.ReactNode | undefined;
  suffix?: React.ReactNode | undefined;
  precision?: number | undefined;
}
export function Statistic({ title, value, prefix, suffix, precision, className, ...rest }: StatisticProps) {
  const shown = typeof value === "number" && precision !== undefined ? value.toFixed(precision) : typeof value === "number" ? value.toLocaleString() : value;
  return (
    <div data-ui="statistic" className={cn("flex flex-col gap-1", className)} {...rest}>
      {title ? <div className="text-control text-dim-fg">{title}</div> : null}
      <div className="flex items-center gap-2 text-title-3 text-window-fg [&_svg]:size-5">{prefix}{shown}{suffix ? <span className="text-row-text">{suffix}</span> : null}</div>
    </div>
  );
}

/* Progress ------------------------------------------------------------------------------------ */

export interface ProgressProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "children"> {
  percent?: number | undefined;
  status?: "success" | "exception" | "normal" | "active" | undefined;
  showInfo?: boolean | undefined;
  size?: "small" | "default" | number | [number, number] | undefined;
  strokeColor?: string | undefined;
  format?: ((percent?: number) => React.ReactNode) | undefined;
  type?: "line" | "circle" | "dashboard" | undefined;
}

export function Progress({ percent = 0, status, showInfo = true, size, strokeColor, format, className, ...rest }: ProgressProps) {
  const value = Math.max(0, Math.min(100, percent));
  const color = strokeColor ?? (status === "exception" ? "var(--ui-error)" : status === "success" || value >= 100 ? "var(--ui-success)" : "var(--ui-accent)");
  return (
    <div
      data-ui="progress"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value)}
      className={cn("flex w-full items-center gap-3", className)}
      {...rest}
    >
      <div className={cn("relative flex-1 overflow-hidden rounded-full bg-hover-bg", size === "small" ? "h-1" : "h-1.5")}>
        <div className="h-full rounded-full" style={{ width: `${value}%`, background: color }} />
      </div>
      {showInfo ? <span className="min-w-10 text-end text-caption text-dim-fg">{format ? format(value) : `${Math.round(value)}%`}</span> : null}
    </div>
  );
}
