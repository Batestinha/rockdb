import { useEffect, useRef, useState } from 'react';
import { Button } from './button.js';
import { DialogPanel } from './overlays.js';
import { isVisibleControl } from './roving-focus.js';

export function showKeyboardShortcuts() {
  document.dispatchEvent(new Event('topomare:keyboard-shortcuts'));
}

const copy = {
  en: { title: 'Keyboard shortcuts', rows: [
    ['F10', 'Main Menu'], ['Tab / Shift+Tab', 'Move between controls'], ['↑ / ↓', 'Move between list items'], ['Home / End', 'First or last list item'],
    ['Enter', 'Open the focused item'], ['Escape', 'Close the current view or menu'], ['Shift+F10', 'Open item actions'],
    ['/ or Ctrl+K', 'Focus search'], ['Ctrl+Enter', 'Send the message'], ['Ctrl+,', 'Open Preferences'], ['Ctrl+?', 'Show keyboard shortcuts'],
  ], done: 'Done' },
  pt: { title: 'Atalhos de teclado', rows: [
    ['F10', 'Menu principal'], ['Tab / Shift+Tab', 'Mover entre controlos'], ['↑ / ↓', 'Mover entre itens da lista'], ['Home / End', 'Primeiro ou último item'],
    ['Enter', 'Abrir o item focado'], ['Escape', 'Fechar a vista ou o menu atual'], ['Shift+F10', 'Abrir as ações do item'],
    ['/ ou Ctrl+K', 'Focar a pesquisa'], ['Ctrl+Enter', 'Enviar a mensagem'], ['Ctrl+,', 'Abrir Preferências'], ['Ctrl+?', 'Mostrar atalhos de teclado'],
  ], done: 'Concluir' },
};

function firstVisible<T extends HTMLElement>(selector: string, root: ParentNode = document): T | undefined {
  return Array.from(root.querySelectorAll<T>(selector)).find(isVisibleControl);
}

export function KeyboardShortcuts({ language = 'en', canSend = false, onDismiss }: {
  language?: 'en' | 'pt'; canSend?: boolean; onDismiss?: () => boolean;
}) {
  const [open, setOpen] = useState(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const show = () => {
      returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setOpen(true);
    };
    const handle = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.repeat) return;
      const target = event.target instanceof Element ? event.target : null;
      const editing = Boolean(target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="combobox"]'));
      const control = event.ctrlKey && !event.metaKey;
      const preferences = control && event.key === ',' && !event.shiftKey;
      const shortcuts = control && (event.key === '?' || (event.code === 'Slash' && event.key === '/' && event.shiftKey));
      if (!preferences && !shortcuts && !['F10', 'Escape', '/'].includes(event.key) &&
          !((event.ctrlKey || event.metaKey) && ['k', 'f'].includes(event.key.toLowerCase()))) return;
      if (firstVisible('[aria-modal="true"], [role="menu"], [role="listbox"]') || target?.closest('[role="menu"], [role="listbox"], [role="dialog"], [aria-modal="true"]') || open) return;
      if (event.key === 'F10' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        const menu = firstVisible<HTMLButtonElement>('[data-main-menu]');
        if (menu) { event.preventDefault(); menu.focus(); menu.click(); }
        return;
      }
      if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey) {
        if (onDismiss?.()) event.preventDefault();
        else {
          const back = firstVisible<HTMLButtonElement>('[data-keyboard-back]');
          if (back) { event.preventDefault(); back.click(); }
        }
        return;
      }
      if (preferences) {
        const menu = firstVisible<HTMLButtonElement>('[data-main-menu]');
        if (menu && !menu.dispatchEvent(new Event('topomare:preferences', { cancelable: true }))) event.preventDefault();
        return;
      }
      if (shortcuts) {
        event.preventDefault();
        show();
        return;
      }
      if (!((event.key === '/' && !editing && !event.ctrlKey && !event.metaKey) || (event.ctrlKey || event.metaKey) && !event.shiftKey &&
        (event.key.toLowerCase() === 'k' || (event.key.toLowerCase() === 'f' && matchMedia('(display-mode: standalone)').matches)))) return;
      const search = firstVisible<HTMLInputElement>('[data-ui="directory-search"] input, [data-keyboard-search] input, input[type="search"]');
      if (search) { event.preventDefault(); search.focus(); search.select(); return; }
      const trigger = firstVisible<HTMLButtonElement>('[data-ui="directory-search-trigger"], [data-keyboard-search-trigger]');
      if (trigger) { event.preventDefault(); trigger.click(); }
    };
    document.addEventListener('keydown', handle);
    document.addEventListener('topomare:keyboard-shortcuts', show);
    return () => {
      document.removeEventListener('keydown', handle);
      document.removeEventListener('topomare:keyboard-shortcuts', show);
    };
  }, [onDismiss, open]);
  const text = copy[language];
  return open && <DialogPanel open finalFocus={returnFocus} title={text.title} onDismiss={() => setOpen(false)}
    actions={<Button variant="primary" onClick={() => setOpen(false)}>{text.done}</Button>}>
    <dl data-ui="keyboard-shortcuts">{text.rows.filter(([keys]) => canSend || keys !== 'Ctrl+Enter').map(([keys, action]) =>
      <div key={keys}><dt><kbd>{keys}</kbd></dt><dd>{action}</dd></div>)}</dl>
  </DialogPanel>;
}
