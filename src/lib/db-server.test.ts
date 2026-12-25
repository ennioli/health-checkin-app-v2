import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import * as pagesLayer from './db'
import type { Snapshot } from './db'
import { makeItem, makeRecord, makeVersion } from '../test/fixtures'
import { DEFAULT_SETTINGS } from '../types'

/** db.ts without the parts that are about IndexedDB itself: what both layers must offer. */
const INDEXED_DB_ONLY = ['DB_NAME', 'DB_VERSION', 'getDB', 'resetDBHandle'] as const
type Layer = Omit<typeof pagesLayer, (typeof INDEXED_DB_ONLY)[number]>

/** As much of a page as the layer touches: its one message element and the visibility event. */
class PageElement {
  id = ''
  className = ''
  textContent: string | null = null
  role = ''
  constructor(private page: Page) {}
  setAttribute(name: string, value: string) {
    if (name === 'role') this.role = value
  }
  remove() {
    this.page.elements = this.page.elements.filter((el) => el !== this)
  }
}
class Page extends EventTarget {
  visibilityState = 'visible'
  elements: PageElement[] = []
  body = { prepend: (el: PageElement) => void this.elements.unshift(el) }
  createElement() {
    return new PageElement(this)
  }
  getElementById(id: string) {
    return this.elements.find((el) => el.id === id) ?? null
  }
}

type Reply =
  | { status: number; body: unknown; after?: Promise<void> }
  | 'unreachable'
  | 'silence'
  | 'breaks off'

let page: Page
let layer: Layer
/** What the server will answer, in order. */
let replies: Reply[]
let requests: Array<{ url: string; init: RequestInit }>
let stale: Mock<() => void>
let tab: EventTarget

const answers = (body: unknown, after?: Promise<void>) =>
  void replies.push({ status: 200, body, after })
const refuses = (status: number) => void replies.push({ status, body: { error: 'made up' } })
const isUnreachable = () => void replies.push('unreachable')
const isSilent = () => void replies.push('silence')
const breaksOff = () => void replies.push('breaks off')
const messages = () => page.elements.map((el) => el.textContent)

async function turnTo(state: 'visible' | 'hidden') {
  page.visibilityState = state
  page.dispatchEvent(new Event('visibilitychange'))
  // The layer answers the event on its own time; every step of it is a microtask here.
  await settled()
}
const settled = () => new Promise((done) => setTimeout(done))

const loaded = async (rev: number) => {
  answers({ rev, items: [], versions: [], records: [], settings: null })
  await layer.loadSnapshot()
  requests = []
}

// The module reads the page while it loads, so each test imports a fresh copy into a fresh page.
beforeEach(async () => {
  page = new Page()
  replies = []
  requests = []
  stale = vi.fn<() => void>()
  tab = new EventTarget()
  tab.addEventListener('checkin:stale', stale)
  vi.stubEnv('BASE_URL', '/') // vite.config.ts serves the server build from the root of its origin
  vi.stubGlobal('document', page)
  vi.stubGlobal('window', tab)
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    requests.push({ url, init })
    const reply = replies.shift() ?? 'unreachable'
    if (reply === 'unreachable') throw new TypeError('Failed to fetch')
    if (reply === 'silence') {
      await new Promise((_, giveUp) => init.signal?.addEventListener('abort', giveUp))
    }
    if (reply === 'breaks off') {
      return { ok: true, status: 200, json: () => Promise.reject(new TypeError('network error')) }
    }
    const { status, body, after } = reply as Exclude<Reply, string>
    await after
    return { ok: status >= 200 && status < 300, status, json: async () => body }
  })
  vi.resetModules()
  layer = await import('./db-server')
})

afterEach(() => {
  expect(replies).toEqual([]) // an answer nobody asked for: a request the test expected was never made
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const item = makeItem()
const version = makeVersion(item.id)
const item2 = makeItem({ name: '起床時間' })
const version2 = makeVersion(item2.id)
const record = makeRecord(item.id, '2026-02-10', '23:10', { versionId: version.id })
const settings = { ...DEFAULT_SETTINGS, onboarded: true }

it('offers what the app takes from db.ts, under the same names', () => {
  const wanted = Object.keys(pagesLayer).filter(
    (name) => !(INDEXED_DB_ONLY as readonly string[]).includes(name),
  )
  expect(Object.keys(layer).sort()).toEqual(wanted.sort())
})

describe('loading', () => {
  it('asks the server for the whole store every time, past any cache', async () => {
    const store = { items: [item], versions: [version], records: [record], settings }
    answers({ rev: 7, ...store })
    answers({ rev: 8, ...store, records: [] })

    expect(await layer.loadSnapshot()).toEqual(store)
    expect((await layer.loadSnapshot()).records).toEqual([])
    expect(requests.map((r) => r.url)).toEqual(['/api/snapshot', '/api/snapshot'])
    for (const { init } of requests) {
      expect(init.method ?? 'GET').toBe('GET')
      expect(init.cache).toBe('no-store')
    }
  })

  it('fills in the settings a new or an older store lacks', async () => {
    const empty = { items: [], versions: [], records: [] }
    answers({ rev: 0, ...empty, settings: null })
    answers({ rev: 1, ...empty, settings: { onboarded: true } })

    expect((await layer.loadSnapshot()).settings).toEqual(DEFAULT_SETTINGS)
    expect((await layer.loadSnapshot()).settings).toEqual({ ...DEFAULT_SETTINGS, onboarded: true })
  })

  it('fails, and says so on the page, when the server does not hand it over', async () => {
    refuses(500)
    await expect(layer.loadSnapshot()).rejects.toThrow('500')
    expect(messages()).toEqual([expect.stringContaining('500')])

    isUnreachable()
    await expect(layer.loadSnapshot()).rejects.toThrow('連不上 Mac Studio')
    expect(messages()).toEqual([expect.stringContaining('連不上 Mac Studio')])
  })
})

it('a download that breaks off half way ends in the message', async () => {
  breaksOff()
  await expect(layer.loadSnapshot()).rejects.toThrow('連不上')
  expect(messages()).toEqual([expect.stringContaining('連不上 Mac Studio')])
})

describe('writing and deleting', () => {
  const next: Snapshot = { items: [item], versions: [version], records: [record], settings }
  const pairs = [
    { item, version },
    { item: item2, version: version2 },
  ]

  it.each<[keyof Layer, () => Promise<unknown>, unknown[]]>([
    ['putItem', () => layer.putItem(item), [{ op: 'putItem', item }]],
    ['putVersion', () => layer.putVersion(version), [{ op: 'putVersion', version }]],
    [
      'putItemWithVersion',
      () => layer.putItemWithVersion(item, version),
      [
        { op: 'putItem', item },
        { op: 'putVersion', version },
      ],
    ],
    [
      'putItemsWithVersions',
      () => layer.putItemsWithVersions(pairs),
      [
        { op: 'putItem', item },
        { op: 'putVersion', version },
        { op: 'putItem', item: item2 },
        { op: 'putVersion', version: version2 },
      ],
    ],
    [
      'putDefinitions',
      () => layer.putDefinitions([item, item2], [version]),
      [
        { op: 'putItem', item },
        { op: 'putItem', item: item2 },
        { op: 'putVersion', version },
      ],
    ],
    ['putRecord', () => layer.putRecord(record), [{ op: 'putRecord', record }]],
    [
      'deleteRecord',
      () => layer.deleteRecord(record.key),
      [{ op: 'deleteRecord', key: record.key }],
    ],
    ['saveSettings', () => layer.saveSettings(settings), [{ op: 'saveSettings', settings }]],
    [
      'deleteItemCascade',
      () => layer.deleteItemCascade(item.id),
      [{ op: 'deleteItemCascade', itemId: item.id }],
    ],
    ['replaceAll', () => layer.replaceAll(next), [{ op: 'replaceAll', snapshot: next }]],
  ])(
    '%s is one request with everything in it, so all of it lands or none',
    async (_, write, ops) => {
      answers({ ok: true, rev: 8 })
      await write()

      expect(requests).toHaveLength(1)
      const { url, init } = requests[0]
      expect(url).toBe('/api/ops')
      expect(init.method).toBe('POST')
      // checkin_server.py refuses a write without both of these.
      expect(init.headers).toEqual({ 'Content-Type': 'application/json', 'X-Checkin': '1' })
      expect(JSON.parse(init.body as string)).toEqual({ ops })
      expect(messages()).toEqual([])
    },
  )

  it('words that go out again say what they started from, and learn when they gave way to a newer note', async () => {
    answers({ ok: true, rev: 8, skipped: 0 })
    answers({ ok: true, rev: 8, skipped: 1 })
    answers({ ok: true, rev: 9 }) // a server from before there was such a thing
    expect(await layer.putRecord(record, null)).toBe(true)
    expect(await layer.deleteRecord(record.key, '23:10')).toBe(false)
    expect(await layer.putRecord(record)).toBe(true)
    expect(requests.map(({ init }) => JSON.parse(init.body as string).ops)).toEqual([
      [{ op: 'putRecord', record, was: null }],
      [{ op: 'deleteRecord', key: record.key, was: '23:10' }],
      [{ op: 'putRecord', record }],
    ])
  })

  // A browser drops an ordinary request when its page goes away, and refuses one with keepalive that carries
  // more than 64 KB.
  it('a check-in outlives the page it was made on; a whole store is too big for that', async () => {
    for (let rev = 8; rev < 11; rev++) answers({ ok: true, rev })
    await layer.putRecord({ ...record, value: '備註'.repeat(3000) }) // 18 KB
    await layer.putRecord({ ...record, value: '備註'.repeat(12000) }) // 72 KB
    await layer.replaceAll({ ...next, records: Array.from({ length: 400 }, () => record) })
    expect(requests.map((r) => r.init.keepalive)).toEqual([true, false, false])
  })

  it('replaceAll with an injected failure never reaches the server', async () => {
    await expect(layer.replaceAll(next, 'mid-write')).rejects.toThrow(/injected failure/)
    expect(requests).toEqual([])
  })
})

describe('a write that did not land', () => {
  it.each([400, 403, 413, 500])(
    'refused with %i: fails, and says it was not saved',
    async (code) => {
      refuses(code)
      await expect(layer.putRecord(record)).rejects.toThrow(String(code))

      expect(messages()).toEqual([expect.stringMatching(new RegExp(`${code}.*沒有存到`))])
      expect(page.elements[0].role).toBe('alert')
    },
  )

  it('never reached the server: fails, and says it was not saved', async () => {
    isUnreachable()
    await expect(layer.deleteRecord(record.key)).rejects.toThrow('連不上 Mac Studio')

    expect(messages()).toEqual([expect.stringMatching(/連不上 Mac Studio.*沒有存到/)])
    expect(page.elements[0].role).toBe('alert')
  })

  it('gets no answer at all: gives up after 15 seconds, and says it was not saved', async () => {
    const limit = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal)
    isSilent()
    const write = layer.putRecord(record)
    limit.abort()

    await expect(write).rejects.toThrow('連不上 Mac Studio')
    expect(timeout.mock.calls).toEqual([[15_000]])
    expect(messages()).toEqual([expect.stringMatching(/連不上 Mac Studio.*沒有存到/)])
    timeout.mockRestore()
  })

  it('keeps its message when a download asked for before it comes in afterwards', async () => {
    let arrive = () => {}
    const later = new Promise<void>((done) => (arrive = done))
    answers({ rev: 7, items: [], versions: [], records: [], settings: null }, later)
    refuses(500)
    const download = layer.loadSnapshot()
    await expect(layer.putRecord(record)).rejects.toThrow('500')
    arrive()
    await download
    expect(messages()).toEqual([expect.stringContaining('500')])

    await loaded(7) // one asked for after it: the server is well again
    expect(messages()).toEqual([])
  })

  it('shows one message at a time, until the store is read again: another entry that lands does not take it away', async () => {
    isUnreachable()
    await expect(layer.putRecord(record)).rejects.toThrow()
    refuses(500)
    await expect(layer.putRecord(record)).rejects.toThrow()
    expect(messages()).toEqual([expect.stringContaining('500')])

    answers({ ok: true, rev: 8 })
    await layer.putRecord(record)
    expect(messages()).toEqual([expect.stringContaining('500')])
    await loaded(8)
    expect(messages()).toEqual([])
  })

  it('is not taken for a change made elsewhere', async () => {
    await loaded(7)
    refuses(500)
    await expect(layer.putRecord(record)).rejects.toThrow()

    answers({ ok: true, rev: 7 })
    await turnTo('visible')
    expect(stale).not.toHaveBeenCalled()
  })
})

describe('coming back to the page', () => {
  it('after another device wrote: tells the store to reload, once', async () => {
    await loaded(7)
    answers({ ok: true, rev: 8 })
    await turnTo('visible')

    expect(requests).toMatchObject([{ url: '/api/health', init: { cache: 'no-store' } }])
    expect(stale).toHaveBeenCalledTimes(1)

    await loaded(8) // what store.ts does about it
    answers({ ok: true, rev: 8 })
    await turnTo('visible')
    expect(stale).toHaveBeenCalledTimes(1)
  })

  it('after the store file was put back to an older copy: tells the store to reload', async () => {
    await loaded(7)
    answers({ ok: true, rev: 3 })
    await turnTo('visible')
    expect(stale).toHaveBeenCalledTimes(1)
  })

  it('after nobody wrote: leaves the screen alone', async () => {
    await loaded(7)
    answers({ ok: true, rev: 7 })
    await turnTo('visible')
    expect(stale).not.toHaveBeenCalled()
  })

  it('after only this page wrote: leaves the screen alone', async () => {
    await loaded(7)
    answers({ ok: true, rev: 8 })
    await layer.putRecord(record)
    answers({ ok: true, rev: 8 })
    await turnTo('visible')
    expect(stale).not.toHaveBeenCalled()
  })

  it('asks nothing when the page is being hidden', async () => {
    await loaded(7)
    await turnTo('hidden')
    expect(requests).toEqual([])
  })

  it('after the first download failed: tells the store to load', async () => {
    isUnreachable()
    await expect(layer.loadSnapshot()).rejects.toThrow('連不上')
    answers({ ok: true, rev: 7 })
    await turnTo('visible')
    expect(stale).toHaveBeenCalledTimes(1)
  })

  it('after a save whose download failed: tells the store to reload', async () => {
    await loaded(7)
    answers({ ok: true, rev: 9 }) // rev 8 came from another device
    await layer.putRecord(record)
    isUnreachable()
    await expect(layer.loadSnapshot()).rejects.toThrow('連不上')
    answers({ ok: true, rev: 9 })
    await turnTo('visible')
    expect(stale).toHaveBeenCalledTimes(1)
  })

  it('after a save on top of a write from elsewhere: tells the store to reload', async () => {
    await loaded(7)
    answers({ ok: true, rev: 9 })
    await layer.putRecord(record)
    answers({ ok: true, rev: 9 })
    await turnTo('visible')
    expect(stale).toHaveBeenCalledTimes(1)
  })

  it('after a note gave way to one from another device: tells the store to reload', async () => {
    await loaded(7)
    answers({ ok: true, rev: 8, skipped: 1 }) // rev 8 is that other note
    await layer.putRecord(record, null)
    answers({ ok: true, rev: 8 })
    await turnTo('visible')
    expect(stale).toHaveBeenCalledTimes(1)
  })

  it('the connection comes back while the page is on the screen: the same as coming back', async () => {
    await loaded(7)
    answers({ ok: true, rev: 8 })
    tab.dispatchEvent(new Event('online'))
    await settled()
    expect(stale).toHaveBeenCalledTimes(1)
  })
})

describe('a check on coming back that fails', () => {
  beforeEach(() => loaded(7))
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
  afterEach(() => void vi.useRealTimers())
  const comeBack = async (state: 'visible' | 'hidden' = 'visible') => {
    page.visibilityState = state
    page.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
  }

  it.each([
    ['is out of reach', isUnreachable],
    ['answers with an error', () => refuses(502)],
    ['breaks off half way', breaksOff],
  ])('because the server %s: says so, and asks again until it knows', async (_, failing) => {
    failing()
    await comeBack()
    expect(messages()).toEqual([expect.stringContaining('連不上 Mac Studio')])
    expect(stale).not.toHaveBeenCalled()

    failing()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(requests).toHaveLength(2)
    answers({ ok: true, rev: 7 }) // nobody wrote, but the message has to go
    await vi.advanceTimersByTimeAsync(5_000)
    expect(stale).toHaveBeenCalledTimes(1)

    replies.push({ status: 200, body: { rev: 7, items: [], versions: [], records: [] } })
    await layer.loadSnapshot() // what store.ts does about it
    expect(messages()).toEqual([])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(requests).toHaveLength(4)
  })

  it('leaves a message about a lost entry where it is', async () => {
    refuses(500)
    await expect(layer.putRecord(record)).rejects.toThrow('500')
    isUnreachable()
    await comeBack()
    expect(messages()).toEqual([expect.stringContaining('500')])
  })

  it('is not repeated behind the back of someone who has left again', async () => {
    isUnreachable()
    await comeBack()
    await comeBack('hidden')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(requests).toHaveLength(1)
  })

  it('is asked again when the reload it led to failed', async () => {
    answers({ ok: true, rev: 8 })
    await comeBack()
    isUnreachable()
    await expect(layer.loadSnapshot()).rejects.toThrow('連不上')
    answers({ ok: true, rev: 8 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(stale).toHaveBeenCalledTimes(2)
  })
})
