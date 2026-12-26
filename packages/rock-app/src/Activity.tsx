import {ObjectIcon} from '@topomare/rockexplorer/ObjectIcon'
import {useEffect, useState} from 'react'
import {AdwaitaPreferencesGroup as Group, AdwaitaStatusPage, Button, Input} from '@topomare/ui'
import {CircleCheck, CloudUpload, RefreshCw, Trash2, TriangleAlert} from 'lucide-react'
import type {Context} from './contract'
import {blocker, type Contribution} from './contribution-queue'
import {discardContribution, flushContributions, reapplyContribution, reloadContributions, retryContribution, unlockContributions, useContributions} from './contributions'
import {offlineUser} from './offline'

type Stored = Contribution & { refresh?: unknown }

/**
 * Activity: what this device has saved and what became of it. Saved work is sent by itself; this page is where a
 * person sees it waiting, and where a conflict, a withdrawn permission or a refusal is put in front of them.
 */
/** How far analysis has come, for the people who work with it: one line per region, and what failed said first. */
interface Plans { plans: { regionId:string; regionTitle:string; runner:string; state:string; cells:{waiting:number; running:number; completed:number; failed:number} }[] }
function Analysis({t, lang, navigate, request, access}: Context) {
  const [plans, setPlans] = useState<Plans['plans']>()
  useEffect(() => {
    let live = true
    request<Plans>('/development/v1/rockdev/detection/plans').then(value => { if (live) setPlans(value.plans) }, () => undefined)
    return () => { live = false }
  }, [request])
  const working = plans?.filter(plan => plan.runner === 'BUILT_IN' && plan.state !== 'CANCELLED' && plan.state !== 'SUPERSEDED') ?? []
  if (!working.length) return null
  const count = (value:number) => value.toLocaleString(lang)
  return <Group title={t('Analysis', 'Análise')} description={t('Ground being analysed for leads, in the background.', 'Terreno a ser analisado em busca de pistas, em segundo plano.')}>
    {[...new Set(working.map(plan => plan.regionId))].map(region => {
      const own = working.filter(plan => plan.regionId === region), sum = (key:'waiting'|'running'|'completed'|'failed') => own.reduce((total, plan) => total + plan.cells[key], 0)
      const paused = own.every(plan => plan.state === 'PAUSED')
      return <article key={region} className="rock-row rock-activity" data-analysis={region} data-state={sum('failed') ? 'FAILED' : sum('running') ? 'RUNNING' : sum('waiting') ? 'WAITING' : 'COMPLETED'}>
        <div>
          <strong>{own[0]!.regionTitle}</strong>
          <p role="status">{[sum('failed') ? count(sum('failed')) + ' ' + t('failed', 'falharam') : null, sum('running') ? count(sum('running')) + ' ' + t('running', 'em curso') : null,
            sum('waiting') ? count(sum('waiting')) + ' ' + (paused ? t('waiting, paused', 'em espera, suspensa') : t('waiting', 'em espera')) : null,
            count(sum('completed')) + ' ' + t('cells analysed', 'células analisadas')].filter(Boolean).join(' · ')}</p>
        </div>
        {access.actions.includes('rockdev.admin') && <div className="rock-actions"><Button variant="text" onClick={() => navigate('admin', {admin:'detection'})}>{t('Open analysis', 'Abrir análise')}</Button></div>}
      </article>
    })}
  </Group>
}

export function Activity(ctx: Context) {
  const {t, lang, navigate} = ctx
  const {items, loaded, locked, sending, counts} = useContributions()
  const [online, setOnline] = useState(navigator.onLine && !offlineUser())
  const [busy, setBusy] = useState<string>()
  const [failed, fail] = useState<string>()
  useEffect(() => {
    const changed = () => setOnline(navigator.onLine && !offlineUser())
    window.addEventListener('online', changed); window.addEventListener('offline', changed)
    void reloadContributions()
    return () => { window.removeEventListener('online', changed); window.removeEventListener('offline', changed) }
  }, [])
  const time = (value: string | number) => new Date(value).toLocaleString(lang, {dateStyle: 'medium', timeStyle: 'short'})
  const run = (id: string, work: () => Promise<void>) => {
    if (busy) return
    setBusy(id); fail(undefined)
    void work().catch(() => fail(t('That did not work. Your saved work is unchanged.', 'Não funcionou. O trabalho guardado não foi alterado.'))).finally(() => setBusy(undefined))
  }
  const describe = (item: Contribution) => {
    const photos = item.files?.length ?? 0
    return [item.target?.name, photos ? photos + ' ' + (photos === 1 ? t('photograph', 'fotografia') : t('photographs', 'fotografias')) : null,
      t('Saved', 'Guardado') + ' ' + time(item.createdAt)].filter(Boolean).join(' · ')
  }
  const open = (item: Contribution) => item.target && !item.locals?.includes(item.target.id) &&
    <Button variant="text" onClick={() => navigate('explore', {selected: item.target!.id})}>{t('Open record', 'Abrir registo')}</Button>
  const remove = (item: Contribution) => <Button destructive variant="text" icon={<Trash2 size={16}/>} disabled={!!busy || sending === item.id} onClick={() => {
    const dependants = items.filter(other => other !== item && other.state !== 'DONE' && item.locals?.some(local => other.needs?.includes(local))).length
    const question = t('Permanently discard this saved work?', 'Descartar definitivamente este trabalho guardado?') +
      (dependants ? ' ' + t('Work saved for the same new place is discarded with it.', 'O trabalho guardado para o mesmo local novo é descartado também.') : '')
    if (window.confirm(question + ' “' + item.title + (item.target?.name ? ' · ' + item.target.name : '') + '”')) run(item.id, () => discardContribution(item.id))
  }}>{t('Discard', 'Descartar')}</Button>

  const places = new Map(ctx.waiting?.list().map(place => [place.contribution,place.kind]))
  const activityIcon = (id:string) => places.has(id) && <ObjectIcon kind={places.get(id)!} context="type"/>
  const waiting = items.filter(item => item.state === 'WAITING')
  const attention = items.filter(item => item.state === 'CONFLICT' || item.state === 'REVOKED' || item.state === 'REJECTED')
  const sent = items.filter(item => item.state === 'DONE').slice(-15).reverse()
  const status = (item: Contribution) => {
    if (sending === item.id) return t('Sending…', 'A enviar…')
    const held = blocker(items, item)
    if (held) return t('Waits for', 'Aguarda') + ' “' + held.title + (held.target?.name ? ' · ' + held.target.name : '') + '”'
    if (!online) return t('Will be sent when you are back online', 'Será enviado quando voltar a ter ligação')
    if (item.retryAt && item.retryAt > Date.now()) return t('Next attempt', 'Próxima tentativa') + ' ' + new Date(item.retryAt).toLocaleTimeString(lang, {timeStyle: 'short'}) +
      (item.status === 401 ? ' · ' + t('Sign in again to send it', 'Inicie sessão novamente para enviar') : '')
    return t('Ready to send', 'Pronto para enviar')
  }
  const explain = (item: Contribution) => item.state === 'CONFLICT'
    ? t('This record changed after you saw it. Your change was not applied, and nothing was overwritten.',
      'Este registo mudou depois de o ter visto. A sua alteração não foi aplicada e nada foi substituído.')
    : item.state === 'REVOKED'
      ? t('You no longer have access to make this change. It is still saved here.', 'Já não tem acesso para fazer esta alteração. Continua guardada aqui.')
      : t('The service did not accept this change. It is still saved here.', 'O serviço não aceitou esta alteração. Continua guardada aqui.')

  if (locked) return <section className="rock-page"><Group title={t('Saved work is locked', 'O trabalho guardado está bloqueado')}
    description={t('Work saved on this device is protected by your PIN. Enter it to see the work and let it be sent.',
      'O trabalho guardado neste dispositivo está protegido pelo seu PIN. Introduza-o para ver o trabalho e permitir o envio.')}>
    <form className="rock-form" onSubmit={event => {
      event.preventDefault()
      const form = event.currentTarget, pin = new FormData(form).get('pin')
      form.reset()
      if (typeof pin !== 'string' || !pin || busy) return
      setBusy('pin'); fail(undefined)
      void unlockContributions(pin).catch(() => fail(t('Could not unlock. Check the PIN and try again.', 'Não foi possível desbloquear. Verifique o PIN e tente novamente.')))
        .finally(() => setBusy(undefined))
    }}>
      <label className="rock-label"><span>PIN</span><Input type="password" required name="pin" inputMode="numeric" autoComplete="off" disabled={!!busy}/></label>
      {failed && <div role="alert" className="rock-alert">{failed}</div>}
      <Button type="submit" busy={busy === 'pin'}>{t('Unlock', 'Desbloquear')}</Button>
    </form></Group></section>
  if (loaded && !items.length) return <>
    <AdwaitaStatusPage icon={<CircleCheck/>} title={t('Nothing waiting', 'Nada pendente')}
      description={t('Work you save is sent by itself. Anything that cannot be sent appears here.',
        'O trabalho que guarda é enviado automaticamente. O que não puder ser enviado aparece aqui.')}/>
    {online && ctx.access.development && <section className="rock-page"><Analysis {...ctx}/></section>}
  </>
  return <section className="rock-page" aria-busy={!loaded}>
    {failed && <div role="alert" className="rock-alert">{failed}</div>}
    {!!attention.length && <Group title={t('Needs your attention', 'Requer a sua atenção')}>
      {attention.map(item => <article key={item.id} className="rock-row rock-activity" data-state={item.state}>
        <div>
          <strong><TriangleAlert size={16} aria-hidden/> {activityIcon(item.id)} {item.title}</strong>
          <p>{describe(item)}</p>
          <p>{explain(item)}</p>
          {item.error && <p><small>{t('Service message', 'Mensagem do serviço')}: {item.error}</small></p>}
        </div>
        <div className="rock-actions">
          {open(item)}
          {item.state === 'CONFLICT' && (item as Stored).refresh !== undefined && item.kind === 'REQUEST' &&
            <Button disabled={!online || !!busy} busy={busy === item.id} onClick={() => {
              if (window.confirm(t('Apply your saved change on top of the current record? Open the record first if you want to see what changed.',
                'Aplicar a alteração guardada sobre o registo atual? Abra primeiro o registo se quiser ver o que mudou.')))
                run(item.id, () => reapplyContribution(item.id))
            }}>{t('Apply my change to the current version', 'Aplicar a minha alteração à versão atual')}</Button>}
          {item.state !== 'CONFLICT' && <Button disabled={!online || !!busy} busy={busy === item.id} icon={<RefreshCw size={16}/>}
            onClick={() => run(item.id, () => retryContribution(item.id))}>{t('Try again', 'Tentar novamente')}</Button>}
          {remove(item)}
        </div>
      </article>)}
    </Group>}
    {!!waiting.length && <Group title={t('Waiting to be sent', 'A aguardar envio')}
      description={t('Encrypted on this device and sent automatically. You do not need to keep this page open.',
        'Cifrado neste dispositivo e enviado automaticamente. Não precisa de manter esta página aberta.')}>
      {waiting.map(item => <article key={item.id} className="rock-row rock-activity" data-state="WAITING">
        <div>
          <strong><CloudUpload size={16} aria-hidden/> {activityIcon(item.id)} {item.title}</strong>
          <p>{describe(item)}</p>
          <p role="status">{status(item)}{item.error && item.attempts > 0 && online ? ' · ' + item.error : ''}</p>
        </div>
        <div className="rock-actions">
          {online && !blocker(items, item) && sending !== item.id && <Button disabled={!!busy} busy={busy === item.id}
            onClick={() => run(item.id, () => retryContribution(item.id))}>{t('Send now', 'Enviar agora')}</Button>}
          {remove(item)}
        </div>
      </article>)}
    </Group>}
    {!!sent.length && <Group title={t('Sent', 'Enviado')}>
      {sent.map(item => <article key={item.id} className="rock-row rock-activity" data-state="DONE">
        <div>
          <strong><CircleCheck size={16} aria-hidden/> {activityIcon(item.id)} {item.title}</strong>
          <p>{[item.target?.name, item.finishedAt && t('Sent', 'Enviado') + ' ' + time(item.finishedAt)].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="rock-actions">{item.target && <Button variant="text" onClick={() => navigate('explore',
          {selected: item.assigned?.[item.target!.id] ?? item.target!.id})}>{t('Open record', 'Abrir registo')}</Button>}</div>
      </article>)}
    </Group>}
    {online && ctx.access.development && <Analysis {...ctx}/>}
    {online && counts.waiting > 0 && <div className="rock-actions"><Button icon={<RefreshCw size={16}/>} onClick={() => void flushContributions()}>
      {t('Send everything now', 'Enviar tudo agora')}</Button></div>}
  </section>
}
