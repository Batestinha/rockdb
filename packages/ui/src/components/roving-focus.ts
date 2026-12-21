const groupSelector = '[data-roving-list], [data-ui="workspace-collection"]';
const itemSelector = '[data-roving-item], [data-roving-row]';
const controlSelector = 'button:not(:disabled), a[href], input:not(:disabled):not([type=hidden]), select:not(:disabled), textarea:not(:disabled), summary, [role="combobox"], [contenteditable=true]';

export function isVisibleControl(element: HTMLElement): boolean {
  return element.getClientRects().length > 0 && !element.closest('[inert], [aria-hidden="true"]') && getComputedStyle(element).visibility === 'visible';
}

function groupOf(element: HTMLElement): HTMLElement | null {
  const group = element.closest<HTMLElement>(groupSelector);
  return group && group.parentElement?.closest<HTMLElement>(groupSelector) || group;
}

/** One primary Tab stop per list. Editors, overflow buttons and other secondary controls keep their native keys. */
export function installRovingFocus(document: Document): () => void {
  const original = new Map<HTMLElement, string | null>();
  const editors = new Map<HTMLElement, string | null>();
  const current = new WeakMap<HTMLElement, HTMLElement>();
  const groups = new Map<HTMLElement, HTMLElement[]>();
  const setTabIndex = (item: HTMLElement, value: string | null) => {
    if (item.getAttribute('tabindex') === value) return;
    if (value === null) item.removeAttribute('tabindex'); else item.setAttribute('tabindex', value);
  };
  const activate = (group: HTMLElement, item: HTMLElement) => {
    current.set(group, item);
    for (const candidate of groups.get(group) ?? []) setTabIndex(candidate, candidate === item ? '0' : '-1');
  };
  const updateEditors = () => {
    const present = new Set<HTMLElement>();
    for (const [group, entries] of groups) for (const row of entries) {
      if (!row.hasAttribute('data-roving-editor') || !group.contains(row)) continue;
      const inside = document.activeElement !== row && row.contains(document.activeElement);
      for (const control of row.querySelectorAll<HTMLElement>(controlSelector)) {
        if (groupOf(control) !== group) continue;
        if (!editors.has(control)) editors.set(control, control.getAttribute('tabindex'));
        present.add(control);
        setTabIndex(control, inside ? editors.get(control) ?? null : '-1');
      }
    }
    for (const [control, value] of editors) if (!present.has(control)) { setTabIndex(control, value); editors.delete(control); }
  };
  const update = () => {
    groups.clear();
    const present = new Set<HTMLElement>();
    for (const row of document.querySelectorAll<HTMLElement>(itemSelector)) {
      const item = row.hasAttribute('data-roving-item') ? row : row.querySelector<HTMLElement>(controlSelector);
      if (!item || present.has(item) || item.matches(':disabled, [aria-disabled="true"]') || !isVisibleControl(item)) continue;
      const group = groupOf(item);
      if (!group) continue;
      if (!original.has(item)) original.set(item, item.getAttribute('tabindex'));
      present.add(item);
      const entries = groups.get(group) ?? [];
      entries.push(item);
      groups.set(group, entries);
    }
    for (const [item, value] of original) if (!present.has(item)) { setTabIndex(item, value); original.delete(item); }
    for (const [group, entries] of groups) {
      const previous = current.get(group);
      const focused = document.activeElement as HTMLElement | null;
      const selected = entries.find(item => item.matches('[aria-current]:not([aria-current="false"]), [aria-selected="true"]'));
      activate(group, focused && entries.includes(focused) ? focused : previous && entries.includes(previous) ? previous : selected ?? entries[0]!);
    }
    updateEditors();
  };
  const focus = (event: FocusEvent) => {
    const item = event.target as HTMLElement;
    if (!item?.closest) return;
    const group = groupOf(item);
    if (group && groups.get(group)?.includes(item)) activate(group, item);
    updateEditors();
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const item = event.target as HTMLElement;
    if (!item?.closest || (item.hasAttribute('aria-haspopup') && item.getAttribute('aria-expanded') === 'true') || item.isContentEditable) return;
    const group = groupOf(item);
    const entries = group && groups.get(group);
    const index = entries?.indexOf(item) ?? -1;
    if (!group || !entries || index < 0) return;
    // Arrow keys belong to native editors when editing. The row’s focusable label is their entry point.
    if (item.matches('input:not([type="checkbox"]), textarea, select')) return;
    const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    if (horizontal && !group.matches('[aria-orientation="horizontal"], [data-ui="workspace-mobile-bar"], [data-ui="workspace-tabs"], [data-variant="bottom"], [data-variant="inline"]')) return;
    const forward = horizontal ? (event.key === 'ArrowRight') !== (getComputedStyle(group).direction === 'rtl') : event.key === 'ArrowDown';
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? entries.length - 1
      : Math.max(0, Math.min(entries.length - 1, index + (forward ? 1 : -1)));
    event.preventDefault();
    activate(group, entries[next]!);
    entries[next]!.focus();
  };
  let frame = 0;
  const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); }); };
  const observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['hidden', 'aria-hidden', 'disabled', 'aria-disabled', 'aria-current', 'aria-selected', 'data-selected', 'inert', 'open'] });
  document.addEventListener('focusin', focus);
  document.addEventListener('keydown', keydown);
  window.addEventListener('resize', schedule);
  update();
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
    document.removeEventListener('focusin', focus);
    document.removeEventListener('keydown', keydown);
    window.removeEventListener('resize', schedule);
    for (const [item, value] of original) setTabIndex(item, value);
    for (const [control, value] of editors) setTabIndex(control, value);
  };
}
