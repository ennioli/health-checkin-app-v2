/**
 * The server build's storage layer (`vite build --mode server`, see vite.config.ts): the same functions as
 * `db.ts`, but the data lives in one store on a home server (`/api/…` on the page's own origin) instead of this
 * browser's IndexedDB, so every device that opens the page reads and writes the same copy. Nothing is cached
 * here: each call goes to the server, and a batch of operations is one transaction there.
 *
 * The GitHub Pages build never loads this file; its IndexedDB layer and tests are unchanged.
 */
import type { DayRecord, Item, ItemVersion, RecordValue, Settings } from '../types'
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
  | { op: 'putRecord'; record: DayRecord; was?: RecordValue | RecordValue[] }
  | { op: 'deleteRecord'; key: string; was?: RecordValue | RecordValue[] }
  | { op: 'saveSettings'; settings: Settings }
  | { op: 'deleteItemCascade'; itemId: string }
  | { op: 'replaceAll'; snapshot: Snapshot }

const API = `${import.meta.env.BASE_URL}api/`
const OFFLINE = '連不上 Mac Studio：這台裝置的 Tailscale 有開嗎？'

/** The store's revision that this page shows; another device's write moves it on. null: the page may show less. */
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

/** Requests that failed so far on this page. */
let failures = 0

function fail(text: string): never {
  failures++
  banner(text)
  throw new Error(text)
}

async function request(path: string, init?: RequestInit): Promise<unknown> {
  const failuresBefore = failures
  let res: Response
  let body: unknown
  try {
    res = await fetch(API + path, { cache: 'no-store', ...init })
    if (res.ok) body = await res.json() // can break off half way as well
  } catch {
    fail(`${OFFLINE}剛才的動作沒有存到；連上後重新整理再做一次。`)
  }
  if (!res.ok) fail(`伺服器回 ${res.status}，剛才的動作沒有存到；重新整理後再做一次。`)
  // The message goes once the page has read the store again: not with another entry that lands, nor with an answer
  // that was asked for before the failure.
  if (!init && failures === failuresBefore) banner(null)
  return body
}

// The browser drops an ordinary request when its page goes away. One with keepalive still arrives, but all those
// under way together may carry no more than 64 KB, so a restore or a very long note goes without. What is small
// also has a time limit: the screen shows a change before it is stored, so silence must end in the message too.
const SMALL_BYTES = 32 * 1024
const GIVE_UP_MS = 15_000

async function post(ops: Op[]): Promise<{ rev: number; skipped?: number }> {
  const body = JSON.stringify({ ops })
  const small = new Blob([body]).size <= SMALL_BYTES
  const out = (await request('ops', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Checkin': '1' },
    body,
    keepalive: small,
    signal: small ? AbortSignal.timeout(GIVE_UP_MS) : null,
  })) as { rev: number; skipped?: number }
  // Any other step up means that another device wrote in between, which this page does not show yet.
  if (!out.skipped && lastRev !== null && out.rev === lastRev + 1) lastRev = out.rev
  return out
}
const send = async (ops: Op[]): Promise<void> => void (await post(ops))
/** Resolves with false when it gave way to something newer from another device. */
const sendRecord = async (op: Op): Promise<boolean> => !(await post([op])).skipped

export async function loadSnapshot(): Promise<Snapshot> {
  const answer = request('snapshot').catch((err) => {
    checkLater()
    throw err
  })
  const s = (await answer) as Omit<Snapshot, 'settings'> & {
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
/** With `was`: only while the stored value is still that one, or one of those (null: none). */
export const putRecord = (record: DayRecord, was?: RecordValue | RecordValue[]) =>
  sendRecord({ op: 'putRecord', record, was })
export const deleteRecord = (key: string, was?: RecordValue | RecordValue[]) =>
  sendRecord({ op: 'deleteRecord', key, was })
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

const AGAIN_MS = 5_000
let again: ReturnType<typeof setTimeout> | undefined

/** After a failure: this page may show less than the server holds, so ask until there is an answer. */
function checkLater(): void {
  lastRev = null
  clearTimeout(again)
  again = setTimeout(check, AGAIN_MS)
}

// Coming back to this page, or the connection coming back: when another device wrote, or a download failed, tell the
// store to load again (store.ts listens for `checkin:stale`). Only then, so an unchanged store never disturbs what is
// on the screen. A page nobody looks at does not ask; coming back to it does.
async function check(): Promise<void> {
  clearTimeout(again)
  if (document.visibilityState !== 'visible') return
  try {
    const res = await fetch(API + 'health', {
      cache: 'no-store',
      signal: AbortSignal.timeout(GIVE_UP_MS),
    })
    if (!res.ok) throw new Error(`the server answers ${res.status}`)
    const { rev } = (await res.json()) as { rev: number }
    if (rev !== lastRev) window.dispatchEvent(new Event('checkin:stale'))
  } catch {
    if (!document.getElementById('server-status')) banner(OFFLINE) // one about a lost entry says more, and stays
    checkLater()
  }
}
document.addEventListener('visibilitychange', check)
window.addEventListener('online', check)
