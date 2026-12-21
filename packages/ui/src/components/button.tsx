import * as React from "react";
import { Loader2 } from "lucide-react";
import { cn } from "../lib/cn.js";
export type ButtonVariant = "primary" | "default" | "dashed" | "text" | "link" | "tonal";
export type ButtonSize = "small" | "middle" | "large";

export interface ButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  icon?: React.ReactNode | undefined;
  busy?: boolean | undefined;
  destructive?: boolean | undefined;
  fullWidth?: boolean | undefined;
  flat?: boolean | undefined;

  type?: "button" | "submit" | "reset" | undefined;
  href?: string | undefined;
  target?: string | undefined;
  rel?: string | undefined;
  circular?: boolean | undefined;
  pill?: boolean | undefined;
}

export const Button = React.forwardRef<HTMLButtonElement | HTMLAnchorElement, ButtonProps>(function Button(
  { variant = "default", size = "middle", icon, busy, destructive = false, fullWidth, flat = false, type = "button", href, target, rel,
    circular, pill, className, children, disabled, onClick, ...rest },
  ref,
) {
  const onlyIcon = !!icon && (children === undefined || children === null || children === false || children === "");
  const classes = cn("adw-button", fullWidth && "w-full", flat && "adw-flat",
    circular && "adw-circular", pill && "adw-pill", className);
  const content = (
    <>
      {busy ? <Loader2 aria-hidden className="shrink-0" /> : icon}
      {onlyIcon ? null : children}
    </>
  );
  if (href !== undefined) {
    return (
      <a
        ref={ref as React.Ref<HTMLAnchorElement>}
        data-ui="button"
        data-variant={variant}
        data-destructive={destructive || undefined}
        data-icon-only={onlyIcon || undefined}
        data-size={size}
        href={disabled || busy ? undefined : href}
        aria-busy={busy || undefined}
        target={target}
        rel={rel}
        aria-disabled={disabled || busy || undefined}
        className={classes}
        onClick={disabled || busy ? undefined : onClick as React.MouseEventHandler<HTMLAnchorElement> | undefined}
        {...(rest as React.AnchorHTMLAttributes<HTMLAnchorElement>)}
      >
        {content}
      </a>
    );
  }
  return (
    <button
      ref={ref as React.Ref<HTMLButtonElement>}
      data-ui="button"
      data-variant={variant}
      data-destructive={destructive || undefined}
      data-icon-only={onlyIcon || undefined}
      data-size={size}
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={classes}
      onClick={onClick}
      {...rest}
    >
      {content}
    </button>
  );
});
