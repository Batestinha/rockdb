import * as React from "react";
import { cn } from "../lib/cn.js";

type SpaceSize = "small" | "middle" | "large" | number;
const gap = (size: SpaceSize | undefined): number =>
  typeof size === "number" ? size : size === "large" ? 24 : size === "middle" ? 16 : 8;

export interface SpaceProps extends React.HTMLAttributes<HTMLDivElement> {
  direction?: "horizontal" | "vertical" | undefined;
  size?: SpaceSize | [SpaceSize, SpaceSize] | undefined;
  wrap?: boolean | undefined;
  align?: "start" | "end" | "center" | "baseline" | undefined;
  split?: React.ReactNode | undefined;
}

/** Flex stack on the 8 px grid: small 8, middle 16, large 24. Items do not get wrapper elements. */
function SpaceRoot({ direction = "horizontal", size = "small", wrap, align, split, className, style, children, ...rest }: SpaceProps) {
  const [columnGap, rowGap] = Array.isArray(size) ? [gap(size[0]), gap(size[1])] : [gap(size), gap(size)];
  const vertical = direction === "vertical";
  const items = React.Children.toArray(children).filter((child) => child !== null && child !== undefined);
  return (
    <div
      data-ui="space"
      data-direction={direction}
      className={cn(
        "flex min-w-0",
        vertical ? "flex-col" : "flex-row",
        wrap && !vertical && "flex-wrap",
        align === "start" && "items-start",
        align === "end" && "items-end",
        align === "center" && "items-center",
        align === "baseline" && "items-baseline",
        !align && !vertical && "items-center",
        className,
      )}
      style={{ columnGap, rowGap, ...style }}
      {...rest}
    >
      {split ? items.flatMap((item, index) => (index === 0 ? [item] : [<React.Fragment key={`split-${index}`}>{split}</React.Fragment>, item])) : items}
    </div>
  );
}

export interface SpaceCompactProps extends React.HTMLAttributes<HTMLDivElement> { block?: boolean | undefined; direction?: "horizontal" | "vertical" | undefined }
/** Joined controls (input + button): shared borders, outer corners only. */
function SpaceCompact({ block, direction = "horizontal", className, ...rest }: SpaceCompactProps) {
  return (
    <div
      data-ui="space-compact"
      className={cn(
        "inline-flex items-stretch",
        direction === "vertical" ? "flex-col" : "flex-row",
        block && "flex w-full",
        "[&>*]:rounded-none [&>*:first-child]:rounded-s-xs [&>*:last-child]:rounded-e-xs [&>*:not(:first-child)]:-ms-px",
        "[&>[data-ui=button]:last-child]:rounded-e-full [&>[data-ui=button]:first-child]:rounded-s-full",
        "[&>.ui-field]:flex-1",
        className,
      )}
      {...rest}
    />
  );
}

export { SpaceRoot as Space, SpaceCompact as ButtonGroup };

export interface DividerProps extends React.HTMLAttributes<HTMLDivElement> { type?: "horizontal" | "vertical" | undefined; orientation?: string | undefined }
export function Divider({ type = "horizontal", className, children, ...rest }: DividerProps) {
  if (type === "vertical") return <span data-ui="divider" role="separator" aria-orientation="vertical" className={cn("mx-2 inline-block h-[1em] w-px bg-divider align-middle", className)} {...rest} />;
  if (children) {
    return (
      <div data-ui="divider" role="separator" className={cn("my-4 flex items-center gap-4 text-row-heading text-dim-fg before:h-px before:flex-1 before:bg-divider after:h-px after:flex-1 after:bg-divider", className)} {...rest}>
        {children}
      </div>
    );
  }
  return <div data-ui="divider" role="separator" className={cn("my-4 h-px w-full bg-divider", className)} {...rest} />;
}

/* Grid ---------------------------------------------------------------------------------------- */

const BREAKPOINTS = { xs: 0, sm: 576, md: 768, lg: 992, xl: 1200, xxl: 1600 } as const;
type Breakpoint = keyof typeof BREAKPOINTS;
export type ScreenMap = Partial<Record<Breakpoint, boolean>>;

function readScreens(): ScreenMap {
  if (typeof window === "undefined") return { xs: true };
  const width = window.innerWidth;
  return Object.fromEntries(Object.entries(BREAKPOINTS).map(([key, min]) => [key, width >= min])) as ScreenMap;
}


export function useBreakpoint(): ScreenMap {
  const [screens, setScreens] = React.useState<ScreenMap>(readScreens);
  React.useEffect(() => {
    const update = () => setScreens(readScreens());
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return screens;
}

/* Layout -------------------------------------------------------------------------------------- */

const LayoutRoot = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(function Layout({ className, ...rest }, ref) {
  return <div ref={ref} data-ui="layout" className={cn("flex min-h-0 flex-auto flex-col bg-window-bg text-window-fg has-[>[data-ui=layout-sider]]:flex-row", className)} {...rest} />;
});
const Header = React.forwardRef<HTMLElement, React.HTMLAttributes<HTMLElement>>(function Header({ className, ...rest }, ref) {
  return <header ref={ref} data-ui="layout-header" className={cn("flex min-h-16 items-center gap-4 bg-card-bg px-4", className)} {...rest} />;
});
const Content = React.forwardRef<HTMLElement, React.HTMLAttributes<HTMLElement>>(function Content({ className, ...rest }, ref) {
  return <main ref={ref} data-ui="layout-content" className={cn("min-h-0 min-w-0 flex-auto", className)} {...rest} />;
});
const Footer = React.forwardRef<HTMLElement, React.HTMLAttributes<HTMLElement>>(function Footer({ className, ...rest }, ref) {
  return <footer ref={ref} data-ui="layout-footer" className={cn("px-4 py-6", className)} {...rest} />;
});
export interface SiderProps extends React.HTMLAttributes<HTMLElement> { width?: number | string | undefined; collapsed?: boolean | undefined; collapsedWidth?: number | undefined }
const Sider = React.forwardRef<HTMLElement, SiderProps>(function Sider({ width = 240, collapsed, collapsedWidth = 80, className, style, ...rest }, ref) {
  return <aside ref={ref} data-ui="layout-sider" className={cn("shrink-0 bg-view-bg", className)} style={{ width: collapsed ? collapsedWidth : width, ...style }} {...rest} />;
});
export { LayoutRoot as Layout, Content as LayoutContent, Header as LayoutHeader, Footer as LayoutFooter, Sider as LayoutSidebar };
