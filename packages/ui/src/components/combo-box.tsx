import * as React from "react";
import { Select } from "@base-ui/react/select";
import { Combobox } from "@base-ui/react/combobox";
import { Check, ChevronDown, X } from "../icons.js";
import { cn } from "../lib/cn.js";
import { useFormItemControl } from "./form-context.js";
import { PortalTargetContext, usePopupZ } from "./overlays.js";

export interface ComboBoxOption {
  label?: React.ReactNode;
  value?: any;
  disabled?: boolean | undefined;
  title?: string | undefined;
  options?: readonly ComboBoxOption[] | undefined;
  className?: string | undefined;
}


export interface ComboBoxProps<V = any, O extends object = ComboBoxOption> {
  options?: readonly O[] | undefined;
  value?: V | null | undefined;
  defaultValue?: V | undefined;
  onChange?: ((value: V, option?: any) => void) | undefined;
  renderSelection?: ((props: { value: any; label: React.ReactNode }) => React.ReactNode) | undefined;
  suffixIcon?: React.ReactNode | undefined;
  variant?: "outlined" | "borderless" | "filled" | "underlined" | string | undefined;
  visibleSelectionLimit?: number | undefined;
  autoFocus?: boolean | undefined;

  title?: string | undefined;
  multiple?: boolean | undefined;
  allowCustomValues?: boolean | undefined;
  searchable?: boolean | undefined;
  clearable?: boolean | undefined;
  placeholder?: React.ReactNode | undefined;
  disabled?: boolean | undefined;
  loading?: boolean | undefined;
  searchField?: string | undefined;
  filter?: boolean | ((input: string, option?: any) => boolean) | undefined;
  onQueryChange?: ((value: string) => void) | undefined;
  query?: string | undefined;
  selectionLimit?: number | undefined;
  size?: "small" | "middle" | "large" | undefined;
  emptyMessage?: React.ReactNode | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  onFocus?: React.FocusEventHandler<HTMLElement> | undefined;
  onBlur?: React.FocusEventHandler<HTMLElement> | undefined;
  menuWidth?: boolean | number | undefined;
  renderOption?: ((option: { data: O; label: React.ReactNode; value: any }, info: { index: number }) => React.ReactNode) | undefined;
  renderMenu?: ((menu: React.ReactNode) => React.ReactNode) | undefined;
  separators?: string[] | undefined;
  prefix?: React.ReactNode | undefined;
  status?: "error" | "warning" | undefined;
  className?: string | undefined;
  style?: React.CSSProperties | undefined;
  id?: string | undefined;
  "aria-label"?: string | undefined;
  "aria-invalid"?: boolean | undefined;
  "aria-labelledby"?: string | undefined;
}

function flatten(options: readonly ComboBoxOption[]): ComboBoxOption[] {
  return options.flatMap((o) => (o.options ? flatten(o.options) : [o]));
}
function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  if (React.isValidElement<{ children?: unknown }>(node)) return textOf(node.props.children);
  return "";
}


export function ComboBox<V = any, O extends object = ComboBoxOption>(props: ComboBoxProps<V, O>) {
  const control = useFormItemControl(props);
  const {
    value, defaultValue, onChange, multiple = false, allowCustomValues, searchable, clearable, placeholder, disabled, loading,
    searchField = "value", onQueryChange, query, selectionLimit, size, emptyMessage, onOpenChange, onFocus, onBlur,
    menuWidth = true, renderMenu, separators, prefix, status, className, style, id, renderSelection, suffixIcon,
    variant, visibleSelectionLimit, autoFocus, title,
  } = control;
  const options = (control.options ?? []) as readonly ComboBoxOption[];
  const filter = control.filter as boolean | ((input: string, option?: ComboBoxOption) => boolean) | undefined;
  const renderOption = control.renderOption as ((option: { data: ComboBoxOption; label: React.ReactNode; value: any }, info: { index: number }) => React.ReactNode) | undefined;
  const container = React.useContext(PortalTargetContext).container?.();
  const popupZ = usePopupZ(50);
  const fieldRef = React.useRef<HTMLDivElement>(null);
  const flat = React.useMemo(() => flatten(options), [options]);
  const [inner, setInner] = React.useState<unknown>(defaultValue ?? (multiple ? [] : null));
  // An explicit undefined value clears a controlled field, including fields with an initial choice.
  const controlled = Object.hasOwn(props, "value");
  const raw = controlled ? value : inner;
  const selectedValues: unknown[] = multiple ? (Array.isArray(raw) ? raw : []) : raw == null ? [] : [raw];
  const [draftQuery, setQuery] = React.useState("");
  const shownQuery = query ?? draftQuery;
  const canSearch = searchable || allowCustomValues || multiple;

  const known = new Map(flat.map((o) => [o.value, o] as const));
  const tagOptions = allowCustomValues ? selectedValues.filter((v) => !known.has(v)).map((v) => ({ value: v, label: String(v) })) : [];
  const allOptions = [...flat, ...tagOptions];
  const byValue = new Map(allOptions.map((o) => [o.value, o] as const));

  const matches = (option: ComboBoxOption) => {
    if (!shownQuery || filter === false) return true;
    if (typeof filter === "function") return filter(shownQuery, option);
    const extra = (option as Record<string, unknown>)[searchField];
    const field = searchField === "value" ? `${textOf(option.label)} ${String(option.value)}` : textOf(extra ?? option.label);
    return field.toLowerCase().includes(shownQuery.toLowerCase());
  };
  const visible = allOptions.filter(matches);
  const extraTag = allowCustomValues && shownQuery && !byValue.has(shownQuery) ? [{ value: shownQuery, label: shownQuery }] : [];
  const listItems: ComboBoxOption[] = [...extraTag, ...visible];

  const emit = (next: unknown[]) => {
    if (multiple) {
      const selected = selectionLimit === undefined ? next : next.slice(0, selectionLimit);
      if (!controlled) setInner(selected);
      onChange?.(selected as V, selected.map((value) => byValue.get(value) ?? { value, label: String(value) }));
    } else {
      const selected = next[0];
      if (!controlled) setInner(selected ?? null);
      onChange?.(selected as V, selected === undefined ? undefined : byValue.get(selected));
    }
  };

  const fieldSize = size === "small" ? "small" : size === "large" ? "large" : undefined;
  const labelFor = (v: unknown) => byValue.get(v)?.label ?? String(v);
  const menu = (
    <Combobox.List className="outline-none">
      {listItems.length === 0 ? (
        <div className="px-3 py-2 text-body text-dim-fg">{loading ? "Loading…" : emptyMessage ?? "No matches"}</div>
      ) : (
        listItems.map((option, index) => (
          <Combobox.Item data-ui="select-option" key={String(option.value)} value={option.value} disabled={option.disabled || (multiple && selectionLimit !== undefined && selectedValues.length >= selectionLimit && !selectedValues.includes(option.value))}
            className="ui-menu-item" title={option.title}>
            <span className="min-w-0 flex-1 truncate">{renderOption ? renderOption({ data: option, label: option.label, value: option.value }, { index }) : option.label ?? String(option.value)}</span>
            <Combobox.ItemIndicator className="text-accent [&_svg]:size-[18px]"><Check aria-hidden /></Combobox.ItemIndicator>
          </Combobox.Item>
        ))
      )}
    </Combobox.List>
  );

  // Fixed choices use one select trigger. The editable combobox keeps its input and result list.
  if (!canSearch) {
    const chosen = selectedValues[0];
    return <Select.Root value={chosen ?? null} disabled={disabled} onOpenChange={onOpenChange}
      onValueChange={next => emit(next == null ? [] : [next])}>
      <div ref={fieldRef} data-ui="select" title={title} style={style} data-size={fieldSize}
        data-disabled={disabled || undefined} data-invalid={status === "error" || control["aria-invalid"] ? "" : undefined}
        className={cn("ui-field relative cursor-pointer gap-1", variant === "borderless" && "border-transparent", className)}>
        <Select.Trigger id={id} autoFocus={autoFocus} aria-label={control["aria-label"]} aria-labelledby={control["aria-labelledby"]}
          aria-invalid={control["aria-invalid"]} onFocus={onFocus} onBlur={onBlur}
          className="flex min-w-0 flex-1 items-center gap-2 border-0 bg-transparent py-1 text-start text-inherit outline-none">
          {prefix}
          <span className="min-w-0 flex-1 truncate">
            {selectedValues.length
              ? renderSelection ? renderSelection({ value: chosen, label: labelFor(chosen) }) : labelFor(chosen)
              : <span data-ui="select-placeholder" className="text-muted">{placeholder}</span>}
          </span>
          {suffixIcon ?? <ChevronDown size={16} aria-hidden />}
        </Select.Trigger>
        {clearable && selectedValues.length && !disabled ? <button type="button" aria-label="Clear"
          className="inline-flex size-7 shrink-0 items-center justify-center" onClick={() => {
            fieldRef.current?.querySelector("button")?.focus();
            emit([]);
          }}><X size={16} aria-hidden /></button> : null}
      </div>
      <Select.Portal container={container}>
        <Select.Positioner alignItemWithTrigger={false} anchor={fieldRef} sideOffset={4} align="start" style={{ zIndex: popupZ }}>
          <Select.Popup data-ui="select-menu" className="ui-menu outline-none"
            style={{ minWidth: "var(--anchor-width)", ...(typeof menuWidth === "number" ? { width: menuWidth } : {}) }}>
            {(() => {
              const choices = <Select.List>
                {!listItems.length && <div className="px-3 py-2">{loading ? "Loading…" : emptyMessage ?? "No matches"}</div>}
                {listItems.map((option, index) => <Select.Item key={String(option.value)} value={option.value}
                  disabled={option.disabled} title={option.title} data-ui="select-option" className="ui-menu-item">
                  <Select.ItemText className="min-w-0 flex-1 truncate">{renderOption
                    ? renderOption({ data: option, value: option.value, label: option.label }, { index })
                    : option.label ?? String(option.value)}</Select.ItemText>
                  <Select.ItemIndicator><Check size={16} aria-hidden /></Select.ItemIndicator>
                </Select.Item>)}
              </Select.List>;
              return renderMenu ? renderMenu(choices) : choices;
            })()}
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>;
  }
  return (
    <Combobox.Root
      items={listItems.map((o) => o.value)}
      multiple={multiple as true}
      value={(multiple ? selectedValues : selectedValues[0] ?? null) as never}
      onValueChange={(next: unknown) => {
        const list = multiple ? (next as unknown[]) : next === null || next === undefined ? [] : [next];
        emit(list);
        if (!multiple) setQuery("");
      }}
      inputValue={canSearch ? shownQuery : undefined as never}
      onInputValueChange={(next: string) => {
        if (separators?.length && allowCustomValues && separators.some((s) => next.includes(s))) {
          const parts = next.split(new RegExp(separators.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"))).map((p) => p.trim()).filter(Boolean);
          emit([...selectedValues, ...new Set(parts.filter((p) => !selectedValues.includes(p)))]);
          setQuery("");
          return;
        }
        setQuery(next); onQueryChange?.(next);
      }}
      itemToStringLabel={(v: unknown) => textOf(labelFor(v))}
      disabled={disabled}
      onOpenChange={(open: boolean) => { onOpenChange?.(open); if (!open) setQuery(""); }}
      filter={null}
    >
      <div
        ref={fieldRef}
        data-ui="select"


        title={title}
        className={cn("ui-field relative cursor-pointer gap-1 py-1 pe-2", variant === "borderless" && "border-transparent", variant === "filled" && "border-transparent bg-popover-bg", className)}
        data-size={fieldSize}
        data-disabled={disabled || undefined}
        data-invalid={status === "error" || control["aria-invalid"] ? "" : undefined}
        style={style}
      >
        {prefix ? <span className="flex shrink-0 text-dim-fg">{prefix}</span> : null}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        {multiple
          ? (typeof visibleSelectionLimit === "number" ? selectedValues.slice(0, visibleSelectionLimit) : selectedValues).map((v) => (
              <span key={String(v)} data-ui="select-tag" className="inline-flex h-7 max-w-full items-center gap-1 rounded-sm border border-divider ps-2 pe-1 text-control">
                <span className="truncate">{labelFor(v)}</span>
                {!disabled ? (
                  <button type="button" aria-label="Remove" className="inline-flex size-4 items-center justify-center rounded-full opacity-70 hover:opacity-100 [&_svg]:size-3"
                    onClick={(event) => { event.stopPropagation(); emit(selectedValues.filter((s) => s !== v)); }}>
                    <X aria-hidden />
                  </button>
                ) : null}
              </span>
            ))
          : null}
        {multiple && typeof visibleSelectionLimit === "number" && selectedValues.length > visibleSelectionLimit ? (
          <span className="inline-flex h-6 items-center rounded-sm bg-popover-bg px-2 text-caption">+{selectedValues.length - visibleSelectionLimit}</span>
        ) : null}
          <span className="relative flex min-w-16 flex-1">
            {!multiple && selectedValues.length && !shownQuery ? (
              <span data-ui="select-selection" aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center truncate py-1">
                {renderSelection ? renderSelection({ value: selectedValues[0], label: labelFor(selectedValues[0]) }) : labelFor(selectedValues[0])}
              </span>
            ) : null}
            <Combobox.Input
              data-ui="select-input"
              autoFocus={autoFocus}
              id={id}
              aria-label={control["aria-label"]}
              aria-labelledby={control["aria-labelledby"]}
              placeholder={selectedValues.length ? "" : typeof placeholder === "string" ? placeholder : undefined}
              className="min-w-16 flex-1 border-0 bg-transparent py-1 text-inherit outline-none"
              onFocus={onFocus as React.FocusEventHandler<HTMLInputElement>}
              onBlur={onBlur as React.FocusEventHandler<HTMLInputElement>}
            />
          </span>
        </div>
        {clearable && selectedValues.length && !disabled ? (
          <button type="button" aria-label="Clear" className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-dim-fg hover:bg-hover [&_svg]:size-4"
            onClick={(event) => { event.stopPropagation(); emit([]); setQuery(""); }}>
            <X aria-hidden />
          </button>
        ) : null}
        <Combobox.Trigger aria-hidden tabIndex={-1} className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-dim-fg [&_svg]:size-[18px]">
          {suffixIcon ?? <ChevronDown aria-hidden />}
        </Combobox.Trigger>
      </div>
      <Combobox.Portal container={container}>
        <Combobox.Positioner anchor={fieldRef} sideOffset={4} align="start" style={{ zIndex: popupZ }}>
          <Combobox.Popup
            data-ui="select-menu"
            className="ui-menu outline-none"
            style={menuWidth === true ? { width: "var(--anchor-width)" } : typeof menuWidth === "number" ? { width: menuWidth } : { minWidth: "var(--anchor-width)" }}
          >
            {renderMenu ? renderMenu(menu) : menu}
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}


export interface SuggestionInputProps<O extends ComboBoxOption = ComboBoxOption> {
  options?: readonly O[] | undefined;
  value?: string | undefined;
  onChange?: ((value: string) => void) | undefined;
  onSuggestionSelect?: ((value: string) => void) | undefined;
  filter?: boolean | ((query: string, option: O) => boolean) | undefined;
  placeholder?: string | undefined;
  className?: string | undefined;
  style?: React.CSSProperties | undefined;
  disabled?: boolean | undefined;
  id?: string | undefined;
  "aria-label"?: string | undefined;
  "aria-invalid"?: boolean | undefined;
}

export function SuggestionInput<O extends ComboBoxOption>(props: SuggestionInputProps<O>) {
  const { value, onChange, onSuggestionSelect, options = [], filter, placeholder, className, style, disabled, ...labels } = useFormItemControl(props);
  const listId = React.useId();
  const visible = options.filter((option) => {
    if (!value || filter === false) return true;
    if (typeof filter === "function") return filter(value, option);
    return textOf(option.label ?? option.value).toLowerCase().includes(value.toLowerCase());
  });
  return (
    <span data-ui="autocomplete" className={cn("ui-field", className)} style={style} data-disabled={disabled || undefined}>
      <input
        {...labels}
        list={listId}
        value={value ?? ""}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(event) => {
          const next = event.target.value;
          onChange?.(next);
          if (options.some((option) => String(option.value) === next)) onSuggestionSelect?.(next);
        }}
      />
      <datalist id={listId}>
        {visible.map((option) => <option key={String(option.value)} value={String(option.value)}>{textOf(option.label)}</option>)}
      </datalist>
    </span>
  );
}
