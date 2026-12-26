// Things saved in Library on this device. A saved item may come with answers kept beside it (a lead with its
// evidence), which are given back for the same reads when there is no connection. Everything sits in the account's
// encrypted device vault, like the rest of Library.
import {deviceVault, readValue, writeValue} from './device'
import {deletePrefix} from './vault'
import type {LibraryItem} from './contract'

const LIST = 'bookmarks:v1'
type Saved = LibraryItem & {reads?: string[]}
const readKey = (path: string) => 'kept-read:' + path
const locked = <T>(owner: string, work: () => Promise<T>) => navigator.locks.request('rockdb:' + LIST + ':' + owner, work) as Promise<T>

export async function findLibraryItem(owner: string, id: string): Promise<LibraryItem | undefined> {
  const vault = await deviceVault(owner)
  return (await readValue<Saved[]>(vault, LIST))?.find(item => item.id === id)
}
/** Save or refresh an item. Its kept answers replace the ones saved before. */
export function saveLibraryItem(owner: string, item: {id: string; name: string; kind: string}, reads: Record<string, unknown> = {}) {
  return locked(owner, async () => {
    const vault = await deviceVault(owner)
    const list = await readValue<Saved[]>(vault, LIST) ?? []
    const old = list.find(row => row.id === item.id)
    const paths = Object.keys(reads)
    for (const path of paths) await writeValue(vault, readKey(path), reads[path])
    const prefix = vault.device.userId + ':' + vault.device.id + ':'
    for (const path of old?.reads ?? []) if (!paths.includes(path)) await deletePrefix(prefix + readKey(path))
    const saved: Saved = {...item, savedAt: new Date().toISOString(), offline: paths.length > 0, ...(paths.length ? {reads: paths} : {})}
    await writeValue(vault, LIST, [saved, ...list.filter(row => row.id !== item.id)])
    window.dispatchEvent(new Event('rockdb:library'))
    return saved as LibraryItem
  })
}
export function removeLibraryItem(owner: string, id: string) {
  return locked(owner, async () => {
    const vault = await deviceVault(owner)
    const list = await readValue<Saved[]>(vault, LIST) ?? []
    const prefix = vault.device.userId + ':' + vault.device.id + ':'
    for (const path of list.find(row => row.id === id)?.reads ?? []) await deletePrefix(prefix + readKey(path))
    await writeValue(vault, LIST, list.filter(row => row.id !== id))
    window.dispatchEvent(new Event('rockdb:library'))
  })
}
/** The answer kept for a read, if this account saved one on this device. */
export async function keptRead(owner: string, path: string): Promise<unknown> {
  const vault = await deviceVault(owner)
  return readValue<unknown>(vault, readKey(path))
}
/** Reads that may be answered from what Library kept: a lead and the evidence saved with it. */
export const keepsReads = (path: string) => /^\/development\/v\d+\/rockdev\/(?:leads|detector\/candidates)\/[0-9a-f-]{36}(?:\?|$)/i.test(path)
