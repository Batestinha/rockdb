import * as React from "react";
import { createPortal } from "react-dom";
import { Dialog } from "@base-ui/react/dialog";
import { Drawer as BaseDrawer } from "@base-ui/react/drawer";
import { Popover as BasePopover } from "@base-ui/react/popover";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { X } from "../icons.js";
import { cn } from "../lib/cn.js";
import { Button, type ButtonProps } from "./button.js";

/* Shared -------------------------------------------------------------------------------------- */


export interface PortalTargetValue { container?: (() => HTMLElement) | undefined; zBase?: number | undefined }
export const PortalTargetContext = React.createContext<PortalTargetValue>({});
function usePortalContainer(): HTMLElement | undefined {
  const { container } = React.useContext(PortalTargetContext);
  return container?.();
}

export function usePopupZ(offset = 0): number {
  return (React.useContext(PortalTargetContext).zBase ?? 1000) + offset;
}

function CloseButton({ onClick, label = "Close" }: { onClick: () => void; label?: string }) {
  return (
    <button type="button" aria-label={label} onClick={onClick}
      className="ui-state inline-flex size-10 shrink-0 items-center justify-center rounded-full text-dim-fg [&_svg]:size-5">
      <X aria-hidden />
    </button>
  );
}

export interface DialogPanelProps {
  open?: boolean | undefined;
  title?: React.ReactNode | undefined;
  onDismiss?: (() => void) | undefined;
  actions?: React.ReactNode;
  width?: number | string | undefined;
  closable?: boolean | undefined;
  dismissOnOutsidePress?: boolean | undefined;
  unmountOnClose?: boolean | undefined;
  onClosed?: (() => void) | undefined;
  className?: string | undefined;
  rootClassName?: string | undefined;
  zIndex?: number | undefined;
  bodyStyle?: React.CSSProperties | undefined;
  alertDialog?: boolean | undefined;
  descriptionId?: string | undefined;
  initialFocus?: React.ComponentProps<typeof Dialog.Popup>["initialFocus"];
  finalFocus?: React.ComponentProps<typeof Dialog.Popup>["finalFocus"];
  children?: React.ReactNode;
}

export function DialogPanel({
  open = false, title, onDismiss, actions, width = 520, closable = true, dismissOnOutsidePress = true,
  unmountOnClose, onClosed, className, rootClassName, zIndex, bodyStyle, alertDialog, initialFocus, finalFocus, descriptionId, children,
}: DialogPanelProps) {
  const container = usePortalContainer();
  const base = usePopupZ();
  const layer = zIndex ?? base;
  return (
    <Dialog.Root modal
      open={open}
      onOpenChange={(next, details) => {
        if (next) return;
        if (!dismissOnOutsidePress && details.reason === "outside-press") { details.cancel(); return; }
        onDismiss?.();
      }}
      onOpenChangeComplete={(isOpen) => { if (!isOpen) onClosed?.(); }}
    >
      <Dialog.Portal keepMounted={!unmountOnClose} container={container}>
        <Dialog.Backdrop className={cn("ui-backdrop", rootClassName)} style={{ zIndex: layer }} />
        <Dialog.Popup
          aria-modal="true"
          {...(initialFocus ? { initialFocus } : {})}
          {...(finalFocus ? { finalFocus } : {})}
          {...(descriptionId ? { "aria-describedby": descriptionId } : {})}
          data-ui="modal"
          data-adwaita-alert-dialog={alertDialog || undefined}
          {...(alertDialog ? { role: "alertdialog" } : {})}
          className={cn(
            "fixed left-1/2 top-1/2 flex max-h-[calc(100dvh-48px)] w-[calc(100vw-48px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl bg-popover-bg text-window-fg",
            "outline-none",
            rootClassName, className,
          )}
          style={{ maxWidth: typeof width === "number" ? `${width}px` : width, zIndex: layer + 1 }}
        >
          <div className={cn("flex items-start gap-2 px-6 pt-6 max-sm:px-4 max-sm:pt-2", closable && "pe-16 max-sm:pe-14")}>
            {title ? <Dialog.Title data-ui="modal-title" className="m-0 min-w-0 flex-1 text-title-3 max-sm:pt-2 max-sm:text-title-4">{title}</Dialog.Title> : <span className="flex-1" />}
          </div>
          <div data-ui="modal-body" className="min-h-0 flex-1 overflow-auto px-6 py-4 text-body text-window-fg max-sm:px-4" style={bodyStyle}>
            {children}
          </div>
          {actions != null && actions !== false ? (
            <div data-ui="modal-footer" className="flex flex-wrap items-center justify-end gap-2 px-6 pb-6 max-sm:px-4 max-sm:pb-4">{actions}</div>
          ) : null}
          {closable ? <span data-ui="modal-close" className="absolute end-4 top-4 max-sm:end-2 max-sm:top-[calc(env(safe-area-inset-top)+4px)]"><CloseButton onClick={() => onDismiss?.()} /></span> : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

interface ConfirmationAction extends Omit<ButtonProps, "children" | "onClick"> {
  label?: React.ReactNode;
  onPress?: ((event: React.MouseEvent<HTMLButtonElement>) => unknown) | undefined;
}

interface ConfirmationButtonsProps {
  confirm?: ConfirmationAction | undefined;
  cancelLabel?: React.ReactNode;
  cancelButton?: Omit<ButtonProps, "children" | "onClick"> | undefined;
  onDismiss?: (() => void) | undefined;
  singleAction?: boolean | undefined;
}

function ConfirmationButtons({ confirm, cancelLabel = "Cancel", cancelButton, onDismiss, singleAction }: ConfirmationButtonsProps) {
  const { label = "OK", onPress, ...button } = confirm ?? {};
  return <>
    {!singleAction && <Button variant="text" onClick={onDismiss} {...cancelButton}>{cancelLabel}</Button>}
    <Button variant="primary" onClick={onPress} {...button}>{label}</Button>
  </>;
}

export interface ConfirmationDialogProps extends Omit<DialogPanelProps, "actions">, ConfirmationButtonsProps {}

export function ConfirmationDialog({ confirm, cancelLabel, cancelButton, singleAction, onDismiss, ...panel }: ConfirmationDialogProps) {
  const descriptionId = React.useId();
  const body = React.useRef<HTMLDivElement>(null);
  return <DialogPanel {...panel} onDismiss={onDismiss} descriptionId={panel.descriptionId ?? descriptionId}
    children={<div ref={body} id={descriptionId}>{panel.children}</div>}
    initialFocus={panel.initialFocus ?? (() => body.current?.closest('[data-ui="modal"]')?.querySelector<HTMLElement>('[data-ui="modal-footer"] button:enabled') ?? true)}
    actions={<ConfirmationButtons confirm={confirm} cancelLabel={cancelLabel} cancelButton={cancelButton}
      onDismiss={onDismiss} singleAction={singleAction} />} />;
}

export interface AlertDialogOptions extends Omit<ConfirmationButtonsProps, "confirm" | "onDismiss" | "singleAction"> {
  title?: React.ReactNode;
  content?: React.ReactNode;
  confirm?: (Omit<ConfirmationAction, "onPress"> & { onPress?: (() => unknown) | undefined }) | undefined;
  onDismiss?: (() => unknown) | undefined;
  closable?: boolean | undefined;
  actions?: React.ReactNode;
  className?: string | undefined;
  width?: number | string | undefined;
  dismissOnOutsidePress?: boolean | undefined;
}

interface ConfirmEntry extends AlertDialogOptions { id: number; singleAction: boolean; resolve: (ok: boolean) => void }
type ConfirmHandle = { destroy: () => void; update: (options: AlertDialogOptions) => void; then: (resolve: (ok: boolean) => void) => Promise<void> };

const confirmStore = (() => {
  let entries: ConfirmEntry[] = [];
  const listeners = new Set<() => void>();
  let id = 0;
  const emit = () => { for (const l of listeners) l(); };
  return {
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
    get: () => entries,
    open(options: AlertDialogOptions, singleAction: boolean): ConfirmHandle {
      const entryId = ++id;
      let resolve!: (ok: boolean) => void;
      const promise = new Promise<boolean>((r) => (resolve = r));
      entries = [...entries, { ...options, id: entryId, resolve, singleAction }];
      emit();
      ensureHost();
      return {
        destroy: () => { entries = entries.filter((e) => e.id !== entryId); resolve(false); emit(); },
        update: (next) => { entries = entries.map((e) => (e.id === entryId ? { ...e, ...next } : e)); emit(); },
        then: (r) => promise.then(r),
      };
    },
    close(entryId: number) { entries = entries.filter((e) => e.id !== entryId); emit(); },
  };
})();

function ConfirmDialogs() {
  const entries = React.useSyncExternalStore(confirmStore.subscribe, confirmStore.get, confirmStore.get);
  return (
    <>
      {entries.map((entry) => <ConfirmDialog key={entry.id} entry={entry} />)}
    </>
  );
}
function ConfirmDialog({ entry }: { entry: ConfirmEntry }) {
  const [busy, setBusy] = React.useState(false);
  const finish = async (accepted: boolean) => {
    if (busy) return;
    const action = accepted ? entry.confirm?.onPress : entry.onDismiss;
    if (action) {
      try { setBusy(true); await action(); } catch { setBusy(false); return; }
    }
    entry.resolve(accepted);
    confirmStore.close(entry.id);
  };
  return <DialogPanel
    open alertDialog title={entry.title}
    onDismiss={() => void finish(false)}
    className={entry.className}
    width={entry.width ?? 416}
    dismissOnOutsidePress={entry.dismissOnOutsidePress ?? false}
    closable={entry.closable ?? false}
    actions={entry.actions === undefined ? <ConfirmationButtons
      confirm={{ ...entry.confirm, busy, onPress: () => void finish(true) }}
      cancelLabel={entry.cancelLabel} cancelButton={entry.cancelButton}
      onDismiss={() => void finish(false)} singleAction={entry.singleAction}
    /> : entry.actions}
    unmountOnClose
  >
    {entry.content}
  </DialogPanel>;
}

type ToastTone = "success" | "error" | "info" | "warning";

export interface ToastOptions {
  tone?: ToastTone | undefined;
  text: React.ReactNode;
  detail?: React.ReactNode;
  actions?: React.ReactNode;
  id?: string | undefined;
  timeoutMs?: number | undefined;
}

interface Toast extends ToastOptions {
  id: string;
  tone: ToastTone;
  timer?: ReturnType<typeof setTimeout>;
}

const toastStore = (() => {
  let toasts: Toast[] = [];
  const listeners = new Set<() => void>();
  let seq = 0;
  const emit = () => { for (const listener of listeners) listener(); };
  const dispose = (toast: Toast) => clearTimeout(toast.timer);
  const dismiss = (toast: Toast) => {
    dispose(toast);
    toasts = toasts.filter(entry => entry !== toast);
    emit();
  };
  return {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    get: () => toasts,
    show(options: ToastOptions) {
      const id = options.id ?? `toast-${++seq}`;
      const toast: Toast = { ...options, id, tone: options.tone ?? "info" };
      const previous = toasts.filter(entry => entry.id !== id).slice(-4);
      for (const entry of toasts) if (!previous.includes(entry)) dispose(entry);
      toasts = [...previous, toast];
      const timeout = options.timeoutMs ?? 3_000;
      if (timeout > 0) toast.timer = setTimeout(() => dismiss(toast), timeout);
      emit();
      ensureHost();
    },
    dismiss,
  };
})();

function ToastCard({ toast }: { toast: Toast }) {
  return <div data-ui="toast" data-type={toast.tone} role={toast.tone === "error" ? "alert" : "status"}
    className="pointer-events-auto flex min-w-0 items-start gap-3 px-4 py-3 text-body [&_svg]:mt-0.5 [&_svg]:size-5 [&_svg]:shrink-0">
    <div className="min-w-0 flex-1">
      <div className={cn(toast.detail ? "font-medium" : "")}>{toast.text}</div>
      {toast.detail ? <div className="mt-1 opacity-80">{toast.detail}</div> : null}
    </div>
    {toast.actions && <div data-adwaita-toast-actions>{toast.actions}</div>}
    <button type="button" aria-label="Dismiss" className="-me-1 opacity-70 hover:opacity-100 [&_svg]:size-4"
      onClick={() => toastStore.dismiss(toast)}><X aria-hidden className="mt-0" /></button>
  </div>;
}

function Toasts() {
  const toasts = React.useSyncExternalStore(toastStore.subscribe, toastStore.get, toastStore.get);
  const passive = toasts.slice(-1);
  return <>
    {passive.length > 0 && <div data-ui="toasts" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-0 z-[900] flex flex-col items-center gap-2 p-4 pb-[max(16px,env(safe-area-inset-bottom))]">
      {passive.map(toast => <ToastCard key={toast.id} toast={toast} />)}
    </div>}
  </>;
}

/* A single host for confirm dialogs and toasts, mounted on first use. */
let hostMounted = false;
let hostElement: HTMLElement | null = null;
const hostListeners = new Set<() => void>();
function ensureHost() {
  if (hostMounted || typeof document === "undefined") return;
  hostMounted = true;
  hostElement = document.createElement("div");
  hostElement.setAttribute("data-ui-host", "");
  document.body.appendChild(hostElement);
  for (const l of hostListeners) l();
}

export function OverlayHost() {
  const [, force] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => { hostListeners.add(force); ensureHost(); return () => { hostListeners.delete(force); }; }, []);
  if (!hostElement) return null;
  return createPortal(<div data-ui=""><ConfirmDialogs /><Toasts /></div>, hostElement);
}

export const toast = {
  post: (options: ToastOptions) => toastStore.show(options),
  success: (text: React.ReactNode) => toastStore.show({ tone: "success", text }),
  error: (text: React.ReactNode) => toastStore.show({ tone: "error", text }),
  info: (text: React.ReactNode) => toastStore.show({ text }),
  warning: (text: React.ReactNode) => toastStore.show({ tone: "warning", text }),
};

export const dialogs = {
  confirm: (options: AlertDialogOptions) => confirmStore.open(options, false),
  show: (options: AlertDialogOptions) => confirmStore.open(options, true),
};

/* Drawer -------------------------------------------------------------------------------------- */

export interface DrawerPanelProps {
  open?: boolean | undefined;
  onDismiss?: (() => void) | undefined;
  title?: React.ReactNode | undefined;
  headerActions?: React.ReactNode | undefined;
  actions?: React.ReactNode | undefined;
  side?: "left" | "right" | "top" | "bottom" | undefined;
  width?: number | string | undefined;
  height?: number | string | undefined;
  /** Bottom sheet stops, as fractions of the viewport height (0–1) or pixel values. */
  snapPoints?: Array<number | string> | undefined;
  unmountOnClose?: boolean | undefined;
  dismissOnOutsidePress?: boolean | undefined;
  modal?: boolean | undefined;
  closable?: boolean | undefined;
  zIndex?: number | undefined;
  className?: string | undefined;
  rootClassName?: string | undefined;
  id?: string | undefined;
  styles?: { body?: React.CSSProperties | undefined } | undefined;
  children?: React.ReactNode;
}


export function DrawerPanel({ open = false, onDismiss, title, headerActions, actions, side = "right", width = 378, height, snapPoints, unmountOnClose,
  dismissOnOutsidePress = true, modal = true, closable = true, zIndex, className, rootClassName, id, styles, children }: DrawerPanelProps) {
  const container = usePortalContainer();
  const base = usePopupZ();
  const layer = zIndex ?? base;
  const phone = useMediaQuery("(max-width: 599px)");
  const keepMounted = !unmountOnClose;
  const isSheet = side === "bottom" || side === "top";
  const size = isSheet ? { height: height ?? (phone ? "auto" : 378), maxHeight: "calc(100dvh - 48px)" } : { width: typeof width === "number" ? `min(${width}px, 100vw)` : width };
  return (
    <BaseDrawer.Root
      open={open}
      modal={modal}
      swipeDirection={side === "bottom" ? "down" : side === "top" ? "up" : side === "left" ? "left" : "right"}
      {...(snapPoints && side === "bottom" ? { snapPoints: snapPoints as never } : {})}
      onOpenChange={(next, details) => {
        if (next) return;
        if (!dismissOnOutsidePress && details.reason === "outside-press") { details.cancel(); return; }
        onDismiss?.();
      }}
    >
      <BaseDrawer.Portal keepMounted={keepMounted} container={container}>
        {modal ? <BaseDrawer.Backdrop className={cn("ui-backdrop", rootClassName)} style={{ zIndex: layer }} /> : null}
        <BaseDrawer.Viewport className="fixed inset-0 pointer-events-none" style={{ zIndex: layer + 1 }}>
          <BaseDrawer.Popup aria-modal={modal || undefined}
            id={id}
            data-ui="drawer"
            data-placement={side}
            className={cn(
              "pointer-events-auto fixed flex flex-col bg-view-bg text-window-fg outline-none",
              side === "right" && "inset-y-0 right-0 rounded-s-lg",
              side === "left" && "inset-y-0 left-0 rounded-e-lg",
              side === "bottom" && "inset-x-0 bottom-0 rounded-t-xl pb-[env(safe-area-inset-bottom)]",
              side === "top" && "inset-x-0 top-0 rounded-b-xl",
              rootClassName, className,
            )}
            style={size}
          >
            {side === "bottom" ? <div aria-hidden className="mx-auto mt-4 mb-1 h-1 w-8 shrink-0 rounded-full bg-dim-fg/40" /> : null}
            {title || headerActions || closable ? (
              <div className="flex items-center gap-2 px-6 pt-4 pb-2 max-sm:px-4">
                {title ? <BaseDrawer.Title data-ui="drawer-title" className="m-0 min-w-0 flex-1 text-title-4">{title}</BaseDrawer.Title> : <span className="flex-1" />}
                {headerActions}
                {closable ? <span data-ui="drawer-close" className="contents"><CloseButton onClick={() => onDismiss?.()} /></span> : null}
              </div>
            ) : null}
            <BaseDrawer.Content data-ui="drawer-body" className="min-h-0 flex-1 overflow-auto px-6 py-2 max-sm:px-4" style={styles?.body}>{children}</BaseDrawer.Content>
            {actions ? <div className="flex flex-wrap items-center justify-end gap-2 border-t border-divider px-6 py-3 max-sm:px-4">{actions}</div> : null}
          </BaseDrawer.Popup>
        </BaseDrawer.Viewport>
      </BaseDrawer.Portal>
    </BaseDrawer.Root>
  );
}

export function useMediaQuery(query: string): boolean {
  const subscribe = React.useCallback((notify: () => void) => {
    const list = window.matchMedia(query);
    list.addEventListener("change", notify);
    return () => list.removeEventListener("change", notify);
  }, [query]);
  return React.useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);
}

/* Tooltip ------------------------------------------------------------------------------------- */

type Placement = "top" | "bottom" | "left" | "right" | "topLeft" | "topRight" | "bottomLeft" | "bottomRight" | "leftTop" | "rightTop" | undefined;
function splitPlacement(p: Placement): { side: "top" | "bottom" | "left" | "right"; align: "start" | "center" | "end" } {
  if (!p) return { side: "top", align: "center" };
  const side = (p.startsWith("top") ? "top" : p.startsWith("bottom") ? "bottom" : p.startsWith("left") ? "left" : "right") as "top";
  const align = /Left$|Top$/.test(p) ? "start" : /Right$|Bottom$/.test(p) ? "end" : "center";
  return { side, align };
}

export interface TooltipProps { title?: React.ReactNode | undefined; placement?: Placement; children?: React.ReactNode; className?: string | undefined; open?: boolean | undefined }

export function Tooltip({ title, placement, children, className, open }: TooltipProps) {
  const container = usePortalContainer();
  const z = usePopupZ(100);
  if (title === undefined || title === null || title === "") return <>{children}</>;
  const { side, align } = splitPlacement(placement);
  const child = React.isValidElement(children) ? children : <span>{children}</span>;
  return (
    <BaseTooltip.Provider delay={500}>
      <BaseTooltip.Root {...(open !== undefined ? { open } : {})}>
        <BaseTooltip.Trigger data-explicit-tooltip="" render={child as React.ReactElement<Record<string, unknown>>} />
        <BaseTooltip.Portal container={container}>
          <BaseTooltip.Positioner side={side} align={align} sideOffset={6} style={{ zIndex: z }}>
            <BaseTooltip.Popup data-ui="tooltip" className={cn("max-w-xs rounded-xs bg-window-fg px-2 py-1 text-body-small text-window-bg", className)}>{title}</BaseTooltip.Popup>
          </BaseTooltip.Positioner>
        </BaseTooltip.Portal>
      </BaseTooltip.Root>
    </BaseTooltip.Provider>
  );
}

/* Popover ------------------------------------------------------------------------------------- */

export interface PopoverProps {
  content?: React.ReactNode | undefined;
  title?: React.ReactNode | undefined;
  trigger?: "click" | "hover" | "focus" | Array<"click" | "hover" | "focus"> | undefined;
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  placement?: Placement;
  overlayClassName?: string | undefined;
  classNames?: { root?: string | undefined; body?: string | undefined } | undefined;
  children?: React.ReactNode;
}
export function Popover({ content, title, trigger = "hover", open, onOpenChange, placement = "bottom", overlayClassName, classNames, children }: PopoverProps) {
  const container = usePortalContainer();
  const z = usePopupZ(50);
  const { side, align } = splitPlacement(placement);
  const hover = trigger === "hover" || (Array.isArray(trigger) && trigger.includes("hover"));
  const focus = trigger === "focus" || (Array.isArray(trigger) && trigger.includes("focus"));
  const [visible, setVisible] = React.useState(false);
  const change = (next: boolean) => {
    if (open === undefined) setVisible(next);
    onOpenChange?.(next);
  };
  const child = React.isValidElement(children) ? children : <span>{children}</span>;
  return (
    <BasePopover.Root open={open ?? visible} onOpenChange={change}>
      <BasePopover.Trigger openOnHover={hover} render={child as React.ReactElement<Record<string, unknown>>} nativeButton={false}
        onFocus={focus ? event => {
          // A pointer press already toggles the popup through Base UI.
          if (!event.currentTarget.matches(":active")) change(true);
        } : undefined}
        onBlur={focus ? () => change(false) : undefined} />
      <BasePopover.Portal container={container}>
        <BasePopover.Positioner side={side} align={align} sideOffset={8} style={{ zIndex: z }}>
          <BasePopover.Popup initialFocus={focus ? false : undefined} finalFocus={focus ? false : undefined} data-ui="popover" className={cn("ui-popup max-w-[min(420px,calc(100vw-16px))] rounded-md p-4 outline-none", overlayClassName, classNames?.root)}>
            {title ? <BasePopover.Title data-ui="popover-title" className="m-0 mb-2 text-row-heading">{title}</BasePopover.Title> : null}
            <div className={cn("text-body", classNames?.body)}>{content}</div>
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}

/* Popconfirm ---------------------------------------------------------------------------------- */

export interface ConfirmActionProps {
  title?: React.ReactNode;
  detail?: React.ReactNode;
  confirm?: ConfirmationAction | undefined;
  cancelLabel?: React.ReactNode;
  onDismiss?: (() => void) | undefined;
  disabled?: boolean | undefined;
  children?: React.ReactNode;
}

export function ConfirmAction({ title, detail, confirm, cancelLabel, onDismiss, disabled, children }: ConfirmActionProps) {
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  if (disabled) return <>{children}</>;
  const child = React.isValidElement(children) ? children : <button type="button">{children}</button>;
  const trigger = child as React.ReactElement<Pick<React.HTMLAttributes<HTMLElement>, "aria-haspopup" | "onClick">>;
  const dismiss = () => {
    if (busy) return;
    onDismiss?.();
    setOpen(false);
  };
  const submit = async (event: React.MouseEvent<HTMLButtonElement>) => {
    if (busy) return;
    setBusy(true);
    try {
      await confirm?.onPress?.(event);
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };
  return <>
    {React.cloneElement(trigger, {
      "aria-haspopup": "dialog",
      onClick: (event: React.MouseEvent<HTMLElement>) => {
        trigger.props.onClick?.(event);
        if (!event.defaultPrevented) setOpen(true);
      },
    })}
    <ConfirmationDialog alertDialog open={open} title={title} width={416} closable={false} dismissOnOutsidePress={false}
      onDismiss={dismiss} cancelLabel={cancelLabel} confirm={{ ...confirm, busy, onPress: submit }} unmountOnClose>
      {detail}
    </ConfirmationDialog>
  </>;
}

/* Action menu ------------------------------------------------------------------------------------ */

export interface ActionMenuItem {
  key: string | number;
  label?: React.ReactNode | undefined;
  icon?: React.ReactNode | undefined;
  disabled?: boolean | undefined;
  danger?: boolean | undefined;
  type?: "divider" | "group" | undefined;
  children?: ActionMenuItem[] | undefined;
  onClick?: ((info: { key: string }) => void) | undefined;
  title?: string | undefined;
}
type MenuAction = (key: string, event: React.SyntheticEvent) => void;

export interface ActionMenuProps {
  actions: readonly (ActionMenuItem | null | false | undefined)[];
  onAction?: MenuAction | undefined;
  selectedActions?: readonly string[] | undefined;
  activation?: "click" | "hover" | "manual" | undefined;
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  disabled?: boolean | undefined;
  placement?: Placement;
  menuClassName?: string | undefined;
  children?: React.ReactNode;
}
function renderActionMenuItems(items: ActionMenuProps["actions"], onClick: (key: string, item: ActionMenuItem, event: React.SyntheticEvent) => void, selected: readonly string[], z: number): React.ReactNode {
  return items.map((item, index) => {
    if (!item) return null;
    if (item.type === "divider") return <BaseMenu.Separator key={`d-${index}`} className="my-2 h-px bg-divider" />;
    if (item.type === "group") {
      return (
        <BaseMenu.Group key={item.key}>
          <BaseMenu.GroupLabel className="px-3 py-1 text-caption text-dim-fg">{item.label}</BaseMenu.GroupLabel>
          {renderActionMenuItems(item.children ?? [], onClick, selected, z)}
        </BaseMenu.Group>
      );
    }
    if (item.children?.length) {
      return (
        <BaseMenu.SubmenuRoot key={item.key}>
          <BaseMenu.SubmenuTrigger className="ui-menu-item">{item.icon}<span className="flex-1">{item.label}</span></BaseMenu.SubmenuTrigger>
          <BaseMenu.Portal>
            <BaseMenu.Positioner sideOffset={4} style={{ zIndex: z }}><BaseMenu.Popup className="ui-menu outline-none">{renderActionMenuItems(item.children, onClick, selected, z + 10)}</BaseMenu.Popup></BaseMenu.Positioner>
          </BaseMenu.Portal>
        </BaseMenu.SubmenuRoot>
      );
    }
    return (
      <BaseMenu.Item data-ui="dropdown-item" key={item.key} disabled={item.disabled} aria-current={selected.includes(String(item.key)) || undefined} title={item.title} className={cn("ui-menu-item [&_svg]:size-[18px] [&_svg]:shrink-0", item.danger && "text-error")}
        onClick={(event: React.MouseEvent) => onClick(String(item.key), item, event)}>
        {item.icon}
        <span className="min-w-0 flex-1">{item.label}</span>
      </BaseMenu.Item>
    );
  });
}
function SheetActionMenuItems({ items, choose, selected }: { items: ActionMenuProps["actions"]; choose: (item: ActionMenuItem, event: React.SyntheticEvent) => void; selected: readonly string[] }) {
  return items.map((item, index) => {
    if (!item) return null;
    if (item.type === "divider") return <hr key={`divider-${index}`} className="border-divider" />;
    if (item.type === "group") return <div key={item.key} role="group">
      <div className="px-3 py-1 text-caption text-dim-fg">{item.label}</div>
      <SheetActionMenuItems items={item.children ?? []} choose={choose} selected={selected} />
    </div>;
    if (item.children?.length) return <details key={item.key}>
      <summary className="ui-menu-item cursor-pointer">{item.icon}{item.label}</summary>
      <div className="ps-4"><SheetActionMenuItems items={item.children} choose={choose} selected={selected} /></div>
    </details>;
    return <button key={item.key} type="button" role="menuitem" aria-current={selected.includes(String(item.key)) || undefined} disabled={item.disabled} data-ui="dropdown-item"
      className={cn("ui-menu-item w-full text-start", item.danger && "text-error")}
      onClick={event => choose(item, event)}>{item.icon}{item.label}</button>;
  });
}

function MenuSheet({ actions, onAction, selectedActions = [], activation, open, onOpenChange, menuClassName, children }: ActionMenuProps) {
  const [uncontrolled, setUncontrolled] = React.useState(false);
  const visible = open ?? uncontrolled;
  const setOpen = (next: boolean) => {
    if (open === undefined) setUncontrolled(next);
    onOpenChange?.(next);
  };
  const child = React.isValidElement(children) ? children : <button type="button">{children}</button>;
  const target = child as React.ReactElement<{
    onClick?: ((event: React.MouseEvent) => void) | undefined; "aria-haspopup"?: "dialog"; "aria-expanded"?: boolean;
  }>;
  return <>
    {activation === "manual" ? child : React.cloneElement(target, {
      "aria-haspopup": "dialog",
      "aria-expanded": visible,
      onClick: event => { target.props.onClick?.(event); if (!event.defaultPrevented) setOpen(!visible); },
    })}
    <DrawerPanel open={visible} onDismiss={() => setOpen(false)} side="bottom" height="auto" unmountOnClose
      className={menuClassName} title={typeof document !== "undefined" && document.documentElement.lang.startsWith("pt") ? "Ações" : "Actions"}>
      <div role="menu"><SheetActionMenuItems items={actions} selected={selectedActions} choose={(item, event) => {
        const key = String(item.key);
        item.onClick?.({ key });
        onAction?.(key, event);
        setOpen(false);
      }} /></div>
    </DrawerPanel>
  </>;
}

export function ActionMenu({ actions, onAction, selectedActions = [], activation = "click", open, onOpenChange, disabled, placement = "bottomLeft", menuClassName, children }: ActionMenuProps) {
  const phone = useMediaQuery("(max-width: 599px)");
  const container = usePortalContainer();
  const z = usePopupZ(50);
  const { side, align } = splitPlacement(placement);
  const child = React.isValidElement(children) ? children : <span>{children}</span>;
  if (disabled) return <>{children}</>;
  if (phone) return <MenuSheet
    actions={actions} onAction={onAction} selectedActions={selectedActions} activation={activation}
    open={open} onOpenChange={onOpenChange} menuClassName={menuClassName}>{children}</MenuSheet>;
  return (
    <BaseMenu.Root {...(open !== undefined ? { open } : {})} onOpenChange={(next) => onOpenChange?.(next)}>
      <BaseMenu.Trigger openOnHover={activation === "hover"} render={child as React.ReactElement<Record<string, unknown>>} nativeButton={false} />
      <BaseMenu.Portal container={container}>
        <BaseMenu.Positioner side={side} align={align} sideOffset={4} style={{ zIndex: z }}>
          <BaseMenu.Popup data-ui="dropdown" className={cn("ui-menu outline-none", menuClassName)}>
            {renderActionMenuItems(actions, (key, item, event) => { item.onClick?.({ key }); onAction?.(key, event); }, selectedActions, z + 10)}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}
