import { Tag } from '@topomare/ui'
import { ClipboardCheck, DraftingCompass, Mountain } from 'lucide-react'
import type { Context } from './contract'
import {accountRole,workspace} from './navigation'
import './workspace-role.css'

const roles = {
  climber: ['Climber', 'Escalador', Mountain],
  developer: ['Developer', 'Equipador', DraftingCompass],
  reviewer: ['Reviewer', 'Revisor', ClipboardCheck]
} as const

// Keep the navigation accent tied to the open workspace.
export function workspaceRole({page, development, access}: Context) {
  if (!development || !access.development) return 'climber'
  const current=workspace(page,access)
  if(current==='review')return 'reviewer'
  return current==='work'||page==='admin'?'developer':'climber'
}

export function AccountBadge({access, t}: Pick<Context, 'access' | 't'>) {
  const mode = accountRole(access)
  const [en, pt, Icon] = roles[mode]
  return <Tag data-account-role={mode} className={'rock-role-' + mode}
    title={t('Account access', 'Acesso da conta')} color="var(--rock-role-ink)" role="status" aria-atomic="true"
    icon={<Icon aria-hidden size={15} />}>{t(en,pt)}</Tag>
}
