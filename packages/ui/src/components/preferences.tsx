import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Save } from "../icons.js";
import { Button } from "./button.js";
import { DialogPanel } from "./overlays.js";

export function AdwaitaPreferencesGroup({ title, description, children }: {
  title?: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}) {
  return <section data-ui="adwaita-preferences-group">
    {title && <h3>{title}</h3>}
    {description && <p>{description}</p>}
    <div data-roving-list data-ui="adwaita-boxed-list">{children}</div>
  </section>;
}

export function PreferenceField({ label, help, summary, inline, fullWidth, feedback, children, kind }: {
  label: string;
  help?: ReactNode;
  summary?: ReactNode;
  inline?: boolean | undefined;
  fullWidth?: boolean | undefined;
  feedback?: ReactNode;
  children: ReactNode;
  kind?: "switch" | "combo" | "entry" | "spin" | "expander" | undefined;
}) {
  const title = label;
  const description = <>
    <span className="preference-label">{title}</span>
    {help && <span className="preference-help">{help}</span>}
  </>;
  const editor = <div className="preference-editor">
    {children}
    {feedback && <div className="preference-feedback">{feedback}</div>}
  </div>;
  if ((fullWidth || kind === "expander")) {
    return <details data-ui="adwaita-expander">
      <summary data-roving-item data-ui="preference-row" data-preference-kind="expander">
        <span className="preference-copy">{description}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      {editor}
    </details>;
  }
  return <div data-ui="preference-row" data-roving-item data-roving-editor tabIndex={0} role="group" aria-label={label}
    onKeyDown={event => {
      if (event.key === 'Enter' && event.target === event.currentTarget) {
        const control = event.currentTarget.querySelector<HTMLElement>('.preference-editor :is(input, select, textarea, button):not(:disabled)');
        if (control) {
          event.preventDefault();
          control.focus();
          if (control.matches('[role="switch"], input[type="checkbox"]')) control.click();
        }
      } else if (event.key === 'Escape' && event.target !== event.currentTarget) {
        event.preventDefault();
        event.currentTarget.focus();
      }
    }}
    data-preference-kind={kind}>
    <span className="preference-copy">{description}</span>
    {editor}
  </div>;
}

export function PreferencesFooter({ busy, dirty, canDefault, onApply, onReset, onDefaults, toolbar = false }: {
  busy: boolean;
  dirty: boolean;
  canDefault: boolean;
  onApply: () => void;
  onReset: () => void;
  onDefaults: () => void;
  toolbar?: boolean | undefined;
}) {
  if (!dirty && !busy) return null;
  const actions = <div className="preferences-footer-actions">
    {toolbar && <Button data-primary-action={dirty && !busy || undefined} variant="text" icon={<Save size={16} />}
      disabled={busy || !dirty} onPointerDown={event => event.preventDefault()} onClick={onApply}>Apply</Button>}
    <Button variant="text" disabled={busy || !canDefault} onPointerDown={event => event.preventDefault()} onClick={onDefaults}>Defaults</Button>
    <Button variant={toolbar ? "text" : "default"} disabled={busy || !dirty} onPointerDown={event => event.preventDefault()} onClick={onReset}>Reset</Button>
    {!toolbar && <Button variant="primary" disabled={busy || !dirty} onPointerDown={event => event.preventDefault()} onClick={onApply}>Apply</Button>}
  </div>;
  if (toolbar) return actions;
  return <div data-ui="preferences-footer">
    <span role="status">{busy ? "Saving…" : dirty ? "Changes pending" : "Changes save automatically"}</span>
    {actions}
  </div>;
}
