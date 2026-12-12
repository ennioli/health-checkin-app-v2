/**
 * The server build's storage layer (`vite build --mode server`, see vite.config.ts): the same functions as
 * `db.ts`, but the data lives in one store on a home server (`/api/…` on the page's own origin) instead of this
 * browser's IndexedDB, so every device that opens the page reads and writes the same copy. Nothing is cached
 * here: each call goes to the server, and a batch of operations is one transaction there.
 *
 * The GitHub Pages build never loads this file; its IndexedDB layer and tests are unchanged.
 */
import type { DayRecord, Item, ItemVersion, Settings } from '../types'
import { DEFAULT_SETTINGS } from '../types'

export const STORES = ['items', 'itemVersions', 'records', 'meta'] as const
export type StoreName = (typeof STORES)[number]

export interface Snapshot {
  items: Item[]
  versions: ItemVersion[]
  records: DayRecord[]
  settings: Settings
}

type Op =
  | { op: 'putItem'; item: Item }
  | { op: 'putVersion'; version: ItemVersion }
  | { op: 'putRecord'; record: DayRecord }
  | { op: 'deleteRecord'; key: string }
  | { op: 'saveSettings'; settings: Settings }
  | { op: 'deleteItemCascade'; itemId: string }
  | { op: 'replaceAll'; snapshot: Snapshot }

const API = `${import.meta.env.BASE_URL}api/`
const OFFLINE = '連不上 Mac Studio：這台裝置的 Tailscale 有開嗎？'

/** The store's revision as of this page's last read or write; another device's write moves it on. */
let lastRev: number | null = null

function banner(text: string | null): void {
  let el = document.getElementById('server-status')
  if (!text) {
    el?.remove()
    return
  }
  if (!el) {
    el = document.createElement('div')
    el.id = 'server-status'
    el.className = 'banner warn'
    el.setAttribute('role', 'alert')
    document.body.prepend(el)
  }
  el.textContent = text
}

function fail(text: string): never {
  banner(text)
  throw new Error(text)
}

async function request(path: string, init?: RequestInit): Promise<unknown> {
  let res: Response
  try {
    res = await fetch(API + path, { cache: 'no-store', ...init })
  } catch {
    fail(`${OFFLINE}剛才的動作沒有存到；連上後重新整理再做一次。`)
  }
  if (!res.ok) fail(`伺服器回 ${res.status}，剛才的動作沒有存到；重新整理後再做一次。`)
  banner(null)
  return res.json()
}

async function send(ops: Op[]): Promise<void> {
  const out = (await request('ops', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Checkin': '1' },
    body: JSON.stringify({ ops }),
  })) as { rev: number }
  lastRev = out.rev
}

export async function loadSnapshot(): Promise<Snapshot> {
  const s = (await request('snapshot')) as Omit<Snapshot, 'settings'> & {
    rev: number
    settings: Settings | null
  }
  lastRev = s.rev
  return {
    items: s.items,
    versions: s.versions,
    records: s.records,
    settings: { ...DEFAULT_SETTINGS, ...(s.settings ?? {}) },
  }
}

export const putItem = (item: Item) => send([{ op: 'putItem', item }])
export const putVersion = (version: ItemVersion) => send([{ op: 'putVersion', version }])
export const putItemWithVersion = (item: Item, version: ItemVersion) =>
  send([
    { op: 'putItem', item },
    { op: 'putVersion', version },
  ])
export const putItemsWithVersions = (pairs: Array<{ item: Item; version: ItemVersion }>) =>
  send(
    pairs.flatMap(({ item, version }): Op[] => [
      { op: 'putItem', item },
      { op: 'putVersion', version },
    ]),
  )
export const putDefinitions = (items: Item[], versions: ItemVersion[]) =>
  send([
    ...items.map((item): Op => ({ op: 'putItem', item })),
    ...versions.map((version): Op => ({ op: 'putVersion', version })),
  ])
export const putRecord = (record: DayRecord) => send([{ op: 'putRecord', record }])
export const deleteRecord = (key: string) => send([{ op: 'deleteRecord', key }])
export const saveSettings = (settings: Settings) => send([{ op: 'saveSettings', settings }])
export const deleteItemCascade = (itemId: string) => send([{ op: 'deleteItemCascade', itemId }])

/** Full replace, one transaction on the server: it either all lands or nothing changes. */
export async function replaceAll(
  next: Snapshot,
  injectFailure?: 'before-write' | 'mid-write',
): Promise<void> {
  if (injectFailure) throw new Error(`injected failure ${injectFailure}`)
  await send([{ op: 'replaceAll', snapshot: next }])
}

// Coming back to this page after another device wrote: tell the store to reload (store.ts listens for
// `checkin:stale`). Only when the revision moved, so an unchanged store never disturbs what is on screen.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || lastRev === null) return
  fetch(API + 'health', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((h: { rev: number } | null) => {
      if (h && h.rev !== lastRev) window.dispatchEvent(new Event('checkin:stale'))
    })
    .catch(() => banner(OFFLINE))
})
