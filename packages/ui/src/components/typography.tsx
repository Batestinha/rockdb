import * as React from "react";
import { Check, Copy } from "../icons.js";
import { cn } from "../lib/cn.js";

type TextType = "secondary" | "success" | "warning" | "danger" | undefined;
export interface CopyableConfig { text?: string | undefined; tooltips?: unknown; onCopy?: (() => void) | undefined }
export interface EllipsisConfig { rows?: number | undefined; tooltip?: React.ReactNode | boolean | undefined; expandable?: boolean | "collapsible" | undefined; symbol?: React.ReactNode | ((expanded: boolean) => React.ReactNode) | undefined; onExpand?: ((event: React.MouseEvent, info: { expanded: boolean }) => void) | undefined }

interface CommonTextProps extends Omit<React.HTMLAttributes<HTMLElement>, "title"> {
  type?: TextType;
  strong?: boolean | undefined;
  italic?: boolean | undefined;
  code?: boolean | undefined;
  delete?: boolean | undefined;
  underline?: boolean | undefined;
  mark?: boolean | undefined;
  disabled?: boolean | undefined;
  copyable?: boolean | CopyableConfig | undefined;
  ellipsis?: boolean | EllipsisConfig | undefined;
  title?: string | undefined;
}

const tone: Record<NonNullable<TextType>, string> = {
  secondary: "text-dim-fg",
  success: "text-success",
  warning: "text-warning",
  danger: "text-error",
};

function textContent(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textContent).join("");
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) return textContent(node.props.children);
  return "";
}

function CopyButton({ text, onCopy }: { text: string; onCopy?: (() => void) | undefined }) {
  const [copied, setCopied] = React.useState(false);
  React.useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      data-ui="copy"
      aria-label={copied ? "Copied" : "Copy"}
      title={copied ? "Copied" : "Copy"}
      className="ui-state ms-1 inline-flex size-6 items-center justify-center rounded-full align-middle text-accent [&_svg]:size-3.5"
      onClick={(event) => {
        event.stopPropagation();
        void navigator.clipboard?.writeText(text).then(() => { setCopied(true); onCopy?.(); });
      }}
    >
      {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
    </button>
  );
}

function decorate(props: CommonTextProps, children: React.ReactNode): { className: string; content: React.ReactNode } {
  let content = children;
  if (props.code) content = <code className="rounded-xs bg-popover-bg px-1 py-0.5 font-mono text-[0.9em]">{content}</code>;
  if (props.mark) content = <mark className="bg-warning/30 text-inherit">{content}</mark>;
  if (props.delete) content = <del>{content}</del>;
  if (props.underline) content = <u>{content}</u>;
  if (props.strong) content = <strong className="font-semibold">{content}</strong>;
  if (props.italic) content = <i>{content}</i>;
  const ellipsis = props.ellipsis;
  const rows = typeof ellipsis === "object" ? ellipsis.rows ?? 1 : 1;
  const className = cn(
    props.type && tone[props.type],
    props.disabled && "opacity-38",
    ellipsis && (rows > 1 ? "overflow-hidden [display:-webkit-box] [-webkit-box-orient:vertical]" : "block max-w-full truncate"),
  );
  return { className, content };
}

function copyNode(copyable: CommonTextProps["copyable"], children: React.ReactNode): React.ReactNode {
  if (!copyable) return null;
  const config = typeof copyable === "object" ? copyable : {};
  return <CopyButton text={config.text ?? textContent(children)} onCopy={config.onCopy} />;
}

function strip<T extends CommonTextProps>(props: T) {
  const { type: _t, strong: _s, italic: _i, code: _c, delete: _d, underline: _u, mark: _m, disabled: _x, copyable: _cp, ellipsis, ...rest } = props;
  const rows = typeof ellipsis === "object" ? ellipsis.rows ?? 1 : 1;
  const style = rows > 1 ? { WebkitLineClamp: rows, ...rest.style } : rest.style;
  return { ...rest, style };
}

export interface TextProps extends CommonTextProps {}
function Text(props: TextProps) {
  const { className, content } = decorate(props, props.children);
  const { children, className: own, title, ...rest } = strip(props);
  const ellipsisTitle = props.ellipsis && title === undefined ? textContent(children) : title;
  return (
    <span data-ui="text" data-type={props.type} title={ellipsisTitle} className={cn("text-body", className, own)} {...rest}>
      {content}
      {copyNode(props.copyable, children)}
    </span>
  );
}

export interface ParagraphProps extends CommonTextProps {}
function Paragraph(props: ParagraphProps) {
  const { className, content } = decorate(props, props.children);
  const { children, className: own, ...rest } = strip(props);
  return (
    <p data-ui="paragraph" className={cn("mb-4 mt-0 text-body last:mb-0", className, own)} {...rest}>
      {content}
      {copyNode(props.copyable, children)}
    </p>
  );
}

export interface TitleProps extends CommonTextProps { level?: 1 | 2 | 3 | 4 | 5 | undefined }
const titleClass: Record<number, string> = {
  1: "text-title-1 font-bold",
  2: "text-title-2 font-bold",
  3: "text-title-3 font-bold",
  4: "text-title-4 font-bold",
  5: "text-heading font-medium",
};
function Title(props: TitleProps) {
  const { level = 1, ...textProps } = props;
  const { className, content } = decorate(textProps, props.children);
  const { children, className: own, ...rest } = strip(textProps);
  const Tag = `h${level}` as "h1";
  return (
    <Tag data-ui="title" className={cn("mb-2 mt-0 text-window-fg", titleClass[level], className, own)} {...rest}>
      {content}
      {copyNode(props.copyable, children)}
    </Tag>
  );
}

export interface LinkProps extends React.AnchorHTMLAttributes<HTMLAnchorElement> { disabled?: boolean | undefined; strong?: boolean | undefined }
function Link({ className, disabled, strong, ...rest }: LinkProps) {
  return (
    <a
      data-ui="link"
      aria-disabled={disabled || undefined}
      className={cn("text-accent no-underline hover:underline", strong && "font-semibold", disabled && "pointer-events-none opacity-38", className)}
      {...rest}
    />
  );
}

export { Text as BodyText, Title as Heading, Paragraph as BodyParagraph, Link as TextLink };
