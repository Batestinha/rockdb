import { useCallback, useEffect, useRef, useState } from 'react'
import { AdwaitaPreferencesGroup as Group, Button, ComboBox, Input } from '@topomare/ui'
import { RefreshCw, ArrowUp, ArrowDown, Route, ShieldCheck } from 'lucide-react'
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
const tabs = ['Overview', 'Accounts', 'Models', 'Routing', 'Benchmarks', 'Usage']
const levels = ['low', 'medium', 'high']
const names: Record<string, string> = {
  Overview: 'Resumo',
  Accounts: 'Contas',
  Models: 'Modelos',
  Routing: 'Encaminhamento',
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
    <label>
      {label}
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
}: {
  label: string
  value: string
  values: string[]
  onChange: (v: string) => void
  name: (v: string) => string
}) {
  return (
    <label>
      {label}
      <ComboBox<string>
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
export default function AiRouting({ t, lang, access }: Context) {
  const [data, setData] = useState<State>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [tab, setTab] = useState('Overview')
  const name = useCallback(
    (key: string) => t(key.charAt(0).toUpperCase() + key.slice(1), names[key] ?? key),
    [t],
  )
  const send: Send = async <T,>(action: string, fields: Record<string, unknown> = {}, refresh = true) => {
    setBusy(true)
    setError('')
    try {
      const answer = await request<T>({ action, rev: data?.rev, ...fields })
      if (refresh) setData(action === 'state' ? (answer as State) : await request<State>({ action: 'state' }))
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
    <div className="rock-page rs-ai" aria-busy={busy}>
      <div className="rs-bar">
        <h2>
          <Route size={21} /> {t('AI Routing', 'Encaminhamento de IA')}
        </h2>
        <Button disabled={busy} icon={<RefreshCw />} onClick={() => send('state')}>
          {t('Refresh', 'Atualizar')}
        </Button>
      </div>
      <div className="rock-actions">
        {tabs.map((x) => (
          <Button
            variant={tab === x ? 'primary' : 'text'}
            key={x}
            aria-pressed={tab === x}
            onClick={() => setTab(x)}
          >
            {name(x)}
          </Button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      {data && (
        <fieldset disabled={busy} className="rs-stack">
          <Panel key={tab + data.rev} {...{ t, lang, data, send, tab, name }} />
        </fieldset>
      )}
    </div>
  )
}
type Props = Pick<Context, 't' | 'lang'> & {
  data: State
  send: Send
  tab: string
  name: (x: string) => string
}
function Panel({ data: d, send, t, lang, tab, name }: Props) {
  const c = d.config,
    accounts = c.accounts
  const [id, select] = useState(accounts[0].id),
    [task, choose] = useState(d.tasks[0])
  const [settings, set] = useState<Limits>({
    limit: c.limit,
    mode: c.mode,
    benchLimit: c.benchLimit,
    benchCalls: c.benchCalls,
  })
  const [endpoint, target] = useState(d.targets[0].id),
    [query, filter] = useState('')
  const [policy, setPolicy] = useState(c.policies[task])
  const [preview, show] = useState<Candidate[]>(),
    [tokens, estimate] = useState(4096)
  const label = (id: string) => accounts.find((a) => a.id === id)?.label ?? id
  const account = accounts.find((a) => a.id === id)!
  const date = (n: number) => new Date(n).toLocaleString(lang)
  const accountPicker = (
    <Choice
      label={t('Account', 'Conta')}
      values={accounts.map((a) => a.id)}
      value={id}
      onChange={select}
      name={label}
    />
  )
  const taskPicker = (
    <Choice
      label={t('Task', 'Tarefa')}
      value={task}
      values={d.tasks}
      name={name}
      onChange={(v) => {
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
  if (tab === 'Overview')
    return (
      <>
        <div className="rs-grid">
          {[
            [t('Mode', 'Modo'), name(c.mode)],
            [t('Active requests', 'Pedidos ativos'), d.usage.reduce((n, r) => n + r.active, 0)],
            [t('Month to date', 'Este mês'), money(d.usage.reduce((n, r) => n + r.cost, 0))],
            [t('On hold', 'Em espera'), d.pauses.length],
          ].map(([k, v]) => (
            <div className="rs-stat" key={k}>
              {k}
              <strong>{v}</strong>
            </div>
          ))}
        </div>
        {d.usage.reduce((sum, r) => sum + r.cost, 0) >= c.limit * 0.8 && c.limit > 0 && (
          <p role="alert">
            {t(
              'At least 80% of your monthly API budget is reserved or spent.',
              'Já reservaste ou gastaste pelo menos 80% do orçamento mensal de API.',
            )}
          </p>
        )}
        <Group
          title={t('Operation and budgets', 'Operação e orçamentos')}
          description={t(
            'Shadow records choices only. Vision routes image tasks. Live also routes the engineer. Zero blocks paid calls.',
            'A simulação regista escolhas. A visão encaminha imagens. A produção inclui o engenheiro. Zero bloqueia pedidos pagos.',
          )}
        >
          <div className="rs-grid">
            <Choice
              label={t('Mode', 'Modo')}
              values={['shadow', 'vision', 'live']}
              value={settings.mode}
              onChange={(mode) => set({ ...settings, mode })}
              name={name}
            />
            <Amount
              label={dollars}
              value={settings.limit}
              scale={1e6}
              onChange={(limit) => set({ ...settings, limit })}
            />
            <Amount
              label={t('Benchmark USD per month', 'Avaliações em USD por mês')}
              value={settings.benchLimit}
              scale={1e6}
              onChange={(benchLimit) => set({ ...settings, benchLimit })}
            />
            <Amount
              label={t('Benchmark calls per month', 'Pedidos de avaliação por mês')}
              value={settings.benchCalls}
              onChange={(benchCalls) => set({ ...settings, benchCalls })}
            />
          </div>
          <Button onClick={() => send('settings', { ...settings })}>
            {t('Save settings', 'Guardar definições')}
          </Button>
        </Group>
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
        <Group title={t('Configuration history', 'Histórico de configuração')}>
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
      </>
    )
  if (tab === 'Accounts')
    return (
      <>
        <Group
          title={t('Connect account', 'Ligar conta')}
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
              void send('connect', { endpoint, label: f.get('label'), secret: f.get('secret') || undefined })
            }}
          >
            <Choice
              label={t('Provider', 'Fornecedor')}
              values={d.targets.map((x) => x.id)}
              value={endpoint}
              onChange={target}
              name={(v) => v + ' · ' + name(d.targets.find((x) => x.id === v)!.kind)}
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
            <Button type="submit">{t('Connect', 'Ligar')}</Button>
          </form>
        </Group>
        {accounts.map((a, i) => (
          <AccountSettings key={a.id} rev={d.rev} {...{ a, i, t, send, count: accounts.length, dollars }} />
        ))}
      </>
    )
  if (tab === 'Models')
    return (
      <>
        {accountPicker}
        <Models key={id} {...{ t, send, account, name }} />
      </>
    )
  if (tab === 'Routing')
    return (
      <>
        {taskPicker}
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
          <div className="rock-actions">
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
          <Button onClick={() => send('policy', { task, policy })}>
            {t('Save policy', 'Guardar política')}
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
  if (tab === 'Benchmarks')
    return (
      <>
        {taskPicker}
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
function AccountSettings({
  rev,
  a,
  i,
  t,
  send,
  count,
  dollars,
}: {
  rev: number
  a: Account
  i: number
  count: number
  t: Context['t']
  send: Send
  dollars: string
}) {
  const [limit, cap] = useState(a.limit),
    [slots, size] = useState(a.slots)
  const save = (order = i, enabled = a.enabled) =>
    send('account', { account: a.id, enabled, slots, limit, order })
  return (
    <Group title={a.label} description={a.provider + ' · ' + a.endpoint}>
      <div className="rs-bar">
        <strong>
          #{i + 1} {a.enabled ? t('Enabled', 'Ativa') : t('Disabled', 'Inativa')}
        </strong>
        <div className="rock-actions">
          <Button
            disabled={i === 0}
            aria-label={t('Move up', 'Subir')}
            icon={<ArrowUp />}
            onClick={() => save(i - 1)}
          />
          <Button
            disabled={i === count - 1}
            aria-label={t('Move down', 'Descer')}
            icon={<ArrowDown />}
            onClick={() => save(i + 1)}
          />
          <Button onClick={() => save(i, !a.enabled)}>
            {a.enabled ? t('Disable', 'Desativar') : t('Enable', 'Ativar')}
          </Button>
        </div>
      </div>
      {a.kind === 'api' && (
        <form
          className="rock-actions"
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
            aria-label={t('New key', 'Nova chave')}
            required
          />
          <Button type="submit">{t('Replace key', 'Substituir chave')}</Button>
        </form>
      )}
      <div className="rs-grid">
        {a.kind === 'api' && <Amount label={dollars} scale={1e6} value={limit} onChange={cap} />}
        {(a.kind !== 'subscription' || a.endpoint === 'native') && (
          <Amount label={t('Concurrent requests', 'Pedidos simultâneos')} value={slots} onChange={size} />
        )}
      </div>
      <div className="rock-actions">
        <Button onClick={() => save()}>{t('Save limits', 'Guardar limites')}</Button>
      </div>
      {a.kind === 'subscription' && a.endpoint !== 'native' && <SignIn account={a.id} rev={rev} t={t} />}
    </Group>
  )
}

// Keep status checks local to this account. A background refresh must not
// disable the rest of the form or interrupt a code being typed.
function SignIn({ account, rev, t }: { account: string; rev: number; t: Context['t'] }) {
  const [login, show] = useState<Login>()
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
    if (action === 'login') show({ state: 'pending' })
    const check = async (op: typeof action, value?: string) => {
      try {
        const result = await request<Login>({ action: op, rev, account, code: value }, signal)
        if (signal.aborted) return
        if (result.state === 'pending') {
          if (Date.now() >= expires) return show({ state: 'expired' })
          timer = window.setTimeout(() => void check('status'), result.url ? 3000 : 1000)
        }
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
  return (
    <>
      <div className="rock-actions">
        <Button disabled={sending || pending} onClick={() => sign('login')}>
          {pending ? t('Signing in…', 'A iniciar sessão…') : t('Sign in', 'Iniciar sessão')}
        </Button>
        <Button disabled={sending} onClick={() => sign('status')}>
          {t('Check sign-in', 'Verificar sessão')}
        </Button>
      </div>
      {login && (
        <div className="rs-block">
          <div role="status">{message()}</div>
          {link && (
            <p>
              <a href={link} rel="noreferrer noopener" target="_blank">
                {t('Open provider', 'Abrir fornecedor')}
              </a>
              {login.code && (
                <>
                  {' '}
                  · {t('Device code', 'Código do dispositivo')} <strong>{login.code}</strong>
                </>
              )}
            </p>
          )}
          {pending && login.needsCode && (
            <form
              className="rock-actions"
              onSubmit={(e) => {
                e.preventDefault()
                void sign('code', String(new FormData(e.currentTarget).get('code')).trim())
                e.currentTarget.reset()
              }}
            >
              <Input
                aria-label={t('Sign-in code', 'Código de acesso')}
                type="password"
                autoComplete="off"
                name="code"
                required
              />
              <Button disabled={sending} type="submit">
                {t('Submit code', 'Enviar código')}
              </Button>
            </form>
          )}
        </div>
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
        <Button onClick={() => send('models', { account: a.id, models })}>
          {t('Save models', 'Guardar modelos')}
        </Button>
      </Group>
    </>
  )
}
