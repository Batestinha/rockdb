// The contribution queue's rules, free of storage and network so they can be tested exactly.
//
// A contribution is one saved piece of work: either a single idempotent write (its body carries the mutation
// identifier and the record revisions it expects) or a batch of dependent operations (a new place with its
// photographs and drawings) for RockDev's offline synchronisation. It is stored on the device first, sent when the
// connection and permissions allow, and never sent twice as a different mutation.

import type {WaitingPlace} from './contract'

export type ContributionState = 'WAITING' | 'DONE' | 'CONFLICT' | 'REVOKED' | 'REJECTED'
export interface ContributionFile { localPhotoId: string; operationId: string; fileName: string; byteSize: number }
export interface OperationResult {
  operationId: string
  status: 'APPLIED' | 'DEFERRED' | 'STALE' | 'REVOKED' | 'REJECTED'
  recordId?: string; localPlaceId?: string; localPhotoId?: string; localProblemId?: string
  reason?: string; currentValue?: unknown; uploadIntent?: unknown
}
export interface Receipt { batchId: string; stage: 'COMMITTED' | 'NEEDS_REVIEW' | 'RETRY_PENDING'; results: OperationResult[] }
export interface Contribution {
  /** The mutation identifier of a single write, or the batch identifier. Stable for the life of the contribution. */
  id: string
  kind: 'REQUEST' | 'BATCH'
  createdAt: string
  /** What the person did, in their words: "Edit details", "New boulder". */
  title: string
  target?: { id: string; name?: string }
  request?: { method: string; path: string; body: Record<string, unknown> }
  operations?: Record<string, unknown>[]
  files?: ContributionFile[]
  /** Local identities this contribution creates, and local identities of earlier contributions it refers to. */
  locals?: string[]
  needs?: string[]
  state: ContributionState
  /** True once any byte of it may have reached the service: from then on its content never changes. */
  attempted: boolean
  attempts: number
  retryAt?: number
  /** The last delivery problem, for Activity. */
  error?: string
  status?: number
  /** What the service holds now, when it refused a stale change. */
  current?: unknown
  results?: OperationResult[]
  /** Local identity → the record the service created for it. */
  assigned?: Record<string, string>
  finishedAt?: string
}
export type NewContribution = Pick<Contribution, 'id' | 'kind' | 'title'> &
  Partial<Pick<Contribution, 'target' | 'request' | 'operations' | 'files' | 'locals' | 'needs'>>

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export const OPEN_LIMIT = 200
const HISTORY = 40
const open = (item: Contribution) => item.state !== 'DONE'
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** POST addresses that set one value of one record anew, so that an unsent earlier one is simply superseded. */
const REPLACING_POST = /\/places\/[^/]+\/position$/
const replaces = (request: { method: string; path: string }) => request.method === 'PATCH' || request.method === 'PUT' ||
  (request.method === 'POST' && REPLACING_POST.test(request.path))

/** A contribution must name its mutation and be something the service can deduplicate. */
export function validate(input: NewContribution): string | null {
  if (!UUID.test(input.id) || !input.title.trim()) return 'A contribution needs an identity and a title'
  if (input.kind === 'REQUEST') {
    const request = input.request
    if (!request || !['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method) || !/^\/development\/v[1-9]\d*\/rockdev\//.test(request.path) ||
        !isObject(request.body) || (request.body.mutationId ?? request.body.requestId) !== input.id) return 'A queued change must carry its own mutation identifier'
    return null
  }
  const operations = input.operations
  if (!operations?.length || operations.length > 100) return 'A batch needs between one and a hundred operations'
  const seen = new Set<string>()
  for (const operation of operations) {
    const id = operation.operationId
    if (typeof id !== 'string' || !UUID.test(id) || seen.has(id) || typeof operation.kind !== 'string') return 'Every operation needs its own identity'
    for (const dependency of Array.isArray(operation.dependsOn) ? operation.dependsOn : [])
      if (!seen.has(dependency as string)) return 'An operation may depend only on an earlier one'
    seen.add(id)
  }
  for (const file of input.files ?? []) if (!seen.has(file.operationId) || !UUID.test(file.localPhotoId) || !(file.byteSize > 0)) return 'A file must belong to an operation'
  return null
}

/**
 * Add a contribution. A change to the same record path that has not been sent yet is folded into the waiting one
 * (field patches merge, anything else is replaced by the newer save), so repeated offline edits arrive as one
 * mutation against the revision the person actually saw.
 */
export function enqueue(list: readonly Contribution[], input: NewContribution, now: string): Contribution[] {
  const problem = validate(input)
  if (problem) throw Error(problem)
  if (list.some(item => item.id === input.id)) return [...list]
  const item: Contribution = { ...input, createdAt: now, state: 'WAITING', attempted: false, attempts: 0 }
  // Two unsent edits of one record become one mutation. Only an edit names its record by its address: a POST adds
  // something new each time (a place, a finding, a searched patch), so two of them stay two, except the few POSTs
  // that replace one value of one record (REPLACING_POST). An unknown POST is never merged: at worst the second one
  // is shown as a conflict, never dropped.
  if (input.kind === 'REQUEST' && replaces(input.request!)) {
    const earlier = list.findIndex(other => other.kind === 'REQUEST' && other.state === 'WAITING' && !other.attempted &&
      other.request!.method === input.request!.method && other.request!.path === input.request!.path)
    if (earlier >= 0) {
      const previous = list[earlier]!, before = previous.request!.body, after = input.request!.body
      // The earlier save names the revision that was on screen; only the content and the mutation move on.
      const expected = Object.fromEntries(Object.entries(before).filter(([key]) => key.startsWith('expected')))
      const body = { ...after, ...expected, ...(isObject(before.patch) && isObject(after.patch) ? { patch: { ...before.patch, ...after.patch } } : {}) }
      const merged: Contribution = { ...item, createdAt: previous.createdAt, request: { ...input.request!, body } }
      return list.map((other, index) => index === earlier ? merged : other)
    }
  }
  if (list.filter(open).length >= OPEN_LIMIT) throw Error('Too many unsent contributions on this device')
  return [...list, item]
}

/** The earlier unfinished contribution this one has to wait for: same record, or the creator of something it refers to. */
export function blocker(list: readonly Contribution[], item: Contribution): Contribution | undefined {
  for (const other of list) {
    if (other === item) return undefined
    if (!open(other)) continue
    if (item.target && other.target?.id === item.target.id) return other
    if (other.locals?.some(local => item.needs?.includes(local) || item.target?.id === local)) return other
  }
  return undefined
}

/** The next contribution to send: oldest first, skipping what waits for a retry time or for an earlier contribution. */
export function deliverable(list: readonly Contribution[], now: number): Contribution | undefined {
  return list.find(item => item.state === 'WAITING' && (item.retryAt ?? 0) <= now && !blocker(list, item))
}
/** When the queue should next be looked at without any outside event; undefined when nothing is waiting on time. */
export function nextRetry(list: readonly Contribution[]): number | undefined {
  const times = list.filter(item => item.state === 'WAITING' && item.retryAt && !blocker(list, item)).map(item => item.retryAt!)
  return times.length ? Math.min(...times) : undefined
}

/** Five seconds, doubling to at most five minutes. */
export const backoff = (attempts: number) => Math.min(300_000, 5_000 * 2 ** Math.min(attempts, 10))

/** Local identities resolved by finished contributions. */
export function assignments(list: readonly Contribution[]): Record<string, string> {
  return Object.assign({}, ...list.filter(item => item.state === 'DONE').map(item => item.assigned ?? {}))
}

/**
 * Before the first attempt, point a contribution at the records its earlier contributions created: a local place
 * reference becomes the real place, and a local identity used as a path segment or value is replaced.
 */
export function resolve(item: Contribution, assigned: Record<string, string>): Contribution {
  if (item.attempted || !item.needs?.some(local => assigned[local])) return item
  const swap = (value: unknown): unknown => {
    if (typeof value === 'string') return assigned[value] ?? value
    if (Array.isArray(value)) return value.map(swap)
    if (!isObject(value)) return value
    if (value.referenceKind === 'LOCAL_PLACE' && typeof value.localPlaceId === 'string' && assigned[value.localPlaceId])
      return { referenceKind: 'PLACE', placeId: assigned[value.localPlaceId] }
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, key === 'operationId' || key === 'mutationId' || key === 'requestId' || key === 'dependsOn' ? inner : swap(inner)]))
  }
  const target = item.target && assigned[item.target.id] ? { ...item.target, id: assigned[item.target.id]! } : item.target
  return {
    ...item, ...(target ? { target } : {}), needs: item.needs.filter(local => !assigned[local]),
    ...(item.request ? { request: { ...item.request, path: item.request.path.split('/').map(part => assigned[part] ?? part).join('/'), body: swap(item.request.body) as Record<string, unknown> } } : {}),
    ...(item.operations ? { operations: item.operations.map(operation => swap(operation) as Record<string, unknown>) } : {}),
  }
}

export type RequestOutcome =
  | { ok: true }
  | { ok: false; status?: number; reason?: string; current?: unknown }
/**
 * What a single write's answer means. Without a status the request never arrived (or its answer was lost): it is
 * retried with the same mutation. A stale revision, a withdrawn permission and a refusal each end in their own state.
 */
export function afterRequest(item: Contribution, outcome: RequestOutcome, now: number): Contribution {
  const base = { ...item, attempted: true, attempts: item.attempts + 1 }
  const clear = ({ retryAt: _retry, error: _error, status: _status, ...rest }: Contribution) => rest as Contribution
  if (outcome.ok) return { ...clear(base), state: 'DONE', finishedAt: new Date(now).toISOString() }
  const { status, reason } = outcome
  const failed = (state: ContributionState): Contribution => ({
    ...clear(base), state, ...(status ? { status } : {}), ...(reason ? { error: reason } : {}),
    ...(outcome.current !== undefined ? { current: outcome.current } : {}), finishedAt: new Date(now).toISOString() })
  if (status === 409 || status === 412) return failed('CONFLICT')
  if (status === 403) return failed('REVOKED')
  if (status === undefined || status === 401 || status === 408 || status === 425 || status === 429 || status >= 500)
    return { ...base, retryAt: now + backoff(item.attempts), ...(status ? { status } : {}), error: reason ?? (status ? 'The service is busy' : 'No connection') }
  return failed('REJECTED')
}

/** What a batch receipt means. Applied operations record the identities the service assigned. */
export function afterReceipt(item: Contribution, receipt: Receipt, now: number): Contribution {
  const base: Contribution = { ...item, attempted: true, attempts: item.attempts + 1, results: receipt.results.map(({ uploadIntent: _intent, ...result }) => result) }
  const assigned: Record<string, string> = { ...item.assigned }
  for (const result of receipt.results) if (result.status === 'APPLIED' && result.recordId)
    for (const local of [result.localPlaceId, result.localPhotoId, result.localProblemId]) if (local) assigned[local] = result.recordId
  const withAssigned = Object.keys(assigned).length ? { ...base, assigned } : base
  const { retryAt: _retry, error: _error, status: _status, ...settled } = withAssigned
  if (receipt.stage === 'COMMITTED') return { ...settled, state: 'DONE', finishedAt: new Date(now).toISOString() }
  if (receipt.stage === 'RETRY_PENDING') return { ...withAssigned, retryAt: now + backoff(item.attempts), error: 'Waiting for the service to finish' }
  const failed = receipt.results.filter(result => result.status !== 'APPLIED')
  const first = failed.find(result => result.status === 'REVOKED') ?? failed.find(result => result.status === 'STALE') ?? failed[0]
  const state: ContributionState = first?.status === 'REVOKED' ? 'REVOKED' : first?.status === 'STALE' ? 'CONFLICT' : 'REJECTED'
  return { ...settled, state, ...(first?.reason ? { error: first.reason } : {}), ...(first?.currentValue !== undefined ? { current: first.currentValue } : {}),
    finishedAt: new Date(now).toISOString() }
}

/** A lost connection in the middle of a batch (or its upload): the same batch is sent again later. */
export function afterInterruption(item: Contribution, reason: string, now: number, status?: number): Contribution {
  return { ...item, attempted: true, attempts: item.attempts + 1, retryAt: now + backoff(item.attempts), error: reason, ...(status ? { status } : {}) }
}

/**
 * Reapply a refused single write on top of the record as it is now: a new mutation, the current revisions, the same
 * content. Only for a person who has seen the conflict; it never happens by itself.
 */
export function rebase(item: Contribution, id: string, revisions: Record<string, number>, now: string): NewContribution & { createdAt?: string } {
  if (item.kind !== 'REQUEST' || item.state !== 'CONFLICT') throw Error('Only a conflicting change can be reapplied')
  const body: Record<string, unknown> = { ...item.request!.body, ['requestId' in item.request!.body ? 'requestId' : 'mutationId']: id }
  for (const [key, value] of Object.entries(revisions)) if (key in body) body[key] = value
  return { id, kind: 'REQUEST', title: item.title, ...(item.target ? { target: item.target } : {}), request: { ...item.request!, body }, createdAt: now }
}

/** Remove one contribution; with what depends on its local identities, since those can no longer be created. */
export function discard(list: readonly Contribution[], id: string): { list: Contribution[]; removed: Contribution[] } {
  const first = list.find(item => item.id === id)
  if (!first) return { list: [...list], removed: [] }
  const removed = [first]
  for (const item of list) if (!removed.includes(item) && open(item) &&
    removed.some(gone => gone.locals?.some(local => item.needs?.includes(local) || item.target?.id === local))) removed.push(item)
  return { list: list.filter(item => !removed.includes(item)), removed }
}

/** Keep every open contribution and the most recent finished ones. */
export function prune(list: readonly Contribution[]): Contribution[] {
  const done = list.filter(item => !open(item)).slice(-HISTORY)
  return list.filter(item => open(item) || done.includes(item))
}

export function summary(list: readonly Contribution[]) {
  const count = (state: ContributionState) => list.filter(item => item.state === state).length
  return { waiting: count('WAITING'), attention: count('CONFLICT') + count('REVOKED') + count('REJECTED'), done: count('DONE') }
}

/** The pending field patch for a record path, to show a person their own unsent edit while offline. */
export function pendingPatch(list: readonly Contribution[], path: string): Record<string, unknown> | undefined {
  const patches = list.filter(item => item.kind === 'REQUEST' && item.state === 'WAITING' && item.request!.method === 'PATCH' &&
    item.request!.path === path && isObject(item.request!.body.patch)).map(item => item.request!.body.patch as Record<string, unknown>)
  return patches.length ? Object.assign({}, ...patches) : undefined
}

const lngLat = (value: unknown): [number, number] | undefined => {
  const point = isObject(value) && value.type === 'Point' && Array.isArray(value.coordinates) ? value.coordinates as unknown[] : undefined
  const [lng, lat] = point ?? []
  return typeof lng === 'number' && typeof lat === 'number' && Math.abs(lng) <= 180 && Math.abs(lat) <= 90 ? [lng, lat] : undefined
}
/**
 * New places with a position that this device still holds: a discovery made offline (the batch's create operation),
 * or a new place whose request lost its connection. What was delivered is no longer here: the map shows the record.
 */
export function waitingPlaces(list: readonly Contribution[]): WaitingPlace[] {
  const places: WaitingPlace[] = []
  for (const item of list) {
    if (item.state === 'DONE') continue
    const add = (id: string, kind: unknown, name: unknown, at: unknown, photographs = 0) => {
      const point = lngLat(at)
      if (point && typeof kind === 'string' && kind) places.push({ contribution: item.id, id, kind, point, state: item.state as WaitingPlace['state'],
        name: typeof name === 'string' ? name : item.target?.name ?? '', photographs })
    }
    if (item.kind === 'BATCH') for (const operation of item.operations ?? []) {
      if (operation.kind !== 'BOULDER_CREATE' || typeof operation.localPlaceId !== 'string') continue
      const local = operation.localPlaceId
      // Photographs of the same batch, and of later batches saved for this place while it waits.
      const photographs = list.filter(other => other.state !== 'DONE').flatMap(other => other.operations ?? []).filter(other =>
        other.kind === 'PHOTO_ADD' && isObject(other.boulder) && other.boulder.localPlaceId === local).length
      add(local, operation.featureKind ?? 'BOULDER', operation.name, operation.location, photographs)
    }
    else if (item.request?.method === 'POST') {
      const body = item.request.body, record = isObject(body.record) ? body.record : undefined
      if (record) add(item.id, record.kind, record.name, isObject(record.spatial) ? record.spatial.point : undefined)
      else if (item.request.path.endsWith('/places/point-proposals')) add(item.id, body.kind, body.name, body.location)
    }
  }
  return places
}
