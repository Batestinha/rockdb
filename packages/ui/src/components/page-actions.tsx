import type { ReactNode } from "react";
import { Ellipsis } from "lucide-react";
import { Button } from "./button.js";
import { ActionMenu, useMediaQuery, type ActionMenuItem } from "./overlays.js";

export interface PageActionSpec {
  id: string;
  label: string;
  icon: ReactNode;
  run: () => void;
  disabled?: boolean | undefined;
  danger?: boolean | undefined;
}

export function PageActionToolbar({ primary, secondary = [], menu = [], overflowLabel = "More actions" }: {
  primary?: PageActionSpec | undefined;
  secondary?: readonly PageActionSpec[] | undefined;
  menu?: readonly ActionMenuItem[] | undefined;
  overflowLabel?: string | undefined;
}) {
  const compact = useMediaQuery("(max-width: 760px)");
  const direct = (action: PageActionSpec, active = false) => <Button key={action.id} data-primary-action={active || undefined}
    variant={active ? "primary" : "text"} icon={action.icon} destructive={action.danger}
    aria-label={action.label} title={action.label} disabled={action.disabled} onClick={action.run}>{(active && !compact) && action.label}</Button>;
  const overflow = [
    ...secondary.slice(compact ? 1 : 2).map(action => ({
      key: action.id, label: action.label, icon: action.icon, disabled: action.disabled, danger: action.danger, onClick: action.run,
    })),
    ...menu,
  ];
  return <div data-ui="page-action-toolbar">
    {primary && direct(primary, true)}
    {secondary.slice(0, compact ? 1 : 2).map(action => direct(action))}
    {overflow.length > 0 && <ActionMenu placement="bottomRight" actions={overflow}>
      <Button variant="text" aria-label={overflowLabel} icon={<Ellipsis size={18} />} />
    </ActionMenu>}
  </div>;
}
