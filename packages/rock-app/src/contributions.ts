// The common contribution queue: work saved on this device, encrypted in the account's device vault, and delivered
// automatically. Its rules live in contribution-queue.ts; this file stores, sends and reports.
import {useEffect, useState} from 'react'
import {deviceVault, readValue, writeValue} from './device'
import {currentVault, deletePrefix, records, vaultGet, vaultPut, type Device, type Vault} from './vault'
import {renewPermit} from './field'
import {network} from './transport'
import {CatalogRequestError} from './catalog-request'
import type {ContributionRequest, ContributionResult} from './contract'
import {afterInterruption, afterReceipt, afterRequest, assignments, blocker, deliverable, discard, enqueue, nextRetry, prune, rebase, resolve,
  summary, type Contribution, type NewContribution, type Receipt, type RequestOutcome, waitingPlaces } from './contribution-queue'

const KEY = 'contributions:v1'
const BATCHES = '/development/v11/rockdev/offline/batches'
const CONTRACT = 'topomare.rockdev.offline-sync.v11'
export const CHANGED = 'rockdb:contributions'

type Refresh = NonNullable<ContributionRequest['refresh']>
export type ContributionInput = ContributionRequest
type Stored = Contribution & { refresh?: Refresh }

let owner: string | undefined
let live = false
let list: Stored[] = []
let loaded = false
let locked = false
let timer: number | undefined
let sending: string | undefined

const changed = () => window.dispatchEvent(new Event(CHANGED))
const fileKey = (localPhotoId: string) => 'contribution-file:' + localPhotoId
const exclusive = <T>(account: string, work: () => Promise<T>) => navigator.locks.request('rockdb-contributions:' + account, work)

/** The signed-in account and whether its session is a live one (a device-only session can save but not send). */
export function contributionsAccount(id?: string, online = false) {
  if (owner !== id) { owner = id; list = []; loaded = false; locked = false; window.clearTimeout(timer); changed() }
  live = !!id && online
  if (id) void load().then(() => { if (live) void flushContributions() }).catch(() => undefined)
}
/** Give this device the account's current offline permissions; without it nothing can be added while offline. */
async function permit(account: string) {
  if (!live || !navigator.onLine) return
  const vault = await existingVault(account).catch(() => undefined)
  if (vault) await renewPermit(vault).catch(() => undefined)
}

// An unlocked vault is used as it is; otherwise the account's device is opened (or created while online).
const vaultFor = (account: string): Promise<Vault> => deviceVault(account)
/** The account's device if it has one. Looking at saved work never enrols a device; saving something does. */
async function existingVault(account: string): Promise<Vault | undefined> {
  const open = currentVault()
  if (open?.device.userId === account) return open
  if (!(await records<Device>('device:')).some(device => device.userId === account && !device.revoked)) return undefined
  return deviceVault(account)
}
async function read(vault: Vault) { return await readValue<Stored[]>(vault, KEY) ?? [] }
async function write(vault: Vault, next: Stored[]) {
  const pruned = prune(next) as Stored[]
  await writeValue(vault, KEY, pruned)
  if (owner === vault.device.userId) { list = pruned; loaded = true; locked = false; schedule(); changed() }
  return pruned
}
async function load() {
  const account = owner
  if (!account) return
  try {
    const vault = await existingVault(account)
    const stored = vault ? await read(vault) : []
    if (owner === account) { list = stored; loaded = true; locked = false; schedule(); changed() }
    void permit(account)
  } catch {
    // A PIN-protected device that is still locked: nothing can be read or saved until it is opened.
    if (owner === account) { locked = true; changed() }
  }
}
function schedule() {
  window.clearTimeout(timer)
  const at = nextRetry(list)
  if (at !== undefined && live) timer = window.setTimeout(() => void flushContributions(), Math.max(1000, Math.min(at - Date.now(), 300_000)))
}

/**
 * Save a contribution on this device. It is encrypted with the account's device key before anything is attempted,
 * and its files are stored beside it. Throws when the device vault cannot be opened: nothing was saved.
 */
export async function addContribution(input: ContributionInput): Promise<ContributionResult> {
  const account = owner
  if (!account) throw Error('Sign in to save this change')
  const { files, wait, ...rest } = input
  await exclusive(account, async () => {
    const vault = await vaultFor(account)
    for (const { file, localPhotoId, byteSize } of files ?? []) {
      if (!file) continue
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (bytes.length !== byteSize) throw Error('A photograph changed while it was being saved')
      await vaultPut(vault, fileKey(localPhotoId), bytes)
    }
    const stored: NewContribution & { refresh?: Refresh } = { ...rest, ...(files ? { files: files.map(({ file: _file, ...meta }) => meta) } : {}) }
    await write(vault, enqueue(await read(vault), stored, new Date().toISOString()) as Stored[])
  })
  const result = (): ContributionResult => {
    const item = list.find(entry => entry.id === input.id)
    return { id: input.id, state: item?.state ?? 'WAITING', ...(item?.assigned ? { assigned: item.assigned } : {}), ...(item?.error ? { error: item.error } : {}) }
  }
  if (!live || !navigator.onLine) return result()
  const sent = flushContributions()
  if (!wait) return result()
  // The first attempt usually answers within seconds; after that the work simply stays queued.
  await Promise.race([sent.then(() => settled(input.id)), new Promise(resolve => setTimeout(resolve, 45_000))])
  return result()
}
/** Resolves once the contribution has left the queue's first attempt (delivered, refused, or put back to wait). */
function settled(id: string) {
  return new Promise<void>(resolve => {
    const check = () => {
      const item = list.find(entry => entry.id === id)
      if (item && item.state === 'WAITING' && sending === id) return
      if (item && item.state === 'WAITING' && !item.attempts && navigator.onLine && live && !blocker(list, item)) return
      window.removeEventListener(CHANGED, check); resolve()
    }
    window.addEventListener(CHANGED, check); check()
  })
}

function failure(error: unknown): Extract<RequestOutcome, { ok: false }> {
  if (!(error instanceof CatalogRequestError)) return { ok: false }
  // The service's own explanation, kept for Activity; a request that never arrived has no status at all.
  const reason = (error.detail ?? error.code)?.slice(0, 300)
  return { ok: false, status: error.status, ...(reason ? { reason } : {}) }
}

async function removeFiles(vault: Vault, item: Contribution) {
  for (const file of item.files ?? []) await deletePrefix(vault.device.userId + ':' + vault.device.id + ':' + fileKey(file.localPhotoId)).catch(() => undefined)
}

interface UploadIntent { uploadId: string; uploadUrl: string; uploadMethod: string; requiredHeaders: Record<string, string>; expiresAt: string }
async function upload(vault: Vault, item: Contribution, operationId: string, intent: UploadIntent) {
  const file = item.files?.find(entry => entry.operationId === operationId)
  if (!file) throw Error('The upload answer belongs to another photograph')
  const target = new URL(intent.uploadUrl)
  if (target.protocol !== 'https:' || target.username || target.password || target.hash || intent.uploadMethod !== 'PUT' ||
      !(Date.parse(intent.expiresAt) > Date.now())) throw Error('The upload address is not valid')
  const bytes = await vaultGet(vault, fileKey(file.localPhotoId))
  if (!bytes || bytes.length !== file.byteSize) throw new CatalogRequestError('The saved photograph is no longer on this device', 410)
  // The gateway authenticates the signed address. No session, no referrer, no redirect.
  const response = await fetch(target.href, { method: 'PUT', body: bytes as BodyInit, headers: intent.requiredHeaders, credentials: 'omit',
    referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new CatalogRequestError('The photograph was not accepted', response.status >= 500 || response.status === 429 ? response.status : 422)
}

async function deliver(vault: Vault, item: Stored): Promise<Stored> {
  const now = () => Date.now()
  if (item.kind === 'REQUEST') {
    const { method, path, body } = item.request!
    try { await network(path, { method, body: JSON.stringify(body) }) }
    catch (error) { return { ...item, ...afterRequest(item, failure(error), now()) } }
    return { ...item, ...afterRequest(item, { ok: true }, now()) }
  }
  const batch = { schemaVersion: 11, contract: CONTRACT, batchId: item.id, deviceId: vault.device.id, createdAt: item.createdAt, operations: item.operations }
  const submit = () => network<Receipt>(BATCHES, { method: 'POST', body: JSON.stringify(batch) })
  try {
    let receipt = await submit()
    if (receipt?.batchId !== item.id || !Array.isArray(receipt.results)) throw new CatalogRequestError('The receipt belongs to another batch', 502)
    let transferred = false
    for (const result of receipt.results) if (result.uploadIntent) { await upload(vault, item, result.operationId, result.uploadIntent as UploadIntent); transferred = true }
    if (transferred) receipt = await submit()
    return { ...item, ...afterReceipt(item, receipt, now()) }
  } catch (error) {
    const outcome = failure(error), status = outcome.status
    // An interrupted batch or upload goes again as the same batch; a refusal of the whole batch ends it.
    if (status === undefined || status === 401 || status === 408 || status === 425 || status === 429 || status >= 500)
      return { ...item, ...afterInterruption(item, outcome.reason ?? (status ? 'The service is busy' : 'No connection'), now(), status) }
    return { ...item, ...afterRequest(item, outcome, now()) }
  }
}

/** Send what can be sent, oldest first. Safe to call at any time and from several tabs: one sender runs at a time. */
export async function flushContributions(): Promise<void> {
  const account = owner
  if (!account || !live || !navigator.onLine) return
  await navigator.locks.request('rockdb-contributions-flush:' + account, { ifAvailable: true }, async lock => {
    if (!lock) return
    let delivered = false
    try {
      for (;;) {
        if (owner !== account || !live || !navigator.onLine) break
        const vault = await existingVault(account)
        if (!vault) break
        const picked = await exclusive(account, async () => {
          const stored = await read(vault)
          const next = deliverable(stored, Date.now())
          if (!next) { if (owner === account) { list = stored; loaded = true; schedule() } return undefined }
          // Point it at records created by what was already delivered, then fix that content before the first attempt.
          const ready = { ...next, ...resolve(next, assignments(stored)), attempted: true } as Stored
          await write(vault, stored.map(item => item.id === ready.id ? ready : item))
          return ready
        })
        if (!picked) break
        sending = picked.id; changed()
        const result = await deliver(vault, picked)
        sending = undefined
        if (result.state === 'DONE') { await removeFiles(vault, result); delivered = true }
        await exclusive(account, async () => write(vault, (await read(vault)).map(item => item.id === result.id ? result : item)))
        // Signed out or rate limited: stop here and let the next event start again.
        if (result.state === 'WAITING' && (result.status === 401 || result.status === 429 || result.status === undefined)) break
      }
    } catch { /* The vault was locked or the account changed: nothing is lost, the next event resumes. */ }
    finally { sending = undefined; changed() }
    if (delivered) window.dispatchEvent(new Event('rockdb:records-changed'))
  })
}

async function change(work: (stored: Stored[], vault: Vault) => Promise<Stored[]> | Stored[]) {
  const account = owner
  if (!account) throw Error('Sign in first')
  await exclusive(account, async () => {
    const vault = await vaultFor(account)
    await write(vault, await work(await read(vault), vault))
  })
}
/** Send a waiting contribution now, or try a refused one again with the same mutation (after access was restored). */
export async function retryContribution(id: string) {
  await change(stored => stored.map(item => {
    if (item.id !== id || item.state === 'DONE' || item.state === 'CONFLICT') return item
    const { retryAt: _retry, error: _error, status: _status, finishedAt: _finished, ...rest } = item
    return { ...rest, state: 'WAITING' as const }
  }))
  void flushContributions()
}
/** Remove a contribution from this device, with its files and whatever could only belong to it. */
export async function discardContribution(id: string) {
  await change(async (stored, vault) => {
    const result = discard(stored, id)
    for (const item of result.removed) await removeFiles(vault, item)
    return result.list as Stored[]
  })
  void flushContributions()
}
/** Reapply a refused change on top of the record as it is now. The person has seen the conflict and chose this. */
export async function reapplyContribution(id: string) {
  const item = list.find(entry => entry.id === id)
  if (!item?.refresh || item.state !== 'CONFLICT') throw Error('This change cannot be reapplied')
  const current = await network<unknown>(item.refresh.path)
  const revisions: Record<string, number> = {}
  for (const [field, path] of Object.entries(item.refresh.revisions)) {
    const value = path.split('.').reduce<unknown>((at, key) => at && typeof at === 'object' ? (at as Record<string, unknown>)[key] : undefined, current)
    if (!Number.isInteger(value)) throw Error('The current record could not be read')
    revisions[field] = value as number
  }
  const next = rebase(item, crypto.randomUUID(), revisions, new Date().toISOString())
  await change(stored => enqueue(stored.filter(entry => entry.id !== id), next, new Date().toISOString())
    .map(entry => entry.id === next.id ? { ...entry, refresh: item.refresh! } : entry) as Stored[])
  void flushContributions()
}

export function contributions() { return { items: list, loaded, locked, sending, counts: summary(list) } }
/** Read the queue again from the vault, for example after the device was unlocked. */
export const reloadContributions = load
/** Open a PIN-protected device for its owner, then read and send what it holds. */
export async function unlockContributions(pin: string) {
  if (!owner) throw Error('Sign in first')
  await deviceVault(owner, pin)
  await load()
  if (locked) throw Error('Locked')
  void flushContributions()
}
/** A field patch saved on this device for a record path and not delivered yet. */
export function unsentPatch(path: string) {
  const patches = list.filter(item => item.kind === 'REQUEST' && item.state === 'WAITING' && item.request!.method === 'PATCH' && item.request!.path === path)
    .map(item => item.request!.body.patch).filter(patch => patch && typeof patch === 'object')
  return patches.length ? Object.assign({}, ...patches) as Record<string, unknown> : undefined
}

/** New places this device still holds, for the map, and a way to hear when they change. */
export const waitingContributions = {
  list: () => waitingPlaces(list),
  subscribe(update: () => void) { window.addEventListener(CHANGED, update); return () => window.removeEventListener(CHANGED, update) },
}

export function useContributions() {
  const [, render] = useState(0)
  useEffect(() => {
    const update = () => render(n => n + 1)
    window.addEventListener(CHANGED, update)
    return () => window.removeEventListener(CHANGED, update)
  }, [])
  return contributions()
}

if (typeof window !== 'undefined') {
  // A first saved place gives the account its device: from then on it can hold a permit for offline work.
  window.addEventListener('rockdb:packs', () => { if (owner) void permit(owner) })
  window.addEventListener('online', () => void flushContributions())
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void flushContributions() })
}
