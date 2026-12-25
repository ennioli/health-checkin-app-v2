import { openDB, type IDBPDatabase } from 'idb'
import type { DayRecord, Item, ItemVersion, RecordValue, Settings } from '../types'
import { DEFAULT_SETTINGS } from '../types'

export const DB_NAME = 'health-checkin-v2'
export const DB_VERSION = 1

export const STORES = ['items', 'itemVersions', 'records', 'meta'] as const
export type StoreName = (typeof STORES)[number]

export interface Snapshot {
  items: Item[]
  versions: ItemVersion[]
  records: DayRecord[]
  settings: Settings
}

let dbPromise: Promise<IDBPDatabase> | null = null

export function getDB(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('items')) {
          db.createObjectStore('items', { keyPath: 'id' })
        }
        if (!db.objectStoreNames.contains('itemVersions')) {
          const s = db.createObjectStore('itemVersions', { keyPath: 'id' })
          s.createIndex('byItem', 'itemId')
        }
        if (!db.objectStoreNames.contains('records')) {
          const s = db.createObjectStore('records', { keyPath: 'key' })
          s.createIndex('byDate', 'date')
          s.createIndex('byItem', 'itemId')
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta')
        }
      },
    })
  }
  return dbPromise
}

/**
 * Test hook: close the live connection and drop the cached handle so a fresh
 * database can be opened. Without the close, `deleteDatabase` blocks forever
 * on the still-open connection.
 */
export async function resetDBHandle(): Promise<void> {
  if (dbPromise) {
    try {
      ;(await dbPromise).close()
    } catch {
      // Never opened successfully — nothing to close.
    }
  }
  dbPromise = null
}

const UNSAVED = 'checkin-unsaved-v1'

/** Records on their way into IndexedDB, by key; null for one that is to go. */
function readUnsaved(): Record<string, DayRecord | null> {
  try {
    return JSON.parse(localStorage.getItem(UNSAVED) ?? '{}')
  } catch {
    return {}
  }
}

function writeUnsaved(unsaved: Record<string, DayRecord | null>): void {
  try {
    if (Object.keys(unsaved).length > 0) localStorage.setItem(UNSAVED, JSON.stringify(unsaved))
    else localStorage.removeItem(UNSAVED)
  } catch {
    // Storage can refuse (blocked, full); IndexedDB alone still does while the page stays.
  }
}

/**
 * Put a record, or with null take it out.
 *
 * The browser drops an IndexedDB write that begins while the page is being
 * left, which lost the note flushed on the way out. localStorage is written
 * before the call returns, so the record waits there until IndexedDB has it,
 * and the next load finishes what a closed page could not.
 */
async function saveRecord(key: string, record: DayRecord | null): Promise<void> {
  writeUnsaved({ ...readUnsaved(), [key]: record })
  const db = await getDB()
  if (record) await db.put('records', record)
  else await db.delete('records', key)
  const { [key]: left, ...others } = readUnsaved()
  // Not the same: a newer one is on its way and still needs its copy.
  if (JSON.stringify(left) === JSON.stringify(record)) writeUnsaved(others)
}

export async function loadSnapshot(): Promise<Snapshot> {
  const db = await getDB()
  for (const key of Object.keys(readUnsaved())) {
    const { [key]: record } = readUnsaved() // as it is by now: the one before may have taken a while
    if (record === undefined) continue
    await saveRecord(key, record).catch(() => {}) // one bad record must not keep the app shut
  }
  const [items, versions, records, settings] = await Promise.all([
    db.getAll('items') as Promise<Item[]>,
    db.getAll('itemVersions') as Promise<ItemVersion[]>,
    db.getAll('records') as Promise<DayRecord[]>,
    db.get('meta', 'settings') as Promise<Settings | undefined>,
  ])
  return { items, versions, records, settings: { ...DEFAULT_SETTINGS, ...(settings ?? {}) } }
}

export async function putItem(item: Item): Promise<void> {
  const db = await getDB()
  await db.put('items', item)
}

export async function putVersion(version: ItemVersion): Promise<void> {
  const db = await getDB()
  await db.put('itemVersions', version)
}

export async function putItemWithVersion(item: Item, version: ItemVersion): Promise<void> {
  const db = await getDB()
  const tx = db.transaction(['items', 'itemVersions'], 'readwrite')
  await Promise.all([
    tx.objectStore('items').put(item),
    tx.objectStore('itemVersions').put(version),
    tx.done,
  ])
}

/**
 * Create several items at once, in a single transaction. First-run setup used
 * to write them one by one, which briefly rendered a half-built plan and left
 * a window where a crash could strand a partial setup.
 */
export async function putItemsWithVersions(
  pairs: Array<{ item: Item; version: ItemVersion }>,
): Promise<void> {
  const db = await getDB()
  const tx = db.transaction(['items', 'itemVersions'], 'readwrite')
  const items = tx.objectStore('items')
  const versions = tx.objectStore('itemVersions')
  for (const { item, version } of pairs) {
    await items.put(item)
    await versions.put(version)
  }
  await tx.done
}

/**
 * Overwrite a set of items and versions in one transaction. Used by the preset
 * reconciliation on load, which must not leave an item pointing at a new
 * control while its version still carries the old answer→badge map.
 */
export async function putDefinitions(
  items: Item[],
  versions: ItemVersion[],
): Promise<void> {
  const db = await getDB()
  const tx = db.transaction(['items', 'itemVersions'], 'readwrite')
  for (const item of items) await tx.objectStore('items').put(item)
  for (const version of versions) await tx.objectStore('itemVersions').put(version)
  await tx.done
}

/** `_was` is for the server build (db-server.ts): no other device writes into this browser, so nothing gives way. */
export async function putRecord(
  record: DayRecord,
  _was?: RecordValue | RecordValue[],
): Promise<boolean> {
  await saveRecord(record.key, record)
  return true
}

export async function deleteRecord(
  key: string,
  _was?: RecordValue | RecordValue[],
): Promise<boolean> {
  await saveRecord(key, null)
  return true
}

export async function saveSettings(settings: Settings): Promise<void> {
  const db = await getDB()
  await db.put('meta', settings, 'settings')
}

export async function deleteItemCascade(itemId: string): Promise<void> {
  const db = await getDB()
  const tx = db.transaction(['items', 'itemVersions', 'records'], 'readwrite')
  const versions = tx.objectStore('itemVersions')
  const records = tx.objectStore('records')
  const versionKeys = await versions.index('byItem').getAllKeys(itemId)
  const recordKeys = await records.index('byItem').getAllKeys(itemId)
  await Promise.all([
    tx.objectStore('items').delete(itemId),
    ...versionKeys.map((k) => versions.delete(k)),
    ...recordKeys.map((k) => records.delete(k)),
    tx.done,
  ])
  // One still waiting would come back without its item, and a backup with such a record is refused.
  const unsaved = Object.entries(readUnsaved())
  writeUnsaved(Object.fromEntries(unsaved.filter(([key]) => !key.endsWith(`|${itemId}`))))
}

/**
 * Replace every store's contents with `next`, atomically.
 *
 * One readwrite transaction spans all stores, so a failure anywhere — a bad
 * write, a thrown validation error, a browser crash mid-way — aborts the whole
 * thing and leaves the previous data exactly as it was. There is deliberately
 * no "clear now, write later" gap where the database is empty.
 *
 * `injectFailure` exists so tests can prove that guarantee rather than assume
 * it; production callers never pass it.
 */
export async function replaceAll(
  next: Snapshot,
  injectFailure?: 'before-write' | 'mid-write',
): Promise<void> {
  const db = await getDB()
  const tx = db.transaction(['items', 'itemVersions', 'records', 'meta'], 'readwrite')
  const items = tx.objectStore('items')
  const versions = tx.objectStore('itemVersions')
  const records = tx.objectStore('records')
  const meta = tx.objectStore('meta')

  // Aborting rejects tx.done. Claim that rejection up front so an intentional
  // abort never surfaces as an unhandled rejection; the real error still
  // propagates from the throw below.
  const done = tx.done
  done.catch(() => {})

  try {
    await Promise.all([items.clear(), versions.clear(), records.clear(), meta.clear()])

    if (injectFailure === 'before-write') throw new Error('injected failure before write')

    for (const item of next.items) await items.put(item)
    for (const v of next.versions) await versions.put(v)

    let written = 0
    for (const r of next.records) {
      if (injectFailure === 'mid-write' && written === Math.floor(next.records.length / 2)) {
        throw new Error('injected failure mid write')
      }
      await records.put(r)
      written++
    }
    await meta.put(next.settings, 'settings')
    await done
    writeUnsaved({}) // what still waited is replaced as well
  } catch (err) {
    try {
      tx.abort()
    } catch {
      // Already aborted or already committed — nothing further to undo.
    }
    throw err
  }
}
