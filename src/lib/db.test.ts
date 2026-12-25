import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeRecord } from '../test/fixtures'
import { DEFAULT_SETTINGS } from '../types'

const record = makeRecord('it-note', '2026-02-10', 'hello')
const others = makeRecord('it-note', '2026-02-09', 'the day before')

let db: typeof import('./db')

/** Another page of the app: it shares what the browser keeps, nothing else. */
async function openPage() {
  vi.resetModules()
  return import('./db')
}

/** The page goes away before IndexedDB answers: the call neither ends nor writes. */
function leaveDuring(write: () => Promise<unknown>) {
  const open = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => {
    throw new Error('the page is gone')
  })
  return write()
    .catch(() => {})
    .finally(() => open.mockRestore())
}

beforeEach(async () => {
  localStorage.clear()
  db = await openPage()
  await db.replaceAll({ items: [], versions: [], records: [others], settings: DEFAULT_SETTINGS })
})
afterEach(() => vi.restoreAllMocks())

describe('a record whose page went away before IndexedDB had it', () => {
  it('is there on the next load, and stays', async () => {
    await leaveDuring(() => db.putRecord(record))
    expect((await (await openPage()).loadSnapshot()).records).toEqual([others, record])
    localStorage.clear()
    expect((await (await openPage()).loadSnapshot()).records).toEqual([others, record])
  })

  it('is gone on the next load when it was being deleted', async () => {
    await leaveDuring(() => db.deleteRecord(others.key))
    expect((await (await openPage()).loadSnapshot()).records).toEqual([])
  })

  it('is not lost to an older one that ends just then', async () => {
    const begin = IDBDatabase.prototype.transaction
    vi.spyOn(IDBDatabase.prototype, 'transaction')
      .mockImplementationOnce(begin) // the older one gets through
      .mockImplementationOnce(() => {
        throw new Error('the page is gone')
      })
    await Promise.allSettled([db.putRecord({ ...record, value: 'hell' }), db.putRecord(record)])
    expect((await (await openPage()).loadSnapshot()).records).toEqual([others, record])
  })

  it('does not come back over what was entered later', async () => {
    await leaveDuring(() => db.putRecord({ ...others, value: 'old' }))
    const next = await openPage()
    await next.loadSnapshot()
    await next.putRecord({ ...others, value: 'new' })
    expect((await (await openPage()).loadSnapshot()).records.map((r) => r.value)).toEqual(['new'])
  })
})

describe('a record another page left behind', () => {
  beforeEach(() => leaveDuring(() => db.putRecord({ ...others, value: 'left behind' })))

  it('does not come back into a restore', async () => {
    const restored = { items: [], versions: [], records: [record], settings: DEFAULT_SETTINGS }
    await db.replaceAll(restored)
    expect((await db.loadSnapshot()).records).toEqual([record])
  })

  it('does not come back without its item, which would spoil every later backup', async () => {
    await db.deleteItemCascade(others.itemId)
    expect((await db.loadSnapshot()).records).toEqual([])
  })

  it('stays when another item is deleted, or a restore does not go through', async () => {
    await db.deleteItemCascade('it-weight')
    const restored = { items: [], versions: [], records: [record], settings: DEFAULT_SETTINGS }
    await db.replaceAll(restored, 'mid-write').catch(() => {})
    expect((await db.loadSnapshot()).records.map((r) => r.value)).toEqual(['left behind'])
  })
})

it('finishing what is left does not undo what is entered meanwhile', async () => {
  await leaveDuring(() => db.putRecord({ ...others, value: 'first' }))
  await leaveDuring(() => db.putRecord({ ...record, value: 'second' }))
  const page = await openPage()
  await page.getDB()
  const loading = page.loadSnapshot()
  for (let i = 0; i < 5; i++) await null // it is busy with the first of the two
  await page.putRecord({ ...record, value: 'newer' })
  await loading
  const { records } = await (await openPage()).loadSnapshot()
  expect(records.map((r) => r.value)).toEqual(['first', 'newer'])
})

it('one that IndexedDB does not take does not keep the app shut', async () => {
  const unreadable = { 'a|b': { note: 'without its key' }, [record.key]: record }
  localStorage.setItem('checkin-unsaved-v1', JSON.stringify(unreadable))
  expect((await db.loadSnapshot()).records).toEqual([others, record])
})

it('keeps no copy of a record once IndexedDB has it', async () => {
  await db.putRecord(record)
  await db.deleteRecord(others.key)
  expect(localStorage.length).toBe(0)
  expect((await db.loadSnapshot()).records).toEqual([record])
})

it('stores a record even when the browser refuses that copy', async () => {
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new Error('full')
  })
  await db.putRecord(record)
  expect((await db.loadSnapshot()).records).toEqual([others, record])
})
