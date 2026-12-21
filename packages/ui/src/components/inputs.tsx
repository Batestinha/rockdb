import * as React from "react";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { Eye, EyeOff } from "lucide-react";
import { Check, Search as SearchIcon, X, Minus, Plus } from "../icons.js";
import { cn } from "../lib/cn.js";
import { useFormItemControl } from "./form-context.js";

type Size = "small" | "middle" | "large" | undefined;
const fieldSize = (size: Size) => (size === "small" ? "small" : size === "large" ? "large" : undefined);

/* Input --------------------------------------------------------------------------------------- */


export interface InputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "size" | "prefix"> {
  size?: Size;
  prefix?: React.ReactNode | undefined;
  suffix?: React.ReactNode | undefined;
  allowClear?: boolean | undefined;
  leadingAddon?: React.ReactNode | undefined;
  trailingAddon?: React.ReactNode | undefined;
  status?: "error" | "warning" | undefined;
  onEnter?: ((event: React.KeyboardEvent<HTMLInputElement>) => void) | undefined;
  showCount?: boolean | undefined;
  count?: TextCount | undefined;
}


export interface TextCount { max?: number | undefined; strategy?: ((text: string) => number) | undefined; show?: boolean | undefined }

function countLabel(text: string, showCount: boolean | undefined, count: TextCount | undefined, maxLength: number | undefined): string | null {
  if (!(showCount || count?.show)) return null;
  const length = count?.strategy ? count.strategy(text) : text.length;
  const max = count?.max ?? maxLength;
  return max === undefined ? String(length) : `${length} / ${max}`;
}


function useCountedText<E extends HTMLInputElement | HTMLTextAreaElement>(
  value: unknown, defaultValue: unknown, onChange: React.ChangeEventHandler<E> | undefined,
): [string, React.ChangeEventHandler<E>] {
  const [typed, setTyped] = React.useState(() => (defaultValue === undefined || defaultValue === null ? "" : String(defaultValue)));
  const handle = React.useCallback<React.ChangeEventHandler<E>>((event) => { setTyped(event.target.value); onChange?.(event); }, [onChange]);
  return [value === undefined || value === null ? typed : String(value), handle];
}

function setNativeValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const InputBase = React.forwardRef<HTMLInputElement, InputProps>(function Input(props, ref) {
  const control = useFormItemControl(props);
  const { size, prefix, suffix, allowClear, leadingAddon, trailingAddon, status, onEnter, onKeyDown, className, style, disabled, showCount, count, maxLength, ...rest } = control;
  const inner = React.useRef<HTMLInputElement>(null);
  React.useImperativeHandle(ref, () => inner.current!);
  const value = rest.value === undefined || rest.value === null ? undefined : String(rest.value);
  const [countedText, handleChange] = useCountedText<HTMLInputElement>(rest.value, rest.defaultValue, rest.onChange);
  const field = (
    <span
      data-ui="input"


      className={cn("ui-field", leadingAddon || trailingAddon ? "min-w-0 flex-1 rounded-none first:rounded-s-xs last:rounded-e-xs" : "", className)}
      data-size={fieldSize(size)}
      data-disabled={disabled || undefined}
      data-invalid={status === "error" || control["aria-invalid"] ? "" : undefined}
      style={leadingAddon || trailingAddon ? undefined : style}
    >
      {prefix ? <span className="flex shrink-0 text-dim-fg [&_svg]:size-5">{prefix}</span> : null}
      <input
        ref={inner}
        disabled={disabled}
        maxLength={maxLength}
        onKeyDown={(event) => { onKeyDown?.(event); if (event.key === "Enter") onEnter?.(event); }}
        {...rest}
        onChange={handleChange}
        value={value ?? (rest.value === null ? "" : undefined)}
      />
      {allowClear && value ? (
        <button type="button" data-ui="input-clear" aria-label="Clear" tabIndex={-1} className="flex shrink-0 text-dim-fg [&_svg]:size-4"
          onClick={() => { if (inner.current) { setNativeValue(inner.current, ""); inner.current.focus(); } }}>
          <X aria-hidden />
        </button>
      ) : null}
      {countLabel(countedText, showCount, count, maxLength) !== null
        ? <span data-ui="input-count" className="shrink-0 text-body-small text-dim-fg">{countLabel(countedText, showCount, count, maxLength)}</span> : null}
      {suffix ? <span className="flex shrink-0 text-dim-fg [&_svg]:size-5">{suffix}</span> : null}
    </span>
  );
  if (!leadingAddon && !trailingAddon) return field;
  const addon = "flex shrink-0 items-center whitespace-nowrap border border-frame bg-popover-bg px-3 text-body text-dim-fg";
  return (
    <span data-ui="input-group" className="flex w-full items-stretch" style={style}>
      {leadingAddon ? <span className={cn(addon, "rounded-s-xs border-e-0")}>{leadingAddon}</span> : null}
      {field}
      {trailingAddon ? <span className={cn(addon, "rounded-e-xs border-s-0")}>{trailingAddon}</span> : null}
    </span>
  );
});

export interface TextAreaProps extends Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "size"> {
  autoSize?: boolean | { minRows?: number | undefined; maxRows?: number | undefined } | undefined;
  showCount?: boolean | undefined;
  count?: TextCount | undefined;
  status?: "error" | "warning" | undefined;
  size?: Size;
}

const TextArea = React.forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(props, ref) {
  const control = useFormItemControl(props);
  const { autoSize, showCount, count, status, size, className, style, disabled, rows, ...rest } = control;
  const inner = React.useRef<HTMLTextAreaElement>(null);
  React.useImperativeHandle(ref, () => inner.current!);
  const value = rest.value === undefined || rest.value === null ? undefined : String(rest.value);
  const [countedText, handleChange] = useCountedText<HTMLTextAreaElement>(rest.value, rest.defaultValue, rest.onChange);
  const min = typeof autoSize === "object" ? autoSize.minRows ?? 2 : 2;
  const max = typeof autoSize === "object" ? autoSize.maxRows : undefined;
  React.useLayoutEffect(() => {
    const el = inner.current;
    if (!el || !autoSize) return;
    const line = parseFloat(getComputedStyle(el).lineHeight) || 20;
    el.style.height = "auto";
    const wanted = Math.max(el.scrollHeight, min * line + 12);
    el.style.height = `${max ? Math.min(wanted, max * line + 12) : wanted}px`;
  }, [value, autoSize, min, max]);
  return (
    <span data-ui="textarea" className={cn("ui-field flex-col items-stretch px-0", className)} data-size={fieldSize(size)}
      data-multiline=""
      data-disabled={disabled || undefined} data-invalid={status === "error" || control["aria-invalid"] ? "" : undefined} style={style}>
      <textarea ref={inner} disabled={disabled} rows={autoSize ? min : rows ?? 4} className="resize-y px-4" {...rest} onChange={handleChange} value={value ?? (rest.value === null ? "" : undefined)} />
      {countLabel(countedText, showCount, count, rest.maxLength) !== null
        ? <span data-ui="input-count" className="self-end px-4 pb-1 text-body-small text-dim-fg">{countLabel(countedText, showCount, count, rest.maxLength)}</span> : null}
    </span>
  );
});

const Password = React.forwardRef<HTMLInputElement, InputProps & { visibilityToggle?: boolean | undefined }>(function Password({ visibilityToggle = true, ...props }, ref) {
  const [visible, setVisible] = React.useState(false);
  return (
    <InputBase
      ref={ref}
      {...props}
      type={visible ? "text" : "password"}
      suffix={visibilityToggle ? (
        <button type="button" tabIndex={-1} aria-label={visible ? "Hide password" : "Show password"} className="flex" onClick={() => setVisible((v) => !v)}>
          {visible ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
        </button>
      ) : props.suffix}
    />
  );
});

export interface SearchProps extends InputProps {
  onSearch?: ((value: string, event?: React.SyntheticEvent) => void) | undefined;
}
const Search = React.forwardRef<HTMLInputElement, SearchProps>(function Search({ onSearch, onEnter, prefix, onChange, ...props }, ref) {
  return (
    <InputBase
      ref={ref}
      type="search"
      prefix={prefix ?? <SearchIcon aria-hidden />}
      {...props}
      onChange={(event) => { onChange?.(event); if (event.target.value === "" ) onSearch?.("", event); }}
      onEnter={(event) => { onEnter?.(event); onSearch?.(event.currentTarget.value, event); }}
    />
  );
});

export { InputBase as Input, TextArea, Password as PasswordField, Search as SearchField };

/* InputNumber --------------------------------------------------------------------------------- */

export interface InputNumberProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "defaultValue" | "onChange" | "size" | "min" | "max" | "step" | "prefix"> {
  value?: number | string | null | undefined;
  defaultValue?: number | string | null | undefined;
  onChange?: ((value: number | null) => void) | undefined;
  min?: number | undefined;
  max?: number | undefined;
  step?: number | undefined;
  precision?: number | undefined;
  size?: Size;
  trailingAddon?: React.ReactNode | undefined;
  leadingAddon?: React.ReactNode | undefined;
  prefix?: React.ReactNode | undefined;
  controls?: boolean | undefined;
  onEnter?: ((event: React.KeyboardEvent<HTMLInputElement>) => void) | undefined;
  status?: "error" | "warning" | undefined;
}

function clampRound(n: number, min: number | undefined, max: number | undefined, precision: number | undefined): number {
  let v = n;
  if (min !== undefined) v = Math.max(min, v);
  if (max !== undefined) v = Math.min(max, v);
  if (precision !== undefined) v = Number(v.toFixed(precision));
  return v;
}

/** Number field: typing is free, the value is parsed, clamped and rounded on blur or Enter. */
export const InputNumber = React.forwardRef<HTMLInputElement, InputNumberProps>(function InputNumber(props, ref) {
  const control = useFormItemControl(props);
  const { value, defaultValue, onChange, min, max, step = 1, precision, size, trailingAddon, leadingAddon, prefix, controls = true, onEnter,
    status, className, style, disabled, onBlur, onKeyDown, ...rest } = control;
  const controlled = value !== undefined;
  const toText = (v: number | string | null | undefined) => (v === null || v === undefined || v === "" ? "" : String(v));
  const [text, setText] = React.useState(toText(controlled ? value : defaultValue));
  React.useEffect(() => { if (controlled) setText(toText(value)); }, [controlled, value]);
  const commit = (raw: string) => {
    const trimmed = raw.trim().replace(",", ".");
    if (trimmed === "") { onChange?.(null); if (!controlled) setText(""); return; }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) { setText(toText(controlled ? value : null)); return; }
    const next = clampRound(parsed, min, max, precision);
    setText(String(next));
    onChange?.(next);
  };
  const stepBy = (direction: 1 | -1) => {
    const current = Number(text.replace(",", ".")) || 0;
    commit(String(current + direction * step));
  };
  const field = (
    <span data-ui="input-number"
      className={cn("ui-field pe-1", (trailingAddon || leadingAddon) && "min-w-0 flex-1 rounded-none first:rounded-s-xs last:rounded-e-xs", className)}
      data-size={fieldSize(size)} data-disabled={disabled || undefined} data-invalid={status === "error" || control["aria-invalid"] ? "" : undefined}
      style={trailingAddon || leadingAddon ? undefined : style}>
      {prefix ? <span className="flex shrink-0 text-dim-fg">{prefix}</span> : null}
      <input
        ref={ref}
        inputMode={precision === 0 ? "numeric" : "decimal"}
        disabled={disabled}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          const parsed = Number(event.target.value.replace(",", "."));
          if (event.target.value.trim() !== "" && Number.isFinite(parsed) && (min === undefined || parsed >= min) && (max === undefined || parsed <= max)) onChange?.(precision === undefined ? parsed : Number(parsed.toFixed(precision)));
          else if (event.target.value.trim() === "") onChange?.(null);
        }}
        onBlur={(event) => { commit(event.target.value); onBlur?.(event); }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.key === "Enter") { commit(event.currentTarget.value); onEnter?.(event); }
          if (event.key === "ArrowUp") { event.preventDefault(); stepBy(1); }
          if (event.key === "ArrowDown") { event.preventDefault(); stepBy(-1); }
        }}
        role="spinbutton"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={text === "" ? undefined : Number(text)}
        {...rest}
      />
      {controls && !disabled ? (
        <span className="flex shrink-0 items-center">
          <button type="button" tabIndex={-1} aria-label="Decrease" className="ui-state inline-flex size-7 items-center justify-center rounded-full text-dim-fg [&_svg]:size-4" onClick={() => stepBy(-1)}><Minus aria-hidden /></button>
          <button type="button" tabIndex={-1} aria-label="Increase" className="ui-state inline-flex size-7 items-center justify-center rounded-full text-dim-fg [&_svg]:size-4" onClick={() => stepBy(1)}><Plus aria-hidden /></button>
        </span>
      ) : null}
    </span>
  );
  if (!trailingAddon && !leadingAddon) return field;
  const addon = "flex shrink-0 items-center whitespace-nowrap border border-frame bg-popover-bg px-3 text-body text-dim-fg";
  return (
    <span data-ui="input-group" className="inline-flex w-full items-stretch" style={style}>
      {leadingAddon ? <span className={cn(addon, "rounded-s-xs border-e-0")}>{leadingAddon}</span> : null}
      {field}
      {trailingAddon ? <span className={cn(addon, "rounded-e-xs border-s-0")}>{trailingAddon}</span> : null}
    </span>
  );
});

/* Checkbox ------------------------------------------------------------------------------------ */

export interface CheckboxChangeEvent { target: { checked: boolean; value?: unknown }; nativeEvent: Event; stopPropagation: () => void; preventDefault: () => void }
export interface CheckboxProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "onChange" | "value"> {
  checked?: boolean | undefined;
  defaultChecked?: boolean | undefined;
  indeterminate?: boolean | undefined;
  onChange?: ((event: CheckboxChangeEvent) => void) | undefined;
  value?: unknown;
}

const box = "adw-check peer";

const GroupContext = React.createContext<{ value: unknown[]; toggle: (value: unknown, checked: boolean) => void; disabled?: boolean | undefined } | null>(null);

function CheckboxRoot(props: CheckboxProps) {
  const control = useFormItemControl(props);
  const { checked, defaultChecked, indeterminate, onChange, value, className, children, style, disabled, ...rest } = control;
  const group = React.useContext(GroupContext);
  const ref = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => { if (ref.current) ref.current.indeterminate = !!indeterminate; }, [indeterminate]);
  const isChecked = group ? group.value.includes(value) : checked;
  return (
    <label data-ui="checkbox" className={cn("inline-flex min-h-8 cursor-pointer items-center gap-2 text-body has-[:disabled]:cursor-default", className)} style={style}>
      <span className="relative inline-flex shrink-0 items-center justify-center">
        <input
          ref={ref}
          type="checkbox"
          className={box}
          checked={isChecked}
          defaultChecked={defaultChecked}
          disabled={disabled ?? group?.disabled}
          onChange={(event) => {
            group?.toggle(value, event.target.checked);
            onChange?.({ target: { checked: event.target.checked, value }, nativeEvent: event.nativeEvent, stopPropagation: () => event.stopPropagation(), preventDefault: () => event.preventDefault() });
          }}
          {...rest}
        />
        <svg aria-hidden viewBox="0 0 18 18" className="pointer-events-none absolute size-[18px] text-accent-fg opacity-0 peer-checked:opacity-100 peer-indeterminate:opacity-100">
          {indeterminate ? <path d="M4 9h10" stroke="currentColor" strokeWidth="2" /> : <path d="M3.5 9.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" strokeWidth="2" />}
        </svg>
      </span>
      {children !== undefined ? <span className="min-w-0">{children}</span> : null}
    </label>
  );
}

export interface CheckboxOption { label: React.ReactNode; value: string | number | boolean; disabled?: boolean | undefined }
export interface CheckboxGroupProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "onChange" | "defaultValue"> {
  options?: Array<CheckboxOption | string> | undefined;
  value?: unknown[] | undefined;
  defaultValue?: unknown[] | undefined;
  onChange?: ((value: any[]) => void) | undefined;
  disabled?: boolean | undefined;
}
function CheckboxGroup(props: CheckboxGroupProps) {
  const control = useFormItemControl(props);
  const { options, value, defaultValue, onChange, disabled, className, children, ...rest } = control;
  const [inner, setInner] = React.useState<unknown[]>(defaultValue ?? []);
  const current = value ?? inner;
  const toggle = (item: unknown, on: boolean) => {
    const next = on ? [...current.filter((v) => v !== item), item] : current.filter((v) => v !== item);
    const ordered = options ? options.map((o) => (typeof o === "string" ? o : o.value)).filter((v) => next.includes(v)) : next;
    if (value === undefined) setInner(ordered);
    onChange?.(ordered as Array<string | number | boolean>);
  };
  return (
    <GroupContext.Provider value={{ value: current, toggle, disabled }}>
      <div data-ui="checkbox-group" role="group" className={cn("flex flex-wrap gap-x-6", className)} {...rest}>
        {options
          ? options.map((option) => {
              const o = typeof option === "string" ? { label: option, value: option } : option;
              return <CheckboxRoot key={String(o.value)} value={o.value} disabled={o.disabled}>{o.label}</CheckboxRoot>;
            })
          : children}
      </div>
    </GroupContext.Provider>
  );
}
export { CheckboxRoot as Checkbox, CheckboxGroup };

/* Radio --------------------------------------------------------------------------------------- */

export interface RadioChangeEvent { target: { value: any; checked: boolean } }
const RadioGroupContext = React.createContext<{ value: unknown; select: (value: unknown) => void; name: string; disabled?: boolean | undefined; button: boolean } | null>(null);

export interface RadioProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> { value?: unknown; onChange?: ((event: RadioChangeEvent) => void) | undefined }
function RadioRoot({ value, className, children, disabled, checked, onChange, ...rest }: RadioProps) {
  const group = React.useContext(RadioGroupContext);
  const isChecked = group ? group.value === value : checked;
  const off = disabled ?? group?.disabled;
  if (group?.button) {
    return (
      <label data-ui="radio-button" className={cn("ui-state relative inline-flex h-10 cursor-pointer items-center gap-2 border border-frame px-4 text-control -ms-px first:ms-0 first:rounded-s-md last:rounded-e-md",
        isChecked && "bg-accent-tint text-accent-ink", off && "cursor-default opacity-38", className)}>
        <input type="radio" className="sr-only" name={group.name} checked={isChecked} disabled={off} onChange={() => group.select(value)} {...rest} />
        {children}
      </label>
    );
  }
  return (
    <label data-ui="radio" className={cn("inline-flex min-h-8 cursor-pointer items-center gap-2 text-body", off && "cursor-default opacity-38", className)}>
      <span className="relative inline-flex shrink-0 items-center justify-center">
        <input
          type="radio"
          className="adw-radio peer"
          name={group?.name}
          checked={isChecked}
          disabled={off}
          onChange={(event) => { group?.select(value); onChange?.({ target: { value, checked: event.target.checked } }); }}
          {...rest}
        />
        <span className="pointer-events-none absolute size-2 rounded-full bg-accent-fg opacity-0 peer-checked:opacity-100" />
      </span>
      {children !== undefined ? <span className="min-w-0">{children}</span> : null}
    </label>
  );
}

export interface RadioGroupProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "onChange" | "defaultValue"> {
  value?: unknown;
  defaultValue?: unknown;
  onChange?: ((event: RadioChangeEvent) => void) | undefined;
  options?: Array<{ label: React.ReactNode; value: string | number | boolean; disabled?: boolean | undefined } | string> | undefined;
  appearance?: "segmented" | undefined;
  disabled?: boolean | undefined;
  name?: string | undefined;
}
function RadioGroup(props: RadioGroupProps) {
  const control = useFormItemControl(props);
  const { value, defaultValue, onChange, options, appearance, disabled, name, className, children, ...rest } = control;
  const [inner, setInner] = React.useState<unknown>(defaultValue);
  const fallbackName = React.useId();
  const current = value !== undefined ? value : inner;
  const select = (next: unknown) => { if (value === undefined) setInner(next); onChange?.({ target: { value: next, checked: true } }); };
  const button = appearance === "segmented";
  return (
    <RadioGroupContext.Provider value={{ value: current, select, name: name ?? fallbackName, disabled, button }}>
      <div data-ui="radio-group" role="radiogroup" className={cn(button ? "inline-flex" : "flex flex-wrap gap-x-6", className)} {...rest}>
        {options
          ? options.map((option) => {
              const o = typeof option === "string" ? { label: option, value: option } : option;
              return <RadioRoot key={String(o.value)} value={o.value} disabled={o.disabled}>{o.label}</RadioRoot>;
            })
          : children}
      </div>
    </RadioGroupContext.Provider>
  );
}
export { RadioRoot as Radio, RadioGroup };

/* Switch -------------------------------------------------------------------------------------- */

export interface SwitchProps extends Omit<React.HTMLAttributes<HTMLButtonElement>, "onChange" | "defaultValue"> {
  checked?: boolean | undefined;
  defaultChecked?: boolean | undefined;
  onChange?: ((checked: boolean, event: Event) => void) | undefined;
  disabled?: boolean | undefined;
  busy?: boolean | undefined;
  size?: "small" | "default" | undefined;
  labels?: { on: React.ReactNode; off: React.ReactNode } | undefined;
  id?: string | undefined;
}
export function Switch(props: SwitchProps) {
  const control = useFormItemControl(props);
  const { checked, defaultChecked, onChange, disabled, busy, size, labels, className, ...rest } = control;
  const small = size === "small";
  const [on, setOn] = React.useState(!!defaultChecked);
  const isOn = checked ?? on;
  const label = isOn ? labels?.on : labels?.off;
  return (
    <span data-ui="switch" className={cn("inline-flex items-center gap-2 align-middle", className)}>
      <BaseSwitch.Root
        checked={isOn}
        disabled={disabled || busy}
        aria-busy={busy || undefined}
        onCheckedChange={(next: boolean, details: { event: Event }) => { if (checked === undefined) setOn(next); onChange?.(next, details.event); }}
        className="adw-switch"
        data-size={small ? "small" : "regular"}
        {...(rest as Record<string, unknown>)}
      >
        <BaseSwitch.Thumb className="adw-switch-thumb" />
      </BaseSwitch.Root>
      {label !== undefined ? <span className="text-caption text-dim-fg">{label}</span> : null}
    </span>
  );
}

/* Slider -------------------------------------------------------------------------------------- */

export interface SliderProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "defaultValue" | "onChange" | "min" | "max" | "step"> {
  value?: number | undefined;
  defaultValue?: number | undefined;
  onChange?: ((value: number) => void) | undefined;
  onCommit?: ((value: number) => void) | undefined;
  valueText?: ((value: number) => string) | undefined;
  min?: number | undefined;
  max?: number | undefined;
  step?: number | null | undefined;
  marks?: Record<number, React.ReactNode> | undefined;
}
export function Slider({ value, defaultValue, onChange, onCommit, min = 0, max = 100, step = 1, marks, valueText, className, style, ...rest }: SliderProps) {
  const [inner, setInner] = React.useState(defaultValue ?? min);
  const current = value ?? inner;
  const percent = ((current - min) / (max - min || 1)) * 100;
  return (
    <div data-ui="slider" className={cn("flex w-full flex-col gap-1 py-2", className)} style={style}>
      <input
        type="range"
        min={min}
        max={max}
        step={step ?? (marks && Object.keys(marks).every((k) => Number.isInteger(Number(k))) ? 1 : "any")}
        value={current}
        aria-valuetext={valueText?.(current)}
        onChange={(event) => { const v = Number(event.target.value); if (value === undefined) setInner(v); onChange?.(v); }}
        onPointerUp={(event) => onCommit?.(Number((event.target as HTMLInputElement).value))}
        onKeyUp={(event) => onCommit?.(Number((event.target as HTMLInputElement).value))}
        className="adw-scale"
        style={{ background: `linear-gradient(to right, var(--ui-accent) ${percent}%, var(--adw-divider) ${percent}%) center / 100% 4px no-repeat` }}
        {...rest}
      />
      {marks ? (
        <div className="relative h-5 text-caption-small text-dim-fg">
          {Object.entries(marks).map(([mark, label]) => (
            <span key={mark} className="absolute -translate-x-1/2" style={{ left: `${((Number(mark) - min) / (max - min || 1)) * 100}%` }}>{label}</span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/* Segmented ----------------------------------------------------------------------------------- */

export type SegmentedValue = string | number;
export interface SegmentedOption { label: React.ReactNode; value: SegmentedValue; disabled?: boolean | undefined; icon?: React.ReactNode | undefined; title?: string | undefined }
export interface SegmentedProps<V extends SegmentedValue = SegmentedValue> extends Omit<React.HTMLAttributes<HTMLDivElement>, "onChange" | "defaultValue"> {
  options: Array<SegmentedOption | V>;
  value?: V | undefined;
  defaultValue?: V | undefined;
  onChange?: ((value: V) => void) | undefined;
  block?: boolean | undefined;
  disabled?: boolean | undefined;
  size?: Size;
}

export function Segmented<V extends SegmentedValue = SegmentedValue>({ options, value, defaultValue, onChange, block, disabled, size, className, ...rest }: SegmentedProps<V>) {
  const normalized = options.map((o) => (typeof o === "object" ? o : { label: String(o), value: o })) as SegmentedOption[];
  const [inner, setInner] = React.useState<SegmentedValue | undefined>(defaultValue ?? normalized[0]?.value);
  const current = value ?? inner;
  const tabStop = normalized.some(option => !option.disabled && option.value === current)
    ? current : normalized.find(option => !option.disabled)?.value;
  function navigate(event: React.KeyboardEvent<HTMLButtonElement>) {
    const buttons = Array.from(event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>('button[role="radio"]:enabled'));
    const index = buttons.indexOf(event.currentTarget);
    const next = { ArrowRight: index + 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowUp: index - 1,
      Home: 0, End: buttons.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = buttons[(next + buttons.length) % buttons.length];
    target?.focus();
    target?.click();
  }
  return (
    <div data-ui="segmented" role="radiogroup" className={cn("inline-flex max-w-full overflow-x-auto rounded-md border border-frame", block && "flex w-full", className)} {...rest}>
      {normalized.map((option, index) => {
        const selected = option.value === current;
        const off = disabled || option.disabled;
        return (
          <button
            key={String(option.value)}
            type="button"
            role="radio"
            tabIndex={option.value === tabStop ? 0 : -1}
            onKeyDown={navigate}
            aria-checked={selected}
            title={option.title}
            disabled={off}
            data-selected={selected || undefined}
            className={cn(
              "ui-state inline-flex min-w-12 grow shrink-0 items-center justify-center gap-2 whitespace-nowrap px-3 text-control font-medium text-window-fg",
              size === "small" ? "h-8" : "h-10", "pointer-coarse:min-h-12",
              index > 0 && "border-s border-frame",
              selected && "bg-selected text-window-fg",
              off && "opacity-38",
              "[&_svg]:size-[18px]",
            )}
            onClick={() => { if (value === undefined) setInner(option.value); onChange?.(option.value as V); }}
          >
            {option.icon}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
