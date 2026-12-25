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
import { today } from './dates'
import { lostMessage, OFFLINE, type LostEntry } from './lost-message'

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

/** The store's revision that this page shows; another device's write moves it on. null: the page may show less. */
let lastRev: number | null = null

/** Downloads asked for so far, and what the newest of those that came in has shown. */
let asked = 0
let last = {
  asked: 0,
  shows: { items: [], versions: [], records: [], settings: DEFAULT_SETTINGS } as Snapshot,
}
/** The items there are, by id. */
let items = new Map<string, Item>()

/** What an entry is called in the message. */
type Called = Pick<LostEntry, 'what' | 'item' | 'day'>
/** An entry on its way: what it is called, and what a download has to show for it to be in. */
interface Sent extends Called {
  ops: Op[]
  /** The downloads asked for before it say nothing about it. */
  after: number
}
/** The reason is what its maker was told: one of its own for each. */
type Lost = Sent & LostEntry & { reason?: unknown }
/**
 * Those that were not stored, the newest last, by what they change. With none the message is about the connection.
 * More than one for the same thing: a count or half a blood pressure does not bring in what was lost before it.
 */
const lost = new Map<string, Lost[]>()
/** The notes whose clash he has closed the message about: he knows. */
const closedClashes = new Set<string>()
/** The notes he has closed the message about: until they are settled, their words still wait in the box. */
const closedNotes = new Set<string>()
/** The day on the check-in screen: the message names that of an entry for another one. */
let shownDay = today()
/** He closed it while the page could not read the store: no more about that until it can, or until he comes back. */
let closed = false

// The message lies on top of the page, wherever that is scrolled to, so the page leaves room for it at the top
// (--message in styles.css) and stays where he is looking.
const makeRoom = new ResizeObserver(() => {
  const main = document.querySelector('.main')
  const topBefore = main?.getBoundingClientRect().top ?? 0
  const end = document.getElementById('server-status')?.getBoundingClientRect().bottom ?? 0
  document.documentElement.style.setProperty('--message', `${end}px`)
  if (window.scrollY > 0) window.scrollBy(0, (main?.getBoundingClientRect().top ?? 0) - topBefore)
})

/**
 * The page's one message: the first of these texts that fits on two lines. About lost entries it stays until he closes
 * it, or until all of them are in after all; about the connection it goes by itself.
 */
function banner(texts: string[] | null): void {
  let el = document.getElementById('server-status')
  if (!texts) {
    el?.remove()
    return
  }
  if (!el) {
    el = document.createElement('div')
    el.id = 'server-status'
    el.className = 'banner warn'
    el.setAttribute('role', 'alert')
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'small ghost'
    close.title = '關閉訊息'
    close.setAttribute('aria-label', close.title)
    close.textContent = '✕'
    close.addEventListener('click', () => {
      for (const [key, all] of lost) {
        if (all.at(-1)!.clash) closedClashes.add(key)
        if (itemOf(key)?.dataType === 'text') closedNotes.add(key)
      }
      lost.clear()
      closed = lastRev === null
      banner(null)
    })
    el.append(document.createElement('span'), close)
    document.body.prepend(el)
    makeRoom.observe(el)
  }
  const text = el.firstElementChild as HTMLElement
  if (texts.includes(text.textContent!)) return // or a screen reader would read it out again
  const twoLines = 2.5 * parseFloat(getComputedStyle(text).lineHeight)
  for (const one of texts) {
    text.textContent = one
    if (!(text.offsetHeight > twoLines)) break
  }
}

/** Gone when another device has deleted it, and the box with it. */
const itemOf = (key: string) => items.get(key.split('|')[1])

/** The message about the lost entries, as things stand now. */
function say(): void {
  const entries = [...lost].reverse().map(([key, all]): LostEntry => {
    const entry = all.at(-1)!
    const item = itemOf(key) // without it no words wait, and there is no other note
    return { ...entry, words: item?.dataType === 'text', clash: item && entry.clash }
  })
  const wordsWait = [...closedNotes].some(itemOf)
  banner(entries.length > 0 ? lostMessage(entries, shownDay, wordsWait) : null)
}

/** No message is needed any more about that key, or about the one entry that was refused for that reason. */
function settle(what: unknown): void {
  if (typeof what === 'string') {
    closedClashes.delete(what)
    closedNotes.delete(what)
  }
  for (const [key, all] of lost) {
    const rest = key === what ? [] : all.filter(({ reason }) => reason !== what)
    if (rest.length === all.length) continue
    if (rest.length > 0) lost.set(key, rest)
    else lost.delete(key)
    say()
  }
}
/** An entry for one item on one day. The names of the blood pressure items, 早 and 晚, do not say what they are. */
function recordOf(key: string): Called {
  const item = itemOf(key)
  const what = item?.dataType === 'bp' ? '血壓「」' : '「」'
  return { what, item: item?.name, day: key.split('|')[0] }
}
// What a note's box tells about words that could not be stored (ui/controls.tsx). A clash: another device has written
// that note since.
window.addEventListener('checkin:clash', (e) => {
  const key = (e as CustomEvent<string>).detail
  const itemId = key.split('|')[1]
  if (!lost.has(key)) {
    if (closedClashes.has(key) || !items.has(itemId)) return
    // What he has closed said only that they were not stored: this is news. It is over once the item is gone.
    lost.set(key, [{ ...recordOf(key), ops: [{ op: 'deleteItemCascade', itemId }], after: 0 }])
  }
  lost.get(key)!.at(-1)!.clash = true
  say()
})
// The same from a number's box, and from store.ts when a newer change to the same thing takes an entry along.
window.addEventListener('checkin:settled', (e) => settle((e as CustomEvent<unknown>).detail))
window.addEventListener('checkin:day', (e) => {
  shownDay = (e as CustomEvent<string>).detail
  if (lost.size > 0) say()
})

/** The store hands an object back with its names in another order, and without those that are undefined. */
const inOrder = (_: string, value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
    : value
const same = (a: object, b: object) => JSON.stringify(a, inOrder) === JSON.stringify(b, inOrder)

function isIn(op: Op, { items, versions, records, settings }: Snapshot): boolean {
  switch (op.op) {
    case 'putRecord':
      return records.some((r) => r.key === op.record.key && r.updatedAt === op.record.updatedAt)
    case 'deleteRecord':
      return !records.some((r) => r.key === op.key)
    case 'putItem':
      return items.some((item) => same(item, op.item))
    case 'putVersion':
      return versions.some((version) => same(version, op.version))
    case 'deleteItemCascade':
      return !items.some((item) => item.id === op.itemId)
    case 'saveSettings':
      return same(settings, op.settings)
    case 'replaceAll':
      return false // the message asks him to look for himself
  }
}
/** Only the answer got lost: a download that was asked for since shows all of it. */
const wasStored = ({ ops, after }: Sent) =>
  last.asked > after && ops.every((op) => isIn(op, last.shows))

/** Rejects with the reason, as the message begins; its cause is the status, or 'no answer'. */
async function request(path: string, init?: RequestInit): Promise<unknown> {
  let res: Response
  let body: unknown
  try {
    res = await fetch(API + path, { cache: 'no-store', ...init })
    if (res.ok) body = await res.json() // can break off half way as well
  } catch {
    throw new Error(OFFLINE, { cause: 'no answer' })
  }
  if (!res.ok) throw new Error(`伺服器回 ${res.status}`, { cause: res.status })
  closed = false
  return body
}

// The browser drops an ordinary request when its page goes away. One with keepalive still arrives, but all those
// under way together may carry no more than 64 KB, so a restore or a very long note goes without. What is small
// also has a time limit: the screen shows a change before it is stored, so silence must end in the message too.
const SMALL_BYTES = 32 * 1024
const GIVE_UP_MS = 15_000

/** Writes stored from this page so far, and how many of them a download has brought back. */
let stored = 0
let readBack = 0

/**
 * Sends one entry, under `key` when a newer one may take its place. Resolves with false when it gave way to something
 * newer from another device.
 */
async function post(
  ops: Op[],
  { what, item, day }: Called,
  key = what + (item ?? ''),
): Promise<boolean> {
  const sent: Sent = { what, item, day, ops, after: asked }
  const body = JSON.stringify({ ops })
  const small = new Blob([body]).size <= SMALL_BYTES
  const init: RequestInit = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Checkin': '1' },
    body,
    keepalive: small,
    signal: small ? AbortSignal.timeout(GIVE_UP_MS) : null,
  }
  try {
    const { rev, skipped } = (await request('ops', init)) as { rev: number; skipped?: number }
    if (skipped) return false
    // Any other step up means that another device wrote in between, which this page does not show yet.
    if (lastRev !== null && rev === lastRev + 1) lastRev = rev
  } catch (err) {
    if (!wasStored(sent)) {
      const { cause } = err as Error
      const unsure = cause === 'no answer' && ops.some(({ op }) => op === 'replaceAll')
      const status = typeof cause === 'number' ? cause : undefined
      const before = lost.get(key) ?? []
      lost.delete(key) // the newest goes last
      closedClashes.delete(key)
      lost.set(key, [...before, { ...sent, unsure, status, reason: err }])
      say()
      if (cause === 'no answer') checkLater() // it may be in all the same
      throw err
    }
  }
  stored++
  for (const op of ops) if (op.op === 'putItem') items.set(op.item.id, op.item)
  return true
}
const send = async (...args: Parameters<typeof post>): Promise<void> => void (await post(...args))
/** Resolves with false when it gave way to something newer from another device. */
async function sendRecord(
  key: string,
  op: Extract<Op, { op: 'putRecord' | 'deleteRecord' }>,
): Promise<boolean> {
  const isStored = await post([op], recordOf(key), key)
  if (isStored && op.was !== undefined) settle(key) // words that went out again by themselves are in now
  return isStored
}

export async function loadSnapshot(): Promise<Snapshot> {
  const [ask, storedBefore] = [++asked, stored]
  const answer = request('snapshot').catch((err: Error) => {
    const reason = err.cause === 'no answer' ? err.message : `${err.message}，畫面稍後再更新。`
    if (lost.size === 0 && !closed) banner([stored > readBack ? '已存，畫面稍後更新。' : reason])
    checkLater()
    throw err
  })
  const s = (await answer) as Omit<Snapshot, 'settings'> & {
    rev: number
    settings: Settings | null
  }
  readBack = Math.max(readBack, storedBefore)
  const shows: Snapshot = {
    items: s.items,
    versions: s.versions,
    records: s.records,
    settings: { ...DEFAULT_SETTINGS, ...(s.settings ?? {}) },
  }
  if (ask > last.asked) {
    last = { asked: ask, shows }
    items = new Map(shows.items.map((item) => [item.id, item]))
  }
  if (lost.size > 0) {
    for (const [key, all] of lost) if (wasStored(all.at(-1)!)) lost.delete(key)
    say()
  } else if (readBack === stored) banner(null)
  lastRev = s.rev
  return shows
}

export const putItem = (item: Item) =>
  send([{ op: 'putItem', item }], { what: '「」', item: item.name })
export const putVersion = (version: ItemVersion) =>
  send([{ op: 'putVersion', version }], {
    what: '「」的新標準',
    item: items.get(version.itemId)?.name,
  })
export const putItemWithVersion = (item: Item, version: ItemVersion) =>
  putItemsWithVersions([{ item, version }])
export const putItemsWithVersions = (pairs: Array<{ item: Item; version: ItemVersion }>) =>
  send(
    pairs.flatMap(({ item, version }): Op[] => [
      { op: 'putItem', item },
      { op: 'putVersion', version },
    ]),
    pairs.length === 1
      ? { what: '新增的「」', item: pairs[0].item.name }
      : { what: `新增的 ${pairs.length} 個項目` },
  )
export const putDefinitions = (items: Item[], versions: ItemVersion[]) =>
  send(
    [
      ...items.map((item): Op => ({ op: 'putItem', item })),
      ...versions.map((version): Op => ({ op: 'putVersion', version })),
    ],
    { what: '項目的更新' },
  )
/** With `was`: only while the stored value is still that one, or one of those (null: none). */
export const putRecord = (record: DayRecord, was?: RecordValue | RecordValue[]) =>
  sendRecord(record.key, { op: 'putRecord', record, was })
export const deleteRecord = (key: string, was?: RecordValue | RecordValue[]) =>
  sendRecord(key, { op: 'deleteRecord', key, was })
/** The screen has no word for the settings, only for what changes them. */
export const saveSettings = (settings: Settings) => {
  const { suggestionSnoozedUntil, lastBackupAt } = last.shows.settings
  const what = !same(settings.suggestionSnoozedUntil, suggestionSnoozedUntil)
    ? '「維持現狀」'
    : settings.lastBackupAt !== lastBackupAt
      ? '備份時間'
      : '設定'
  return send([{ op: 'saveSettings', settings }], { what }, 'settings')
}
export const deleteItemCascade = (itemId: string) =>
  send([{ op: 'deleteItemCascade', itemId }], {
    what: '「」的刪除',
    item: items.get(itemId)?.name,
  })

/** Full replace, one transaction on the server: it either all lands or nothing changes. */
export async function replaceAll(
  next: Snapshot,
  injectFailure?: 'before-write' | 'mid-write',
): Promise<void> {
  if (injectFailure) throw new Error(`injected failure ${injectFailure}`)
  await send([{ op: 'replaceAll', snapshot: next }], { what: '還原' })
  settle('還原') // one before it without an answer: nobody needs to look any more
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
    if (!closed && !document.getElementById('server-status')) banner([OFFLINE]) // one that is there says more
    checkLater()
  }
}
const comeBack = () => {
  closed = false // he may have been away to see to it
  void check()
}
document.addEventListener('visibilitychange', comeBack)
window.addEventListener('online', comeBack)
