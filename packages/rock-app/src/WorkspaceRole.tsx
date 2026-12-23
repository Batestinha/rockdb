import { Tag } from '@topomare/ui'
import { ClipboardCheck, DraftingCompass, Mountain } from 'lucide-react'
import type { Context } from './contract'
import './workspace-role.css'

const roles = {
  climber: ['Climber', 'Escalador', Mountain],
  developer: ['Developer', 'Equipador', DraftingCompass],
  reviewer: ['Reviewer', 'Revisor', ClipboardCheck]
} as const

// Describe the open workspace. A grant on its own must never put the user
// in review mode, and a workspace label must never enable a capability.
export function workspaceRole({page, development, access}: Context) {
  if (!development || !access.development) return 'climber'
  const reviewingMap = page === 'osm' && access.actions.some(a =>
    a === 'rockdev.osm.review' || a === 'rockdev.osm.publish')
  if ((page === 'ingest' && access.ingest?.view) || reviewingMap) return 'reviewer'
  return 'developer'
}

export function WorkspaceRole({mode, t}: {mode: keyof typeof roles; t: Context['t']}) {
  const [en, pt, Icon] = roles[mode]
  return <Tag data-workspace-role={mode} color="var(--rock-role-ink)" role="status" aria-atomic="true"
    icon={<Icon aria-hidden size={15} />}>{t(en,pt)}</Tag>
}
