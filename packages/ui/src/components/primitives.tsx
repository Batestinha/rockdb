import { Dialog } from '@base-ui/react/dialog';
import { Menu } from '@base-ui/react/menu';
import type { ComponentProps } from 'react';

export const DropdownMenu = Menu.Root;
export const DropdownMenuTrigger = Menu.Trigger;
export function DropdownMenuItem({ className, ...props }: ComponentProps<typeof Menu.Item>) {
  return <Menu.Item className={typeof className === 'string' ? 'ui-menu-item ' + className : 'ui-menu-item'} {...props} />;
}
export function DropdownMenuContent({ align, className, ...props }: ComponentProps<typeof Menu.Popup> & { align?: 'start' | 'end' }) {
  return <Menu.Portal>
    <Menu.Positioner align={align ?? 'end'} sideOffset={6} style={{ zIndex: 1100 }}>
      <Menu.Popup className={'ui-menu ' + (className ?? '')} {...props} />
    </Menu.Positioner>
  </Menu.Portal>;
}

export const Sheet = Dialog.Root;
export const SheetClose = Dialog.Close;
export const SheetTitle = Dialog.Title;
export const SheetDescription = Dialog.Description;
export function SheetContent({ className, ...props }: ComponentProps<typeof Dialog.Popup>) {
  return <Dialog.Portal>
    <Dialog.Backdrop className="ui-backdrop fixed inset-0 z-[1000]" />
    <Dialog.Popup aria-modal="true" {...props} className={typeof className === 'string' ? 'adw-sheet ' + className : 'adw-sheet'} />
  </Dialog.Portal>;
}
