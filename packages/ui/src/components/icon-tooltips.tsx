import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isVisibleControl } from './roving-focus.js';

/** Delegated because kit buttons also serve as triggers for menus and other overlays. */
export function IconTooltips() {
  const id = useId();
  const popup = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ target: HTMLElement; label: string }>();
  useLayoutEffect(() => {
    if (!tip || !popup.current) return;
    const node = popup.current;
    const button = tip.target.getBoundingClientRect();
    const { width, height } = node.getBoundingClientRect();
    const x = Math.max(8, Math.min(innerWidth - width - 8, button.left + (button.width - width) / 2));
    const y = button.top >= height + 12 ? button.top - height - 6 : button.bottom + 6;
    node.style.left = `${x}px`;
    node.style.top = `${Math.max(4, Math.min(innerHeight - height - 4, y))}px`;
  }, [tip]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let target: HTMLElement | null = null;
    let nativeTitle: string | null = null;
    let describedBy: string | null = null;
    const close = () => {
      clearTimeout(timer);
      if (target) {
        if (nativeTitle && !target.hasAttribute('title')) target.setAttribute('title', nativeTitle);
        if (target.getAttribute('aria-describedby')?.split(/\s+/).includes(id)) {
          if (describedBy) target.setAttribute('aria-describedby', describedBy); else target.removeAttribute('aria-describedby');
        }
      }
      target = null;
      setTip(undefined);
    };
    const open = (event: Event) => {
      if (event.type === 'pointerover' && (event as PointerEvent).pointerType === 'touch') return;
      if (!(event.target instanceof Element)) return;
      const next = event.target.closest<HTMLElement>('button, a[href], [role="button"]');
      if (!next || next === target || next.hasAttribute('data-explicit-tooltip')) return;
      if (event.type === 'focusin' && !next.matches(':focus-visible')) return;
      const iconOnly = next.hasAttribute('data-icon-only') || Boolean(next.querySelector('svg, img') && !next.textContent?.trim());
      if (!iconOnly || next.matches(':disabled, [aria-disabled="true"]')) return;
      const labelledBy = next.getAttribute('aria-labelledby')?.trim().split(/\s+/)
        .map(label => document.getElementById(label)?.textContent?.trim()).filter(Boolean).join(' ');
      const name = labelledBy || next.getAttribute('aria-label') || next.title || next.querySelector('img')?.alt;
      if (!name) return;
      close();
      target = next;
      nativeTitle = next.getAttribute('title');
      describedBy = next.getAttribute('aria-describedby');
      if (nativeTitle && (labelledBy || next.hasAttribute('aria-label'))) next.removeAttribute('title');
      const shortcut = next.getAttribute('aria-keyshortcuts')?.replaceAll('Control', 'Ctrl');
      timer = setTimeout(() => {
        if (target !== next || !isVisibleControl(next)) return;
        next.setAttribute('aria-describedby', [describedBy, id].filter(Boolean).join(' '));
        setTip({ target: next, label: shortcut ? `${name} (${shortcut})` : name });
      }, 500);
    };
    const leave = (event: PointerEvent | FocusEvent) => {
      if (target?.contains(event.target as Node) && !target.contains(event.relatedTarget as Node | null)) close();
    };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    document.addEventListener('pointerover', open);
    document.addEventListener('focusin', open);
    document.addEventListener('pointerout', leave);
    document.addEventListener('focusout', leave);
    document.addEventListener('scroll', close, true);
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', close);
    return () => {
      close();
      document.removeEventListener('pointerover', open);
      document.removeEventListener('focusin', open);
      document.removeEventListener('pointerout', leave);
      document.removeEventListener('focusout', leave);
      document.removeEventListener('scroll', close, true);
      document.removeEventListener('pointerdown', close, true);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', close);
    };
  }, [id]);
  return tip ? createPortal(<div id={id} role="tooltip" data-ui="tooltip" data-icon-tooltip ref={popup}>{tip.label}</div>, document.body) : null;
}
