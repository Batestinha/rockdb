import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AdwaitaPreferencesGroup as Group,
  Button,
  ComboBox,
  Input,
  Switch,
  AdwaitaBanner,
} from '@topomare/ui'
import { RefreshCw, ShieldCheck, ChevronRight, Copy, Check } from 'lucide-react'
import { type AiView, aiView, aiTitle } from './ai-pages'
import type { Context } from './contract'
import { decode, platformRequest } from './transport'
import './ai-routing.css'

type Model = {
  model: string
  revision: string
  effort: string
  agent: boolean
  image: boolean
  enabled: boolean
  context: number
  input: number
  output: number
  levels?: string[]
}
type Account = {
  id: string
  kind: string
  label: string
  provider: string
  models: Model[]
  limit: number
  enabled: boolean
  slots: number
  endpoint: string
}
type Policy = {
  tier: string
  effort: string
  minimum: string
  prefer: string
  allow: string[]
  limit: number
}
type Limits = { mode: string; limit: number; benchLimit: number; benchCalls: number }
type Candidate = {
  label: string
  account: string
  model: string
  effort: string
  tier?: string
  reason: string
  cost: number
  ms: number | null
}
type Grade = Candidate & {
  task: string
  source?: string
  evidence?: { complete: boolean; results: { id: string; pass: boolean }[] }
}
type State = {
  rev: number
  tasks: string[]
  benchReady: boolean
  savedLogins?: string[]
  config: Limits & { accounts: Account[]; policies: Record<string, Policy> }
  targets: { id: string; provider: string; kind: string }[]
  grades: Grade[]
  usage: {
    account: string
    task: string
    bench: number
    calls: number
    tokens: number | null
    failures: number
    cost: number
    ms: number
    active: number
  }[]
  availability?: { task: string; state: string; at: number }[]
  pauses: { id: string; until: number; reason: string }[]
  history: { id: number; actor: string; at: number; action: string }[]
  audit: { actor: string; action: string; at: number; ref: string }[]
  attempts: {
    id: string
    at: number
    task: string
    account: string
    model: string
    effort: string
    status: string
    cost: number
    ms: number
  }[]
}
type Login = { url?: string; code?: string; needsCode?: boolean; state: string }
type Send = <T>(action: string, fields?: Record<string, unknown>, refresh?: boolean) => Promise<T | undefined>
const levels = ['low', 'medium', 'high']
const names: Record<string, string> = {
  Overview: 'Resumo',
  Accounts: 'Contas',
  Models: 'Modelos',
  Routing: 'Regras',
  Benchmarks: 'Avaliações',
  Usage: 'Consumo',
  low: 'Baixo',
  medium: 'Médio',
  high: 'Alto',
  balanced: 'Equilibrado',
  fast: 'Rápido',
  frontier: 'Avançado',
  shadow: 'Simulação',
  vision: 'Apenas visão',
  live: 'Produção',
  resident: 'Engenheiro residente',
  consult: 'Consulta',
  inventory: 'Inventário',
  draw: 'Desenho',
  investigate: 'Investigação',
  verify: 'Verificação',
  recover: 'Recuperação',
  endpoint: 'Destino alterado',
  disabled: 'Desativado',
  restricted: 'Restrito',
  capability: 'Incompatível',
  context: 'Contexto insuficiente',
  busy: 'Ocupado',
  unqualified: 'Sem qualificação',
  tier: 'Nível insuficiente',
  effort: 'Raciocínio insuficiente',
  deadline: 'Tempo insuficiente',
  unpriced: 'Sem preço',
  budget: 'Sem orçamento',
  limit: 'Limite atingido',
  auth: 'Acesso inválido',
  transient: 'Falha temporária',
  invalid: 'Resposta inválida',
  running: 'Em curso',
  ok: 'Concluído',
  interrupted: 'Interrompido',
  pending: 'Pendente',
  failed: 'Falhou',
  resumeNative: 'Retoma do Codex',
  connected: 'Ligada',
  disconnected: 'Desligada',
  subscription: 'Subscrição',
  api: 'API',
  local: 'Local',
  'benchmark allowance': 'Limite de avaliações',
  'previous failure': 'Falha anterior',
  settings: 'Definições',
  connect: 'Ligação',
  ready: 'Disponível',
  waiting: 'Em espera',
  reconciling: 'Em reconciliação',
  rotate: 'Troca de chave',
  account: 'Conta',
  models: 'Modelos',
  policy: 'Política',
  rollback: 'Reposição',
  initial: 'Inicial',
  handoff: 'Transição',
}
const money = (value: number) => '$' + (value / 1e6).toFixed(6).replace(/0{1,4}$/, '')
function Row({
  endpoint,
  title,
  subtitle,
  value,
  open,
}: {
  title: string
  endpoint?: string
  subtitle?: string
  value?: string
  open: () => void
}) {
  return (
    <button
      type="button"
      className="rs-row"
      data-endpoint={endpoint}
      onClick={open}
      aria-label={title}
      aria-description={[subtitle, value].filter(Boolean).join(' · ') || undefined}
    >
      <span className="rs-copy">
        <span>{title}</span>
        {subtitle && <small>{subtitle}</small>}
      </span>
      {value && <span className="rs-value">{value}</span>}
      <ChevronRight size={16} aria-hidden />
    </button>
  )
}
function Amount({
  label,
  value,
  onChange,
  scale = 1,
}: {
  label: string
  value: number
  onChange: (n: number) => void
  scale?: number
}) {
  return (
    <label className="rs-row">
      <span className="rs-copy">{label}</span>
      <Input
        aria-label={label}
        type="number"
        min={0}
        step={1 / scale}
        defaultValue={value / scale}
        onChange={(event) => onChange(Math.round(Number(event.target.value) * scale))}
      />
    </label>
  )
}
function Choice({
  label,
  value,
  values,
  onChange,
  name,
  disabled,
}: {
  disabled?: boolean
  label: string
  value: string
  values: string[]
  onChange: (v: string) => void
  name: (v: string) => string
}) {
  return (
    <label className="rs-row">
      <span className="rs-copy">{label}</span>
      <ComboBox<string>
        disabled={disabled}
        aria-label={label}
        value={value}
        onChange={onChange}
        options={values.map((value) => ({ value, label: name(value) }))}
      />
    </label>
  )
}
async function request<T>(body: object, signal?: AbortSignal) {
  const res = await platformRequest('/v1/rockdb/ai-routing', {
    method: 'POST',
    body: JSON.stringify(body),
    signal,
  })
  if ([401, 403].includes(res.status)) window.dispatchEvent(new Event('rockdb:reauthorize'))
  return decode<T>(res)
}
export default function AiRouting({ t, lang, access, params, navigate }: Context) {
  const [refreshKey, refresh] = useState(0)
  const [data, setData] = useState<State>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const tab = aiView(params)
  const selected = params.get('aiAccount')
  const go = (view: AiView, account?: string, replace = false) =>
    navigate('ai-routing', { aiView: view, aiAccount: account ?? null }, replace)
  const heading = useRef<HTMLDivElement>(null)
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
    if (heading.current?.parentElement) heading.current.parentElement.scrollTop = 0
    setError('')
  }, [tab, selected])
  const name = useCallback(
    (key: string) => t(key.charAt(0).toUpperCase() + key.slice(1), names[key] ?? key),
    [t],
  )
  const send: Send = async <T,>(action: string, fields: Record<string, unknown> = {}, refresh = true) => {
    setBusy(true)
    setError('')
    try {
      const answer = await request<T>({ action, rev: data?.rev, ...fields })
      if (refresh) {
        const next = action === 'state' ? (answer as State) : await request<State>({ action: 'state' })
        const created =
          action === 'connect'
            ? next.config.accounts.find((a) => !data?.config.accounts.some((old) => old.id === a.id))
            : undefined
        if (created) go('account', created.id, true)
        setData(next)
      }
      return answer
    } catch (e) {
      if ([401, 403].includes((e as { status: number }).status)) setData(undefined)
      setError(
        (e as { status: number }).status === 409
          ? t('Settings changed. Refresh before editing.', 'As definições mudaram. Atualiza antes de editar.')
          : t(
              'Request failed. Check access, input and router availability.',
              'O pedido falhou. Verifica o acesso, os dados e a disponibilidade do serviço.',
            ),
      )
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (access.ingest?.configure) void send('state')
  }, [access.ingest?.configure])
  if (!access.ingest?.configure) return null
  return (
    <div
      className="rock-page rs-ai"
      role="group"
      aria-busy={busy}
      tabIndex={-1}
      ref={heading}
      aria-label={aiTitle(tab, t)}
    >
      <form
        hidden
        id="ai-refresh"
        onSubmit={(e) => {
          e.preventDefault()
          if (busy) return
          if (
            heading.current?.querySelector('[data-unsaved=true]') &&
            !confirm(t('Discard unsaved changes?', 'Descartar alterações por guardar?'))
          )
            return
          void send<State>('state').then((next) => {
            if (next) refresh((n) => n + 1)
          })
        }}
      />
      {error && (
        <AdwaitaBanner>
          <span role="alert">{error}</span>
        </AdwaitaBanner>
      )}
      {!data && busy && <p role="status">{t('Loading settings…', 'A carregar definições…')}</p>}
      {data && (
        <fieldset disabled={busy} className="rs-stack">
          <Panel
            key={JSON.stringify([tab, selected, data.rev, refreshKey])}
            {...{ t, lang, data, send, tab, name, selected, go }}
          />
        </fieldset>
      )}
    </div>
  )
}
type Props = Pick<Context, 't' | 'lang'> & {
  data: State
  send: Send
  tab: AiView
  name: (x: string) => string
  selected: string | null
  go: (view: AiView, account?: string) => void
}
function Panel({ data: d, send, t, lang, tab, name, selected, go }: Props) {
  const c = d.config,
    accounts = c.accounts
  const account = accounts.find((a) => a.id === selected)
  const [task, choose] = useState(d.tasks[0])
  const [settings, set] = useState<Limits>({
    limit: c.limit,
    mode: c.mode,
    benchLimit: c.benchLimit,
    benchCalls: c.benchCalls,
  })
  const [endpoint, target] = useState(d.targets[0]?.id ?? ''),
    [query, filter] = useState('')
  const [policy, setPolicy] = useState(c.policies[task])
  const changedPolicy = JSON.stringify(policy) !== JSON.stringify(c.policies[task])
  const [preview, show] = useState<Candidate[]>(),
    [tokens, estimate] = useState(4096)
  const date = (n: number) => new Date(n).toLocaleString(lang)
  const label = (id: string) => accounts.find((a) => a.id === id)?.label ?? id
  const taskPicker = (
    <Choice
      label={t('Task', 'Tarefa')}
      value={task}
      values={d.tasks}
      name={name}
      onChange={(v) => {
        if (
          changedPolicy &&
          !confirm(t('Discard changes to this rule?', 'Descartar alterações a esta regra?'))
        )
          return
        choose(v)
        setPolicy(c.policies[v])
        show(undefined)
      }}
    />
  )
  const dollars = t('Monthly limit in USD', 'Limite mensal em USD')
  const search = (
    <Input
      type="search"
      aria-label={t('Filter', 'Filtrar')}
      placeholder={t('Filter', 'Filtrar')}
      value={query}
      onChange={(e) => filter(e.target.value)}
    />
  )
  const contains = (s: string) => s.toLowerCase().includes(query.toLowerCase())
  if (tab === 'home') {
    const total = d.usage.reduce((sum, r) => sum + r.cost, 0)
    return (
      <>
        <Group
          title={t('Accounts', 'Contas')}
          description={t(
            'Accounts are listed in priority order.',
            'As contas estão por ordem de prioridade.',
          )}
        >
          {accounts.map((a) => {
            const subtitle =
              providerName(a.provider) +
              ' · ' +
              (a.endpoint === 'native'
                ? t('Managed on host', 'Gerida no servidor')
                : a.kind === 'subscription'
                  ? t('Subscription', 'Subscrição')
                  : a.kind === 'api'
                    ? 'API'
                    : t('Local', 'Local'))
            const state = !a.enabled
              ? t('Disabled', 'Inativa')
              : a.endpoint === 'native'
                ? a.models[0]?.model
                : a.kind === 'subscription'
                  ? d.savedLogins?.includes(a.id)
                    ? t('Connected', 'Ligada')
                    : t('Sign In Required', 'Iniciar sessão')
                  : undefined
            return (
              <Row
                key={a.id}
                endpoint={a.endpoint}
                title={a.label}
                subtitle={subtitle}
                value={state}
                open={() => go('account', a.id)}
              />
            )
          })}
          <button type="button" className="rs-row rs-add" onClick={() => go('add')}>
            {aiTitle('add', t)}…
          </button>
        </Group>
        <Group title={t('Routing', 'Encaminhamento')}>
          <Row
            title={aiTitle('mode', t)}
            value={name(c.mode)}
            subtitle={
              c.mode === 'shadow'
                ? t(
                    'Codex handles all requests. The router records its choices.',
                    'O Codex trata de todos os pedidos. O sistema regista as suas escolhas.',
                  )
                : c.mode === 'vision'
                  ? t('Only image tasks are routed.', 'Só as imagens são encaminhadas.')
                  : t('Routing is active for all tasks.', 'Todas as tarefas são encaminhadas.')
            }
            open={() => go('mode')}
          />
          <Row
            title={aiTitle('rules', t)}
            subtitle={t(
              'Choose models and preview routing for each task.',
              'Escolhe os modelos e simula o encaminhamento de cada tarefa.',
            )}
            open={() => go('rules')}
          />
          <Row
            title={aiTitle('benchmarks', t)}
            value={d.benchReady ? undefined : t('Test Pack Required', 'Testes necessários')}
            open={() => go('benchmarks')}
          />
        </Group>
        <Group title={t('Activity', 'Atividade')}>
          <Row
            title={aiTitle('usage', t)}
            value={money(total)}
            subtitle={t('This month in UTC', 'Este mês em UTC')}
            open={() => go('usage')}
          />
          <Row
            title={aiTitle('workers', t)}
            value={d.pauses.length ? String(d.pauses.length) + t(' on hold', ' em espera') : undefined}
            open={() => go('workers')}
          />
          <Row title={aiTitle('history', t)} open={() => go('history')} />
        </Group>
        {d.usage.reduce((sum, r) => sum + r.cost, 0) >= c.limit * 0.8 && c.limit > 0 && (
          <p role="alert">
            {t(
              'At least 80% of your monthly API budget is reserved or spent.',
              'Já reservaste ou gastaste pelo menos 80% do orçamento mensal de API.',
            )}
          </p>
        )}
      </>
    )
  }
  if (tab === 'mode') {
    const dirty =
      settings.mode !== c.mode ||
      settings.limit !== c.limit ||
      settings.benchLimit !== c.benchLimit ||
      settings.benchCalls !== c.benchCalls
    return (
      <>
        <Group title={t('Routing Mode', 'Modo de encaminhamento')}>
          {[
            [
              'shadow',
              t('Record choices and keep using Codex.', 'Registar as escolhas e continuar a usar o Codex.'),
            ],
            ['vision', t('Route image tasks only.', 'Encaminhar apenas tarefas de imagem.')],
            [
              'live',
              t(
                'Route image tasks and the resident engineer.',
                'Encaminhar as imagens e o engenheiro residente.',
              ),
            ],
          ].map(([mode, note]) => (
            <label className="rs-row" key={mode}>
              <input
                type="radio"
                name="ai-mode"
                checked={settings.mode === mode}
                onChange={() => set({ ...settings, mode })}
              />
              <span className="rs-copy">
                {name(mode)}
                <small>{note}</small>
              </span>
            </label>
          ))}
        </Group>
        <Group
          title={t('Monthly Limits', 'Limites mensais')}
          description={t(
            'Set a limit to zero to block that type of spending or request.',
            'Um limite de zero bloqueia esse tipo de gasto ou pedido.',
          )}
        >
          <Amount
            label={t('API spend (USD)', 'Gastos de API (USD)')}
            value={settings.limit}
            scale={1e6}
            onChange={(limit) => set({ ...settings, limit })}
          />
          <Amount
            label={t('Benchmark spend (USD)', 'Avaliações (USD)')}
            value={settings.benchLimit}
            scale={1e6}
            onChange={(benchLimit) => set({ ...settings, benchLimit })}
          />
          <Amount
            label={t('Benchmark calls', 'Pedidos de avaliação')}
            value={settings.benchCalls}
            onChange={(benchCalls) => set({ ...settings, benchCalls })}
          />
        </Group>
        <Button
          className="rs-apply"
          variant="primary"
          disabled={!dirty}
          data-unsaved={dirty}
          onClick={() => send('settings', { ...settings })}
        >
          {t('Apply', 'Aplicar')}
        </Button>
      </>
    )
  }
  if (tab === 'workers')
    return (
      <Group title={t('Worker activity and holds', 'Atividade e esperas')}>
        {d.availability?.map((r) => (
          <p key={r.task}>
            {name(r.task)} · {name(r.state)} · {date(r.at)}
          </p>
        ))}
        {d.pauses.map((x) => (
          <p key={x.id}>
            {label(x.id.split('/')[0])} · {name(x.reason)} ·{' '}
            {x.until > 8e15 ? t('Sign in again', 'Volta a iniciar sessão') : date(x.until)}
            {x.id === 'resident-codex' && x.reason === 'auth' && (
              <Button
                onClick={() => {
                  if (
                    confirm(
                      t(
                        'Confirm that the resident Codex sign-in has been restored on the host.',
                        'Confirma que a sessão do Codex residente foi restabelecida no servidor.',
                      ),
                    )
                  )
                    void send('resumeNative', { account: x.id, confirmed: true })
                }}
              >
                {t('Resume after sign-in', 'Retomar após início de sessão')}
              </Button>
            )}
          </p>
        ))}
        {d.attempts
          .filter((x) => x.status === 'running')
          .map((x) => (
            <p key={x.id}>
              {date(x.at)} · {name(x.task)} · {label(x.account)} · {x.model}
              {Date.now() - x.at > 3600000 && (
                <Button
                  onClick={() => {
                    if (
                      confirm(
                        t(
                          'Confirm that the worker has stopped and all receipts have been reconciled.',
                          'Confirma que o processo parou e que todos os comprovativos foram verificados.',
                        ),
                      )
                    )
                      void send('release', { account: x.account, lease: x.id, reconciled: true })
                  }}
                >
                  {t('Release stalled reservation', 'Libertar reserva bloqueada')}
                </Button>
              )}
            </p>
          ))}
        {!d.pauses.length && !d.attempts.some((x) => x.status === 'running') && (
          <p>{t('No active requests or holds.', 'Sem pedidos ativos ou esperas.')}</p>
        )}
      </Group>
    )
  if (tab === 'history')
    return (
      <Group>
        {d.history.map((r) => (
          <div className="rs-bar" key={r.id}>
            <span>
              #{r.id} · {date(r.at)} · {name(r.action)} · {r.actor}
            </span>
            {r.id !== d.rev && (
              <Button
                onClick={() => {
                  if (confirm(t('Restore revision ', 'Repor a revisão ') + r.id + '?'))
                    void send('rollback', { to: r.id })
                }}
              >
                {t('Restore', 'Repor')}
              </Button>
            )}
          </div>
        ))}
      </Group>
    )
  if (tab === 'add' && !endpoint)
    return <p>{t('No providers available.', 'Sem fornecedores disponíveis.')}</p>
  if (tab === 'add')
    return (
      <Group
        title={t('Provider Details', 'Dados do fornecedor')}
        description={t(
          'Connected accounts may receive private guide images, source excerpts and handoff context. Keys cannot be retrieved.',
          'As contas ligadas podem receber imagens privadas dos guias, excertos e contexto de transição. Não podes consultar as chaves guardadas.',
        )}
      >
        <form
          className="rs-stack"
          onSubmit={(e) => {
            e.preventDefault()
            const f = new FormData(e.currentTarget)
            void send('connect', {
              endpoint,
              label: f.get('label'),
              secret: f.get('secret') || undefined,
            })
          }}
        >
          <Choice
            label={t('Provider', 'Fornecedor')}
            values={d.targets.map((x) => x.id)}
            value={endpoint}
            onChange={target}
            name={(v) => {
              const target = d.targets.find((x) => x.id === v)!
              return (
                providerName(target.provider || v) +
                ' · ' +
                (target.kind === 'api'
                  ? 'API'
                  : target.kind === 'subscription'
                    ? t('Subscription', 'Subscrição')
                    : t('Local', 'Local')) +
                (v === target.provider || v === target.provider + '-login' ? '' : ' · ' + v)
              )
            }}
          />
          <label>
            {t('Account name', 'Nome da conta')}
            <Input name="label" required maxLength={70} />
          </label>
          {d.targets.find((x) => x.id === endpoint)?.kind !== 'subscription' && (
            <label>
              {t('API key', 'Chave de API')}
              <Input
                key={endpoint}
                name="secret"
                type="password"
                autoComplete="new-password"
                required={d.targets.find((x) => x.id === endpoint)?.kind === 'api'}
              />
            </label>
          )}
          <Button variant="primary" type="submit">
            {t('Add', 'Adicionar')}
          </Button>
        </form>
      </Group>
    )
  if (tab === 'account' || tab === 'models') {
    if (!account) return <p role="alert">{t('Account unavailable.', 'Conta indisponível.')}</p>
    if (tab === 'models') return <Models key={account.id} {...{ t, send, account, name }} />
    return (
      <AccountSettings
        a={account}
        i={accounts.indexOf(account)}
        count={accounts.length}
        rev={d.rev}
        saved={d.savedLogins?.includes(account.id)}
        onModels={() => go('models', account.id)}
        {...{ t, send, dollars }}
      />
    )
  }
  if (tab === 'rules')
    return (
      <>
        <Group>{taskPicker}</Group>
        <Group
          title={name(task)}
          description={t(
            'Qualified subscriptions first, then local models, then budgeted APIs. An empty selection allows all accounts.',
            'Primeiro as subscrições qualificadas, depois os modelos locais e as API com orçamento. Sem seleção, todas as contas são permitidas.',
          )}
        >
          <div key={task} className="rs-grid">
            <Choice
              label={t('Minimum tier', 'Nível mínimo')}
              value={policy.tier}
              values={['fast', 'balanced', 'frontier']}
              name={name}
              onChange={(tier) => setPolicy({ ...policy, tier })}
            />
            <Choice
              label={t('Minimum effort', 'Esforço mínimo')}
              value={policy.minimum}
              values={levels}
              name={name}
              onChange={(minimum) => setPolicy({ ...policy, minimum })}
            />
            <Choice
              label={t('Preferred effort', 'Esforço preferido')}
              value={policy.effort}
              values={levels}
              name={name}
              onChange={(effort) => setPolicy({ ...policy, effort })}
            />
            <Choice
              label={t('Preferred account', 'Conta preferida')}
              value={policy.prefer || '-'}
              values={['-', ...accounts.map((a) => a.id)]}
              name={(v) => (v === '-' ? t('Automatic', 'Automática') : label(v))}
              onChange={(v) => setPolicy({ ...policy, prefer: v === '-' ? '' : v })}
            />
            <Amount
              label={dollars}
              scale={1e6}
              value={policy.limit}
              onChange={(limit) => setPolicy({ ...policy, limit })}
            />
          </div>
          <div className="rs-choices">
            {accounts.map((a) => (
              <label key={a.id}>
                <input
                  type="checkbox"
                  checked={policy.allow.includes(a.id)}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      allow: e.target.checked
                        ? [...policy.allow, a.id]
                        : policy.allow.filter((v) => v !== a.id),
                    })
                  }
                />
                {a.label}
              </label>
            ))}
          </div>
          <Button
            variant="primary"
            disabled={!changedPolicy}
            data-unsaved={changedPolicy}
            onClick={() => send('policy', { task, policy })}
          >
            {t('Apply', 'Aplicar')}
          </Button>
        </Group>
        <Group
          title={t('Preview saved policy', 'Simular política guardada')}
          description={t(
            'No model call. Includes 4,096 output tokens.',
            'Sem pedidos ao modelo. Inclui 4096 tokens de resposta.',
          )}
        >
          <Amount
            label={t('Estimated input tokens', 'Tokens de entrada estimados')}
            value={tokens}
            onChange={estimate}
          />
          <Button
            onClick={async () =>
              show(
                (await send<{ candidates: Candidate[] }>('preview', { task, input: tokens }, false))
                  ?.candidates,
              )
            }
          >
            {t('Preview', 'Simular')}
          </Button>
          {preview?.map((row, i) => (
            <p key={i}>
              <strong>
                {i + 1}. {row.label}
              </strong>{' '}
              · {row.model} · {name(row.effort)} · {row.tier && name(row.tier)} · {money(row.cost)} ·{' '}
              {row.reason
                ? name(row.reason)
                : i === 0
                  ? t('Selected', 'Selecionado')
                  : t('Fallback', 'Alternativa')}
            </p>
          ))}
          {preview && !preview.some((x) => !x.reason) && (
            <p>{t('No eligible route. Work will wait.', 'Sem opção elegível. O trabalho fica em espera.')}</p>
          )}
        </Group>
      </>
    )
  if (tab === 'benchmarks')
    return (
      <>
        <Group>{taskPicker}</Group>
        {search}
        <Group
          title={t('Qualification', 'Qualificação')}
          description={
            d.benchReady
              ? t(
                  'Tests run automatically within the allowance.',
                  'Os testes são automáticos dentro dos limites.',
                )
              : t('Waiting for a reviewed test pack.', 'A aguardar testes revistos.')
          }
        >
          {d.grades
            .filter((g) => g.task === task && contains(label(g.account) + g.model))
            .map((g, i) => (
              <div className="rs-block" key={i}>
                <strong>
                  {label(g.account)} · {g.model} · {name(g.effort)}
                </strong>
                <p>
                  {g.source
                    ? t('Existing baseline', 'Referência atual')
                    : g.tier
                      ? name(g.tier)
                      : g.evidence?.complete
                        ? t('Failed', 'Falhou')
                        : t('Pending', 'Pendente')}
                </p>
                {g.evidence?.results.map((r) => (
                  <span key={r.id}>
                    {r.pass ? '✓' : '×'} {r.id}{' '}
                  </span>
                ))}
                {!g.source && (
                  <Button
                    onClick={() =>
                      send('retest', { account: g.account, task, model: g.model, effort: g.effort })
                    }
                  >
                    {t('Queue retest', 'Reavaliar')}
                  </Button>
                )}
              </div>
            ))}
        </Group>
      </>
    )
  return (
    <>
      {search}
      <Group title={t('This month in UTC', 'Este mês em UTC')}>
        {!d.usage.length && <p>{t('No routed usage this month.', 'Sem consumo encaminhado este mês.')}</p>}
        {d.usage
          .filter((r) => contains(label(r.account) + name(r.task)))
          .map((r, i) => (
            <div key={i} className="rs-block">
              <strong>
                {label(r.account)} · {name(r.task)} {r.bench ? name('Benchmarks') : ''}
              </strong>
              <p>
                {r.calls} {t('calls', 'pedidos')} · {r.failures} {t('failures', 'falhas')} · {r.tokens ?? '—'}{' '}
                tokens · {money(r.cost)} · {Math.round(r.ms)} ms
              </p>
            </div>
          ))}
      </Group>
      <Group title={t('Recent calls', 'Pedidos recentes')}>
        {!d.attempts.length && <p>{t('No recent calls.', 'Sem pedidos recentes.')}</p>}
        {d.attempts
          .filter((r) => contains(label(r.account) + name(r.task) + r.model))
          .map((r) => (
            <p key={r.id}>
              {date(r.at)} · {name(r.task)} · {label(r.account)} · {r.model} · {name(r.effort)} ·{' '}
              {name(r.status)} · {money(r.cost)}
            </p>
          ))}
      </Group>
      <Group title={t('Handoffs and operations', 'Transições e operações')}>
        {d.audit.map((r, i) => (
          <p key={i}>
            {date(r.at)} · {name(r.action)} · {r.actor} {label(r.ref)}
          </p>
        ))}
      </Group>
    </>
  )
}
function providerName(id: string) {
  const names: Record<string, string> = {
    openai: 'OpenAI',
    anthropic: 'Anthropic',
    openrouter: 'OpenRouter',
    google: 'Google',
    xai: 'xAI',
  }
  return names[id] ?? id.charAt(0).toUpperCase() + id.slice(1)
}
function AccountSettings({
  a,
  i,
  count,
  t,
  rev,
  saved,
  send,
  onModels,
  dollars,
}: {
  a: Account
  i: number
  count: number
  t: Context['t']
  rev: number
  saved?: boolean
  send: Send
  onModels: () => void
  dollars: string
}) {
  const [limit, cap] = useState(a.limit),
    [slots, size] = useState(a.slots)
  const save = (changes: Partial<Pick<Account, 'enabled' | 'limit' | 'slots'>> & { order?: number }) =>
    send('account', {
      account: a.id,
      enabled: a.enabled,
      slots: a.slots,
      limit: a.limit,
      order: i,
      ...changes,
    })
  const native = a.endpoint === 'native'
  const subscription = a.kind === 'subscription' && !native
  const dirty = a.limit !== limit || slots !== a.slots
  return (
    <>
      <Group
        title={a.label}
        description={
          providerName(a.provider) +
          ' · ' +
          (native
            ? t('Managed on host', 'Gerida no servidor')
            : subscription
              ? t('Subscription', 'Subscrição')
              : a.endpoint)
        }
      >
        {subscription && (
          <SignIn
            key={a.id}
            account={a.id}
            rev={rev}
            saved={saved}
            t={t}
            onConnected={() => void send('state')}
          />
        )}
        {a.kind === 'api' && (
          <form
            className="rs-controls"
            onSubmit={(e) => {
              e.preventDefault()
              const key = new FormData(e.currentTarget).get('key')
              e.currentTarget.reset()
              if (
                confirm(
                  t('Replace the key and requalify models?', 'Substituir a chave e reavaliar os modelos?'),
                )
              )
                void send('rotate', { account: a.id, secret: key })
            }}
          >
            <Input
              type="password"
              autoComplete="new-password"
              name="key"
              placeholder={t('New API key', 'Nova chave de API')}
              aria-label={t('New API key', 'Nova chave de API')}
              required
            />
            <Button type="submit">{t('Replace Key', 'Substituir chave')}</Button>
          </form>
        )}
        <Row
          title={t('Models', 'Modelos')}
          value={native ? a.models[0]?.model : String(a.models.length)}
          open={onModels}
        />
      </Group>
      <Group title={t('Routing', 'Encaminhamento')}>
        <label className="rs-row">
          <span className="rs-copy">
            {t('Use Account', 'Usar conta')}
            <small>
              {t('Allow qualified models to handle requests.', 'Permitir pedidos aos modelos qualificados.')}
            </small>
          </span>
          <Switch
            aria-label={t('Use Account', 'Usar conta')}
            checked={a.enabled}
            disabled={dirty}
            onChange={(enabled) => void save({ enabled })}
          />
        </label>
        {count > 1 && (
          <Choice
            disabled={dirty}
            label={t('Priority', 'Prioridade')}
            value={String(i + 1)}
            values={Array.from({ length: count }, (_, index) => String(index + 1))}
            name={(v) => v}
            onChange={(v) => void save({ order: Number(v) - 1 })}
          />
        )}
      </Group>
      {!subscription && (
        <>
          <Group title={t('Limits', 'Limites')}>
            {a.kind === 'api' && <Amount label={dollars} scale={1e6} value={limit} onChange={cap} />}
            <Amount label={t('Concurrent Requests', 'Pedidos simultâneos')} value={slots} onChange={size} />
          </Group>
          {dirty && (
            <Button
              variant="primary"
              data-unsaved
              className="rs-apply"
              onClick={() => void save({ slots, limit })}
            >
              {t('Apply', 'Aplicar')}
            </Button>
          )}
        </>
      )}
    </>
  )
}

// Keep status checks local to this account. A background refresh must not
// disable the rest of the form or interrupt a code being typed.
function SignIn({
  account,
  rev,
  saved,
  onConnected,
  t,
}: {
  account: string
  rev: number
  saved?: boolean
  onConnected: () => void
  t: Context['t']
}) {
  const [login, show] = useState<Login | undefined>(saved ? { state: 'connected' } : undefined)
  const [copied, markCopied] = useState(false)
  const [sending, setSending] = useState(false)
  const current = useRef<AbortController | null>(null)
  useEffect(() => () => current.current?.abort(), [])
  const sign = async (action: 'login' | 'status' | 'code', code?: string) => {
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    const { signal } = controller
    const expires = Date.now() + 300000
    let timer: number
    signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true })
    setSending(true)
    if (action === 'login') {
      markCopied(false)
      show({ state: 'pending' })
    }
    const check = async (op: typeof action, value?: string) => {
      try {
        const result = await request<Login>({ action: op, rev, account, code: value }, signal)
        if (signal.aborted) return
        if (result.state === 'pending') {
          if (Date.now() >= expires) return show({ state: 'expired' })
          timer = window.setTimeout(() => void check('status'), result.url ? 3000 : 1000)
        }
        if (result.state === 'connected' && !saved) onConnected()
        show(result)
      } catch (error) {
        if (!signal.aborted)
          show({ state: (error as { status?: number }).status === 409 ? 'conflict' : 'error' })
      } finally {
        if (!signal.aborted) setSending(false)
      }
    }
    await check(action, code)
  }
  const pending = login?.state === 'pending'
  const link = pending && login.url?.startsWith('https://') ? login.url : undefined
  function message() {
    switch (login?.state) {
      case 'connected':
        return t('Connected', 'Ligada')
      case 'conflict':
        return t(
          'Settings changed. Refresh before editing.',
          'As definições mudaram. Atualiza antes de editar.',
        )
      case 'error':
        return t(
          'Could not confirm sign-in. Select Check sign-in to retry.',
          'Não foi possível confirmar a sessão. Seleciona Verificar sessão para tentar novamente.',
        )
      case 'disconnected':
        return t('Disconnected', 'Desligada')
      case 'pending':
        if (!link) return t('Preparing the sign-in link…', 'A preparar a ligação para iniciar sessão…')
        if (login.needsCode)
          return t(
            'Open the provider and paste the returned code below.',
            'Abre o fornecedor e cola abaixo o código recebido.',
          )
        return t(
          'Complete sign-in with the provider. This page checks automatically.',
          'Conclui o início de sessão no fornecedor. Esta página verifica a sessão automaticamente.',
        )
      default:
        return t(
          'Sign-in failed or expired. Sign in again.',
          'O início de sessão falhou ou expirou. Inicia sessão novamente.',
        )
    }
  }
  const connected = login?.state === 'connected'
  const checkTitle = t('Check Sign-In', 'Verificar sessão')
  return (
    <>
      <div className="rs-row">
        <span className="rs-copy">
          {t('Sign-In', 'Sessão')}
          <small role="status">
            {login ? message() : t('Sign in to set up models.', 'Inicia sessão para configurar modelos.')}
          </small>
        </span>
        <span className="rs-sign-actions">
          {!pending && (
            <Button disabled={sending} onClick={() => sign('login')}>
              {connected ? t('Sign In Again', 'Voltar a iniciar sessão') : t('Sign In', 'Iniciar sessão')}
            </Button>
          )}
          <Button
            variant="text"
            disabled={sending}
            aria-label={checkTitle}
            title={checkTitle}
            icon={<RefreshCw size={16} />}
            onClick={() => sign('status')}
          />
        </span>
      </div>
      {pending && link && (
        <>
          {login.code && (
            <div className="rs-row">
              <span className="rs-copy">{t('Device Code', 'Código do dispositivo')}</span>
              <strong className="rs-code">{login.code}</strong>
              {navigator.clipboard && (
                <Button
                  variant="text"
                  aria-label={
                    copied ? t('Copied', 'Copiado') : t('Copy Device Code', 'Copiar código do dispositivo')
                  }
                  title={t('Copy Device Code', 'Copiar código do dispositivo')}
                  icon={copied ? <Check size={16} /> : <Copy size={16} />}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(login.code!)
                      markCopied(true)
                    } catch {
                      markCopied(false)
                    }
                  }}
                />
              )}
            </div>
          )}
          <a className="rs-row rs-add" href={link} rel="noreferrer noopener" target="_blank">
            {t('Open Provider', 'Abrir fornecedor')}
          </a>
          {login.needsCode && (
            <form
              className="rs-controls"
              onSubmit={(e) => {
                e.preventDefault()
                void sign('code', String(new FormData(e.currentTarget).get('code')).trim())
                e.currentTarget.reset()
              }}
            >
              <Input
                type="password"
                autoComplete="off"
                placeholder={t('Sign-in code', 'Código de acesso')}
                aria-label={t('Sign-in code', 'Código de acesso')}
                name="code"
                required
              />
              <Button type="submit" disabled={sending}>
                {t('Submit Code', 'Enviar código')}
              </Button>
            </form>
          )}
        </>
      )}
    </>
  )
}
function Models({
  t,
  account: a,
  send,
  name,
}: {
  t: Context['t']
  account: Account
  send: Send
  name: (key: string) => string
}) {
  const [models, set] = useState(a.models),
    [catalog, list] = useState<Model[]>([]),
    [query, filter] = useState('')
  const update = (i: number, fields: Partial<Model>) =>
    set(models.map((m, j) => (i === j ? { ...m, ...fields } : m)))
  if (a.endpoint === 'native')
    return (
      <Group title={a.label}>
        <p>
          <ShieldCheck size={18} /> {a.models[0].model} · {name('high')} ·{' '}
          {t('Existing Codex baseline', 'Referência atual do Codex')}
        </p>
      </Group>
    )
  return (
    <>
      <Group
        title={t('Available models', 'Modelos disponíveis')}
        description={t(
          'Check access and discover models. Subscription suggestions still require qualification.',
          'Verifica o acesso e procura modelos. As sugestões de subscrição precisam de qualificação.',
        )}
      >
        <Button
          onClick={async () =>
            list((await send<{ models: Model[] }>('discover', { account: a.id }, false))?.models ?? [])
          }
        >
          {t('Discover models', 'Procurar modelos')}
        </Button>
        <Input
          type="search"
          placeholder={t('Search models', 'Pesquisar modelos')}
          aria-label={t('Search models', 'Pesquisar modelos')}
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
        {catalog
          .filter((m) => m.model.toLowerCase().includes(query.toLowerCase()))
          .slice(0, 30)
          .map((m) => (
            <div key={m.model} className="rs-bar">
              {m.model}
              <div className="rock-actions">
                {(m.levels ?? levels).map((effort) => (
                  <Button
                    key={effort}
                    disabled={models.some(
                      (x) => x.model === m.model && x.effort === effort && x.revision === m.revision,
                    )}
                    onClick={() =>
                      set([
                        ...models.filter((x) => x.model !== m.model || x.effort !== effort),
                        { ...m, effort, enabled: true },
                      ])
                    }
                  >
                    + {name(effort)}
                  </Button>
                ))}
              </div>
            </div>
          ))}
      </Group>
      <Group
        title={t('Add an unlisted model', 'Adicionar um modelo não listado')}
        description={t(
          'Enter an image-capable model ID and its version. The model must pass each task’s benchmarks before use.',
          'Indica o identificador e a versão de um modelo com visão. O modelo tem de passar as avaliações de cada tarefa antes de ser usado.',
        )}
      >
        <form
          className="rs-stack"
          onSubmit={(event) => {
            event.preventDefault()
            const fields = new FormData(event.currentTarget)
            const model = String(fields.get('model')).trim(),
              revision = String(fields.get('revision')).trim(),
              effort = String(fields.get('effort'))
            set([
              ...models.filter((m) => m.model !== model || m.effort !== effort),
              {
                model,
                revision,
                effort,
                image: true,
                agent: true,
                context: Number(fields.get('context')),
                enabled: true,
                input: 0,
                output: 0,
              },
            ])
            event.currentTarget.reset()
          }}
        >
          <div className="rs-grid">
            <label>
              {t('Model ID', 'ID do modelo')}
              <Input name="model" maxLength={150} required />
            </label>
            <label>
              {t('Revision', 'Versão')}
              <Input name="revision" maxLength={150} required />
            </label>
            <label>
              {t('Context tokens', 'Tokens de contexto')}
              <Input type="number" min={1} max={10000000} name="context" required />
            </label>
          </div>
          <div className="rock-actions">
            {levels.map((e) => (
              <label key={e}>
                <input type="radio" name="effort" value={e} defaultChecked={e === 'high'} />
                {name(e)}
              </label>
            ))}
          </div>
          <Button type="submit">{t('Add to list', 'Adicionar à lista')}</Button>
        </form>
      </Group>
      <Group
        title={t('Configured models', 'Modelos configurados')}
        description={t(
          'Enter upper-bound rates per million tokens. Unpriced paid models remain blocked.',
          'Indica os preços máximos por milhão de tokens. Os modelos pagos sem preço ficam bloqueados.',
        )}
      >
        {models.map((m, i) => (
          <div className="rs-block" key={m.model + m.revision + m.effort}>
            <div className="rs-bar">
              <strong>
                {m.model} · {name(m.effort)}
              </strong>
              <Button onClick={() => update(i, { enabled: !m.enabled })}>
                {m.enabled ? t('Disable', 'Desativar') : t('Enable', 'Ativar')}
              </Button>
            </div>
            <p>
              {m.revision} · {m.image ? t('Images', 'Imagens') : t('Text only', 'Só texto')} ·{' '}
              {m.agent ? t('Agent candidate', 'Candidato a agente') : ''}
            </p>
            <div className="rs-grid">
              <Amount
                label={t('Context tokens', 'Tokens de contexto')}
                value={m.context}
                onChange={(context) => update(i, { context })}
              />
              {a.kind === 'api' && (
                <>
                  <Amount
                    label={t('Input USD / M', 'Entrada USD / M')}
                    scale={1000}
                    value={m.input}
                    onChange={(input) => update(i, { input })}
                  />
                  <Amount
                    label={t('Output USD / M', 'Saída USD / M')}
                    scale={1000}
                    value={m.output}
                    onChange={(output) => update(i, { output })}
                  />
                </>
              )}
            </div>
          </div>
        ))}
        <Button
          disabled={models === a.models}
          data-unsaved={models !== a.models}
          onClick={() => send('models', { account: a.id, models })}
        >
          {t('Save models', 'Guardar modelos')}
        </Button>
      </Group>
    </>
  )
}
