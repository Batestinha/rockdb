import * as React from "react";
import { cn } from "../lib/cn.js";
import { DisabledContext } from "./form-context.js";

/* Store --------------------------------------------------------------------------------------- */

export type NamePath = string | number | ReadonlyArray<string | number>;
type Values = Record<string, unknown>;

export interface Rule {
  required?: boolean | undefined;
  message?: React.ReactNode | undefined;
  max?: number | undefined;
  min?: number | undefined;
  len?: number | undefined;
  pattern?: RegExp | undefined;
  type?: "string" | "number" | "boolean" | "url" | "email" | "array" | "integer" | "float" | undefined;
  whitespace?: boolean | undefined;
  warningOnly?: boolean | undefined;
  validator?: ((rule: Rule, value: any) => Promise<unknown> | void) | undefined;
}
export type RuleOrFactory = Rule | ((form: FormController) => Rule);

export interface FieldError { name: Array<string | number>; errors: string[] }
export interface FormValidationFailure<V = Values> { values: V; errorFields: FieldError[] }

export interface FormController<V = any> {
  getValue: (name: NamePath) => any;
  setValue: (name: NamePath, value: unknown) => void;
  patchValues: (values: Partial<V> | Values) => void;
  reset: (fields?: NamePath[]) => void;
  validate: (nameList?: NamePath[]) => Promise<V>;
  submit: () => void;
}

const toPath = (name: NamePath): Array<string | number> => (Array.isArray(name) ? [...name] : [name as string | number]);
const keyOf = (name: NamePath) => JSON.stringify(toPath(name));

function getIn(source: unknown, path: Array<string | number>): unknown {
  let cur = source;
  for (const part of path) {
    if (cur === null || cur === undefined) return undefined;
    cur = (cur as Record<string | number, unknown>)[part];
  }
  return cur;
}
function setIn(source: unknown, path: Array<string | number>, value: unknown): unknown {
  if (path.length === 0) return value;
  const [head, ...tail] = path as [string | number, ...Array<string | number>];
  const base = Array.isArray(source) ? [...source] : typeof source === "object" && source !== null ? { ...(source as Values) } : typeof head === "number" ? [] : {};
  (base as Record<string | number, unknown>)[head] = setIn((base as Record<string | number, unknown>)[head], tail, value);
  return base;
}
function deepMerge(target: unknown, source: unknown): unknown {
  if (typeof source !== "object" || source === null || Array.isArray(source)) return source;
  const out: Values = typeof target === "object" && target !== null && !Array.isArray(target) ? { ...(target as Values) } : {};
  for (const [k, v] of Object.entries(source as Values)) out[k] = deepMerge(out[k], v);
  return out;
}
const isEmpty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

interface FieldEntry { name: Array<string | number>; rules: RuleOrFactory[]; label: React.ReactNode; initialValue?: unknown }

class FormStore {
  values: Values = {};
  initial: Values = {};
  errors = new Map<string, string[]>();
  touched = new Set<string>();
  fields = new Map<string, FieldEntry>();
  listeners = new Set<() => void>();
  callbacks: { onValidSubmit?: ((values: any) => void) | undefined; onInvalidSubmit?: ((error: FormValidationFailure) => void) | undefined; onValuesChange?: ((changed: any, all: any) => void) | undefined } = {};
  version = 0;
  instance: FormController;

  constructor() {
    this.instance = {
      getValue: (name) => getIn(this.values, toPath(name)),
      setValue: (name, value) => { this.values = setIn(this.values, toPath(name), value) as Values; this.notify(); },
      patchValues: (values) => { this.values = deepMerge(this.values, values) as Values; this.notify(); },
      reset: (names) => {
        if (!names) {
          this.values = structuredCloneSafe(this.initial);
          for (const field of this.fields.values()) if (field.initialValue !== undefined && getIn(this.values, field.name) === undefined) this.values = setIn(this.values, field.name, field.initialValue) as Values;
          this.errors.clear(); this.touched.clear();
        } else {
          for (const n of names) {
            const path = toPath(n);
            this.values = setIn(this.values, path, structuredCloneSafe(getIn(this.initial, path) ?? this.fields.get(keyOf(n))?.initialValue)) as Values;
            this.errors.delete(keyOf(n)); this.touched.delete(keyOf(n));
          }
        }
        this.notify();
      },
      validate: (nameList) => this.validate(nameList),
      submit: () => { void this.validate().then((v) => this.callbacks.onValidSubmit?.(v), (e: FormValidationFailure) => this.callbacks.onInvalidSubmit?.(e)); },
    };
  }

  notify() { this.version++; for (const l of [...this.listeners]) l(); }
  subscribe = (l: () => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  getVersion = () => this.version;

  change(name: Array<string | number>, value: unknown) {
    this.values = setIn(this.values, name, value) as Values;
    this.touched.add(keyOf(name));
    this.notify();
    if (this.callbacks.onValuesChange) this.callbacks.onValuesChange(setIn({}, name, value), this.values);
    if (this.errors.has(keyOf(name))) void this.validate([name]).catch(() => undefined);
  }

  async validateOne(field: FieldEntry): Promise<string[]> {
    const value = getIn(this.values, field.name);
    const label = typeof field.label === "string" && field.label.trim() ? field.label : String(field.name[field.name.length - 1] ?? "Field");
    const problems: string[] = [];
    for (const r of field.rules) {
      const rule = typeof r === "function" ? r(this.instance) : r;
      const say = (fallback: string) => problems.push(typeof rule.message === "string" ? rule.message : fallback);
      const asText = typeof value === "string" ? value : undefined;
      if (rule.required && (isEmpty(value) || (rule.whitespace && asText !== undefined && asText.trim() === ""))) { say(`'${label}' is required`); continue; }
      if (isEmpty(value)) continue;
      if (rule.whitespace && asText !== undefined && asText.trim() === "") { say(`'${label}' cannot be empty`); continue; }
      const measured = typeof value === "number" && rule.type !== "string" ? value : Array.isArray(value) ? value.length : asText?.length;
      if (rule.type === "email" && asText !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(asText)) say(`'${label}' is not a valid email`);
      else if (rule.type === "url" && asText !== undefined && !/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(asText)) say(`'${label}' is not a valid URL`);
      else if ((rule.type === "number" || rule.type === "integer" || rule.type === "float") && typeof value !== "number") say(`'${label}' is not a number`);
      else if (rule.type === "integer" && !Number.isInteger(value)) say(`'${label}' is not an integer`);
      else if (rule.pattern && asText !== undefined && !rule.pattern.test(asText)) say(`'${label}' does not match the expected format`);
      else if (rule.len !== undefined && measured !== undefined && measured !== rule.len) say(`'${label}' must be exactly ${rule.len} characters`);
      else if (rule.min !== undefined && measured !== undefined && measured < rule.min) say(typeof value === "number" ? `'${label}' cannot be less than ${rule.min}` : `'${label}' must be at least ${rule.min} characters`);
      else if (rule.max !== undefined && measured !== undefined && measured > rule.max) say(typeof value === "number" ? `'${label}' cannot be greater than ${rule.max}` : `'${label}' cannot be longer than ${rule.max} characters`);
      if (rule.validator) {
        try { await rule.validator(rule, value); } catch (error) { problems.push(error instanceof Error ? error.message : typeof error === "string" ? error : String(rule.message ?? `'${label}' is invalid`)); }
      }
      if (rule.warningOnly) problems.length = 0;
    }
    return problems;
  }

  async validate(nameList?: NamePath[]): Promise<Values> {
    const wanted = nameList ? new Set(nameList.map(keyOf)) : null;
    const errorFields: FieldError[] = [];
    for (const [key, field] of this.fields) {
      if (wanted && !wanted.has(key)) continue;
      const problems = await this.validateOne(field);
      if (problems.length) { this.errors.set(key, problems); errorFields.push({ name: field.name, errors: problems }); }
      else this.errors.delete(key);
    }
    this.notify();
    if (errorFields.length) {
      const failure: FormValidationFailure = { values: this.values, errorFields };
      throw failure;
    }
    return this.values;
  }
}
function structuredCloneSafe<T>(value: T): T {
  try { return structuredClone(value); } catch { return value; }
}

const stores = new WeakMap<FormController, FormStore>();
function useStore(instance?: FormController): FormStore {
  const own = React.useRef<FormStore | null>(null);
  if (instance) {
    const known = stores.get(instance);
    if (known) return known;
  }
  if (!own.current) own.current = new FormStore();
  return own.current;
}

function useFormController<V = any>(): FormController<V> {
  const ref = React.useRef<FormController<V> | null>(null);
  if (!ref.current) {
    const store = new FormStore();
    stores.set(store.instance, store);
    ref.current = store.instance as FormController<V>;
  }
  return ref.current;
}

const FormContext = React.createContext<{ store: FormStore; layout: "vertical" | "horizontal" | "inline"; showRequired: boolean | "optional" } | null>(null);

function useCurrentForm<V = any>(): FormController<V> {
  const ctx = React.useContext(FormContext);
  if (!ctx) throw new Error("useCurrentForm is used outside a Form.");
  return ctx.store.instance as FormController<V>;
}

/** Watches one field, or a selector over all values (its result is reused while it serialises the same). */
function useFormValue<V, K extends keyof V & string>(name: K, form: FormController<V>): V[K];
function useFormValue<T = any>(name: NamePath | ((values: any) => unknown), form?: FormController): T;
function useFormValue(name: NamePath | ((values: any) => unknown), form?: FormController): any {
  const ctx = React.useContext(FormContext);
  const store = form ? stores.get(form) : ctx?.store;
  const subscribe = React.useCallback((l: () => void) => store?.subscribe(l) ?? (() => undefined), [store]);
  const last = React.useRef<{ key: string; value: unknown } | null>(null);
  const snapshot = () => {
    if (!store) return undefined;
    if (typeof name !== "function") return getIn(store.values, toPath(name));
    const next = name(store.values);
    let key: string;
    try { key = JSON.stringify(next) ?? "undefined"; } catch { return next; }
    if (last.current?.key !== key) last.current = { key, value: next };
    return last.current.value;
  };
  return React.useSyncExternalStore(subscribe, snapshot, snapshot);
}

/* Form ---------------------------------------------------------------------------------------- */

export interface FormProps<V = any> extends Omit<React.FormHTMLAttributes<HTMLFormElement>, "onSubmit" | "onChange"> {
  controller?: FormController<V> | undefined;
  layout?: "vertical" | "horizontal" | "inline" | undefined;
  defaultValues?: Partial<V> | Values | undefined;
  onValidSubmit?: ((values: V) => void) | undefined;
  onInvalidSubmit?: ((error: FormValidationFailure<V>) => void) | undefined;
  onValuesChange?: ((changed: Partial<V>, all: V) => void) | undefined;
  disabled?: boolean | undefined;
  showRequired?: boolean | "optional" | undefined;
  asGroup?: boolean | undefined;
}

function FormRoot<V = any>({ controller, layout = "horizontal", defaultValues, onValidSubmit, onInvalidSubmit, onValuesChange, disabled, showRequired = true,
  asGroup, className, children, ...rest }: FormProps<V>) {
  const store = useStore(controller as FormController | undefined);
  const seeded = React.useRef(false);
  if (!seeded.current) {
    seeded.current = true;
    if (defaultValues) { store.initial = structuredCloneSafe(defaultValues as Values); store.values = deepMerge(store.initial, store.values) as Values; }
  }
  store.callbacks = { onValidSubmit: onValidSubmit as (v: any) => void, onInvalidSubmit: onInvalidSubmit as (e: FormValidationFailure) => void, onValuesChange: onValuesChange as (c: any, a: any) => void };
  const inherited = React.useContext(DisabledContext);
  const body = (
    <DisabledContext.Provider value={disabled ?? inherited}>
      <FormContext.Provider value={{ store, layout, showRequired }}>{children}</FormContext.Provider>
    </DisabledContext.Provider>
  );
  const classes = cn(layout === "inline" ? "flex flex-wrap items-start gap-x-4" : "flex flex-col", className);
  if (asGroup) return <div data-ui="form" className={classes} {...(rest as React.HTMLAttributes<HTMLDivElement>)}>{body}</div>;
  return (
    <form
      data-ui="form"
      className={classes}
      noValidate
      onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); store.instance.submit(); }}
      onReset={(event) => { event.preventDefault(); store.instance.reset(); }}
      {...rest}
    >
      {body}
    </form>
  );
}



export interface FieldProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "children"> {
  name?: NamePath | undefined;
  label?: React.ReactNode | undefined;
  rules?: RuleOrFactory[] | undefined;
  bindChecked?: boolean | undefined;
  initialValue?: unknown;
  description?: React.ReactNode | undefined;
  message?: React.ReactNode | undefined;
  required?: boolean | undefined;
  unwrapped?: boolean | undefined;
  hidden?: boolean | undefined;
  revalidateOn?: NamePath[] | undefined;
  status?: "success" | "warning" | "error" | "validating" | "" | undefined;
  htmlFor?: string | undefined;
  layout?: "vertical" | "horizontal" | undefined;
  children?: React.ReactNode | ((form: FormController) => React.ReactNode);
}

function defaultValueFromEvent(valueProperty: string, ...args: unknown[]): unknown {
  const first = args[0] as { target?: Record<string, unknown> } | undefined;
  if (first && typeof first === "object" && "target" in first && first.target && typeof first.target === "object") {
    if (valueProperty in first.target) return first.target[valueProperty];
    return first.target.value;
  }
  return first;
}

function FormField({ name, label, rules, bindChecked, initialValue, description, message: customMessage, required,
  unwrapped, hidden, revalidateOn, status: fieldStatus, htmlFor, layout: ownLayout, className, style, children, ...rest }: FieldProps) {
  const ctx = React.useContext(FormContext);
  const generatedId = React.useId();
  const valueProperty = bindChecked ? "checked" : "value";
  const store = ctx?.store;
  const path = name === undefined ? undefined : toPath(name);
  const key = path ? keyOf(path) : undefined;
  const version = store ? store.getVersion : zero;
  React.useSyncExternalStore(store ? store.subscribe : noopSubscribe, version, version);

  React.useEffect(() => {
    if (!store || !path || !key) return;
    store.fields.set(key, { name: path, rules: rules ?? [], label, initialValue });
    if (initialValue !== undefined && getIn(store.values, path) === undefined) {
      store.values = setIn(store.values, path, initialValue) as Values;
      store.notify();
    }
    return () => { store.fields.delete(key); };
  });
  React.useEffect(() => {
    if (!store || !key || !revalidateOn?.length) return;
    let previous = revalidateOn.map((d) => getIn(store.values, toPath(d)));
    return store.subscribe(() => {
      const now = revalidateOn.map((d) => getIn(store.values, toPath(d)));
      if (now.some((v, i) => v !== previous[i]) && store.touched.has(key)) void store.validate([path!]).catch(() => undefined);
      previous = now;
    });
  }, [store, key, revalidateOn?.map(String).join("|")]);

  const errors = key ? store?.errors.get(key) ?? [] : [];
  const status = fieldStatus ?? (errors.length ? "error" : undefined);
  const isRequired = required ?? (rules ?? []).some((r) => typeof r !== "function" && r.required);
  const id = htmlFor ?? (path ? `form_item_${path.join("_")}` : generatedId);

  let control: React.ReactNode;
  if (typeof children === "function") {
    control = store ? children(store.instance) : null;
  } else if (store && path && React.isValidElement(children)) {
    const child = children as React.ReactElement<Record<string, unknown>>;
    const current = getIn(store.values, path);
    const injected: Record<string, unknown> = { [valueProperty]: current };
    const original = child.props.onChange as ((...args: unknown[]) => void) | undefined;
    injected.onChange = (...args: unknown[]) => {
      const next = defaultValueFromEvent(valueProperty, ...args);
      store.change(path, next);
      original?.(...args);
    };
    if (child.props.id === undefined) injected.id = id;
    if (status === "error") injected["aria-invalid"] = true;
    control = React.cloneElement(child, injected);
  } else {
    control = label && React.isValidElement<{ id?: string }>(children) && children.type !== React.Fragment && !children.props.id
      ? React.cloneElement(children, { id })
      : children as React.ReactNode;
  }

  if (unwrapped) return <>{control}</>;
  const layout = ownLayout ?? ctx?.layout ?? "vertical";
  const message = customMessage ?? (errors.length ? errors.join(" ") : undefined);
  const horizontal = layout === "horizontal" && label !== undefined;
  const hasLabel = label !== undefined && label !== null && label !== "";
  return (
    <div
      data-ui="form-item"
      data-status={status || undefined}
      hidden={hidden}
      className={cn(
        layout === "inline" ? "mb-4 flex items-center gap-2" : "mb-4 flex",
        horizontal ? "flex-row items-start gap-4 max-sm:flex-col max-sm:gap-1" : layout === "inline" ? "" : "flex-col gap-1",
        className,
      )}
      style={style}
      {...rest}
    >
      {hasLabel ? (
        <label data-ui="form-item-label" htmlFor={React.isValidElement<{ id?: string }>(children) ? children.props.id ?? id : id} className={cn("text-control font-medium text-window-fg", horizontal && "w-40 shrink-0 pt-2.5 text-end max-sm:w-auto max-sm:pt-0 max-sm:text-start")}>
          {label}
          {isRequired && ctx?.showRequired !== false ? <span aria-hidden className="ms-0.5 text-error">*</span> : null}
        </label>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {control}
        {message ? <div data-ui="form-item-message" data-status={status} role={status === "error" ? "alert" : undefined} className={cn("text-body-small", status === "error" ? "text-error" : status === "warning" ? "text-warning" : "text-dim-fg")}>{message}</div> : null}
        {description ? <div className="text-body-small text-dim-fg">{description}</div> : null}
      </div>
    </div>
  );
}
const noopSubscribe = () => () => undefined;
const zero = () => 0;



export { FormRoot as Form, FormField as Field, useFormController, useCurrentForm, useFormValue };
