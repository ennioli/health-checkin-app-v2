import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import * as pagesLayer from './db'
import type { Snapshot } from './db'
import { makeItem, makeRecord, makeVersion } from '../test/fixtures'
import { DEFAULT_SETTINGS, type Item } from '../types'

/** db.ts without the parts that are about IndexedDB itself: what both layers must offer. */
const INDEXED_DB_ONLY = ['DB_NAME', 'DB_VERSION', 'getDB', 'resetDBHandle'] as const
type Layer = Omit<typeof pagesLayer, (typeof INDEXED_DB_ONLY)[number]>

const LINE_PX = 20
/** As much of a page as the layer touches: its one message, with a button to close it, and the visibility event. */
class PageElement extends EventTarget {
  id = ''
  className = ''
  textContent: string | null = null
  role = ''
  children: PageElement[] = []
  constructor(private page: Page) {
    super()
  }
  get firstElementChild() {
    return this.children[0]
  }
  get offsetHeight() {
    return LINE_PX * Math.ceil((this.textContent ?? '').length / this.page.lettersPerLine)
  }
  setAttribute(name: string, value: string) {
    if (name === 'role') this.role = value
  }
  append(...children: PageElement[]) {
    this.children.push(...children)
  }
  remove() {
    this.page.elements = this.page.elements.filter((el) => el !== this)
  }
}
class Page extends EventTarget {
  visibilityState = 'visible'
  lettersPerLine = 1000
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
const messages = () => page.elements.map((el) => el.firstElementChild.textContent)
const closeMessage = () => page.elements[0].children[1].dispatchEvent(new Event('click'))
/** What a note's box tells about its words (ui/controls.tsx). */
const boxTells = (what: 'clash' | 'settled', { key } = words) =>
  tab.dispatchEvent(new CustomEvent(`checkin:${what}`, { detail: key }))
/** The check-in screen stands on that day from now on (App.tsx). */
const turnsTo = (day: string) => tab.dispatchEvent(new CustomEvent('checkin:day', { detail: day }))

async function turnTo(state: 'visible' | 'hidden') {
  page.visibilityState = state
  page.dispatchEvent(new Event('visibilitychange'))
  // The layer answers the event on its own time; every step of it is a microtask here.
  await settled()
}
const settled = () => new Promise((done) => setTimeout(done))

const EMPTY = { items: [], versions: [], records: [], settings: null }
const loaded = async (rev: number, data: Partial<Snapshot> = {}) => {
  answers({ rev, ...EMPTY, ...data })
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
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
    },
  )
  vi.stubGlobal('getComputedStyle', () => ({ lineHeight: `${LINE_PX}px` }))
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
const note = makeItem({ name: '今日備註', dataType: 'text' })
const words = makeRecord(note.id, record.date, '晚餐太晚吃')
const pairs = [
  { item, version },
  { item: item2, version: version2 },
]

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

  it('a full replace whose answer broke off: may be in all the same, and does not say it was not saved', async () => {
    breaksOff()
    const next = { items: [], versions: [], records: [record], settings }
    await expect(layer.replaceAll(next)).rejects.toThrow('連不上 Mac Studio')

    expect(messages()).toEqual([expect.stringContaining('不確定資料換掉了沒有')])
    expect(messages()).toEqual([expect.not.stringContaining('沒有存到')])

    answers({ ok: true, rev: 8 })
    await layer.replaceAll(next) // now it is sure
    expect(messages()).toEqual([])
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

    await loaded(7) // nor does one asked for after it take the message away
    expect(messages()).toEqual([expect.stringContaining('500')])
  })

  it('shows one message at a time, until he closes it: neither another entry that lands nor a download takes it away', async () => {
    isUnreachable()
    await expect(layer.putRecord(record)).rejects.toThrow()
    refuses(500)
    await expect(layer.putRecord(record)).rejects.toThrow()
    expect(messages()).toEqual([expect.stringContaining('500')])

    answers({ ok: true, rev: 8 })
    await layer.putRecord(record)
    expect(messages()).toEqual([expect.stringContaining('500')])
    await loaded(8)
    expect(messages()).toEqual([expect.stringContaining('500')])
    closeMessage()
    expect(messages()).toEqual([])
  })

  it('is stored after all when a note goes out again by itself: that takes its message away, and no other', async () => {
    refuses(500)
    await expect(layer.putRecord(record)).rejects.toThrow('500')
    answers({ ok: true, rev: 8, skipped: 0 })
    await layer.putRecord(record, [null, '23:10'])
    expect(messages()).toEqual([])

    refuses(500)
    await expect(layer.putRecord(record)).rejects.toThrow('500')
    refuses(500)
    await expect(layer.saveSettings(settings)).rejects.toThrow('500')
    answers({ ok: true, rev: 9, skipped: 0 })
    await layer.putRecord(record, [null, '23:10'])
    expect(messages()).toEqual([expect.stringContaining('500')])
  })

  it('names it: the item by its own name, or what else it was', async () => {
    const morning = makeItem({ name: '早', dataType: 'bp' })
    await loaded(7, { items: [item, item2, morning] })
    const snoozed = { ...settings, suggestionSnoozedUntil: { [item.id]: '2026-02-17' } }
    for (const [write, name] of [
      [() => layer.putRecord(record), '「上床時間」'],
      [() => layer.deleteRecord(record.key), '「上床時間」'],
      [() => layer.putRecord(makeRecord(morning.id, record.date, '120/80')), '血壓「早」'],
      [() => layer.putItemWithVersion(note, version), '新增的「今日備註」'],
      [() => layer.putItemsWithVersions([{ item: note, version }]), '新增的「今日備註」'],
      [() => layer.putItemsWithVersions(pairs), '新增的 2 個項目'],
      [() => layer.putVersion(version2), '「起床時間」的新標準'],
      [() => layer.deleteItemCascade(item2.id), '「起床時間」的刪除'],
      [() => layer.putDefinitions([item], []), '項目的更新'],
      [() => layer.saveSettings(settings), '設定'],
      [() => layer.saveSettings(snoozed), '「維持現狀」'],
      [() => layer.saveSettings({ ...settings, lastBackupAt: '2026-02-10' }), '備份時間'],
      [() => layer.replaceAll({ ...EMPTY, settings }), '還原'],
    ] satisfies Array<[() => Promise<unknown>, string]>) {
      turnsTo(record.date)
      refuses(500)
      await expect(write()).rejects.toThrow('500')
      expect(messages()).toEqual([`伺服器回 500，${name}沒有存到；重新整理後再做一次。`])
      closeMessage()
    }
  })

  it('says for which day while another one is on the screen', async () => {
    await loaded(7, { items: [item] })
    turnsTo('2026-02-11')
    refuses(500)
    await expect(layer.putRecord(record)).rejects.toThrow()
    expect(messages()).toEqual([expect.stringContaining('，2/10 的「上床時間」沒有存到')])
    turnsTo(record.date)
    expect(messages()).toEqual([expect.stringContaining('，「上床時間」沒有存到')])
  })

  it('names the others as well, or says how many there are where that takes more than two lines', async () => {
    await loaded(7, { items: [item, item2] })
    turnsTo(record.date)
    const lose = async (lost: Item) => {
      refuses(500)
      await expect(layer.putRecord(makeRecord(lost.id, record.date, '23:10'))).rejects.toThrow()
    }
    await lose(item)
    await lose(item2)
    expect(messages()).toEqual([expect.stringContaining('，「起床時間」、「上床時間」沒有存到')])
    page.lettersPerLine = 18
    await lose(item)
    expect(messages()).toEqual([expect.stringContaining('，「上床時間」等 2 筆沒有存到')])
  })

  const missing = { ...DEFAULT_SETTINGS, suggestionSnoozedUntil: { [item.id]: '2026-02-17' } }
  /** What was sent, and the store with it and without it. */
  const sent: Array<[string, () => Promise<unknown>, Partial<Snapshot>, Partial<Snapshot>]> = [
    [
      'a check-in',
      () => layer.putRecord(record),
      { records: [record] },
      { records: [{ ...record, updatedAt: '2026-02-10T08:00:00.000Z' }] },
    ],
    ['one that is taken back', () => layer.deleteRecord(record.key), {}, { records: [record] }],
    [
      'a new item',
      () => layer.putItemWithVersion(item, version),
      { items: [item], versions: [version] },
      { items: [item2], versions: [version2] },
    ],
    [
      'a new standard',
      () => layer.putVersion(version),
      { versions: [version2, version] },
      { versions: [version2] },
    ],
    [
      'an item that is changed',
      () => layer.putDefinitions([{ ...item, dataType: 'choice' }], []),
      { items: [{ ...item, dataType: 'choice' }] },
      { items: [item] },
    ],
    [
      'an item that is deleted',
      () => layer.deleteItemCascade(item.id),
      { items: [item2] },
      { items: [item, item2] },
    ],
    [
      'a setting',
      () => layer.saveSettings(missing),
      // checkin_server.py hands a stored setting back with its names in another order
      { settings: Object.fromEntries(Object.entries(missing).reverse()) as typeof missing },
      { settings: DEFAULT_SETTINGS },
    ],
  ]
  it.each(sent)(
    'is %s that was stored all the same, with only its answer lost: the message goes as soon as a download shows that',
    async (_, write, withIt, without) => {
      isUnreachable()
      await expect(write()).rejects.toThrow('連不上')
      await loaded(7, without)
      expect(messages()).toEqual([expect.stringContaining('沒有存到')])
      await loaded(8, withIt)
      expect(messages()).toEqual([])
    },
  )

  it('is one of two, and only the other was stored: goes on about this one', async () => {
    await loaded(7, { items: [item, item2] })
    const other = makeRecord(item2.id, record.date, '07:30')
    for (const lost of [record, other]) {
      isUnreachable()
      await expect(layer.putRecord(lost)).rejects.toThrow('連不上')
    }
    await loaded(8, { items: [item, item2], records: [other] })
    expect(messages()).toEqual([expect.stringMatching(/「上床時間」沒有存到/)])
    expect(messages()).toEqual([expect.not.stringContaining('起床時間')])
  })

  it('is one that is taken back: a store from before that says nothing about it', async () => {
    let arrive = () => {}
    answers({ rev: 7, ...EMPTY }, new Promise<void>((done) => (arrive = done)))
    isUnreachable()
    const download = layer.loadSnapshot()
    await expect(layer.deleteRecord(record.key)).rejects.toThrow('連不上')
    arrive()
    await download
    expect(messages()).toEqual([expect.stringContaining('沒有存到')])
  })

  it('was stored, and a download has shown that by the time the page gives up on the answer: is not lost', async () => {
    const limit = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal)
    isSilent()
    const write = layer.putRecord(record)
    await loaded(8, { records: [record] })
    limit.abort()
    expect(await write).toBe(true)
    expect(messages()).toEqual([])
    timeout.mockRestore()
  })

  it('is a note that gave way to one from another device: says where his words are, not to reload, which would cost him those', async () => {
    await loaded(7, { items: [note] })
    turnsTo(words.date)
    refuses(500)
    await expect(layer.putRecord(words)).rejects.toThrow('500')
    expect(messages()).toEqual(['伺服器回 500，「今日備註」沒有存到；你打的字還在那一格。'])
    answers({ ok: true, rev: 9, skipped: 1 })
    expect(await layer.putRecord(words, null)).toBe(false)

    boxTells('clash')
    const CLASH = '別台已經改過「今日備註」，你打的字還在那一格，請把兩段合起來。'
    expect(messages()).toEqual([CLASH])
    turnsTo('2026-02-11') // 「那一格」 on the screen is another one now
    expect(messages()).toEqual([CLASH.replace('「', ' 2/10 的「')])
    boxTells('settled')
    expect(messages()).toEqual([])
  })

  it('is such a note and something else: the note comes first, whatever is lost after it; then it asks him to do the other again', async () => {
    await loaded(7, { items: [item, note] })
    turnsTo(words.date)
    refuses(500)
    await expect(layer.putRecord(words)).rejects.toThrow('500')
    boxTells('clash')
    for (const failing of [() => refuses(500), isUnreachable]) {
      failing()
      await expect(layer.putRecord(record)).rejects.toThrow()
      expect(messages()).toEqual(['別台已經改過「今日備註」，請把兩段合起來；另有 1 筆沒有存到。'])
    }
    boxTells('settled')
    expect(messages()).toEqual([expect.stringMatching(/連不上.*「上床時間」沒有存到/)])
  })

  it('is one of two such notes: once it is put together, the other one follows', async () => {
    const diary = makeItem({ name: '感恩日記', dataType: 'text' })
    const thanks = makeRecord(diary.id, words.date, '晚風')
    await loaded(7, { items: [note, diary] })
    turnsTo(words.date)
    for (const lost of [words, thanks]) {
      refuses(500)
      await expect(layer.putRecord(lost)).rejects.toThrow('500')
      boxTells('clash', lost)
    }
    boxTells('settled', thanks)
    expect(messages()).toEqual([expect.stringMatching(/別台已經改過「今日備註」.*合起來/)])
    boxTells('settled', words)
    expect(messages()).toEqual([])
  })

  it('is such a note, put together, and that could not be stored either: there is no other note any more', async () => {
    await loaded(7, { items: [note] })
    turnsTo(words.date)
    refuses(500)
    await expect(layer.putRecord(words)).rejects.toThrow('500')
    boxTells('clash')
    isUnreachable()
    await expect(layer.putRecord(words, '七點前吃完')).rejects.toThrow('連不上')
    expect(messages()).toEqual([expect.stringMatching(/連不上.*「今日備註」沒有存到/)])
  })

  it('is such a note, and he has closed the message about that: does not bring it back', async () => {
    await loaded(7, { items: [note] })
    refuses(500)
    await expect(layer.putRecord(words)).rejects.toThrow('500')
    boxTells('clash')
    closeMessage()
    boxTells('clash') // the box is on the screen again
    expect(messages()).toEqual([])
  })

  it('is such a note, but the message he has closed said only that it was not stored: this one is news', async () => {
    await loaded(7, { items: [note] })
    turnsTo(words.date)
    for (let i = 0; i < 2; i++) {
      refuses(500)
      await expect(layer.putRecord(words)).rejects.toThrow('500')
      closeMessage()
      boxTells('clash')
      expect(messages()).toEqual([expect.stringMatching(/別台已經改過「今日備註」.*合起來/)])
      closeMessage()
      boxTells('clash')
      expect(messages()).toEqual([])
    }
  })

  it.each(['was not stored', 'was written on another device since'])(
    'comes after a note that %s, and he has closed the message about that: does not ask him to reload while his words wait in the box',
    async (how) => {
      await loaded(7, { items: [item, note] })
      turnsTo(words.date)
      const loses = async (lost: typeof record) => {
        refuses(500)
        await expect(layer.putRecord(lost)).rejects.toThrow('500')
      }
      await loses(words)
      if (how !== 'was not stored') boxTells('clash')
      closeMessage()
      await loses(record)
      expect(messages()).toEqual(['伺服器回 500，「上床時間」沒有存到；再做一次。'])
      boxTells('settled')
      await loses(record)
      expect(messages()).toEqual([expect.stringContaining('重新整理後再做一次')])
    },
  )

  describe('and one for the same thing before it as well', () => {
    /** The reasons they were refused with, in that order. */
    const loseBoth = async () => {
      const reasons: unknown[] = []
      for (const value of ['23:10', '23:20']) {
        refuses(500)
        await layer.putRecord({ ...record, value }).catch((reason) => reasons.push(reason))
      }
      return reasons
    }
    const settles = (detail: unknown) =>
      tab.dispatchEvent(new CustomEvent('checkin:settled', { detail }))

    beforeEach(async () => {
      await loaded(7, { items: [item] })
      turnsTo(record.date)
    })

    it('a newer change holds one of them: the message is still about the other', async () => {
      for (const which of [0, 1]) {
        const reasons = await loseBoth()
        settles(reasons[which])
        expect(messages()).toEqual(['伺服器回 500，「上床時間」沒有存到；重新整理後再做一次。'])
        settles(reasons[1 - which])
        expect(messages()).toEqual([])
      }
    })

    it('counts as one, and goes with what is said about that thing as a whole', async () => {
      await loseBoth()
      expect(messages()).toEqual([expect.not.stringContaining('筆')])
      settles(record.key)
      expect(messages()).toEqual([])
    })
  })

  it('is such a note, sent once more by a newer change that gave way: says so as well', async () => {
    await loaded(7, { items: [note] })
    refuses(500)
    await expect(layer.putRecord(words)).rejects.toThrow('500')
    boxTells('settled') // the newer one holds those words
    boxTells('clash')
    expect(messages()).toEqual([expect.stringMatching(/別台已經改過.*「今日備註」.*合起來/)])
    const theirs = makeRecord(note.id, words.date, '去游泳')
    await loaded(8, { items: [note], records: [theirs] })
    expect(messages()).toHaveLength(1)
  })

  it('is such a note, and then its item is deleted there as well: the message goes, and the box with it', async () => {
    await loaded(7, { items: [note] })
    let arrive = () => {}
    answers({ rev: 8, ...EMPTY }, new Promise<void>((done) => (arrive = done)))
    const download = layer.loadSnapshot()
    boxTells('clash')
    expect(messages()).toHaveLength(1)
    arrive()
    await download
    expect(messages()).toEqual([])
  })

  it('is a note whose item was deleted on another device: there is no other note either', async () => {
    await loaded(7, { items: [note] })
    refuses(500)
    await expect(layer.putRecord(words)).rejects.toThrow('500')
    await loaded(8)
    boxTells('clash')
    expect(messages()).toEqual([expect.stringMatching(/500.*「今日備註」沒有存到/)])
  })

  it('is such a note, and he has closed the message: its words, sent once more, do not make another', async () => {
    await loaded(7, { items: [note] })
    refuses(400)
    await expect(layer.putRecord(words)).rejects.toThrow('400')
    closeMessage()
    await loaded(8)
    boxTells('clash')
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

describe('a download that fails', () => {
  it('after an entry that is stored: says that it is, whatever the reason, until the store is read again', async () => {
    await loaded(7)
    answers({ ok: true, rev: 8 })
    await layer.putRecord(record)
    for (const failing of [isUnreachable, () => refuses(502)]) {
      failing()
      await expect(layer.loadSnapshot()).rejects.toThrow()
      expect(messages()).toEqual(['已存，畫面稍後更新。'])
    }
    await loaded(8)
    expect(messages()).toEqual([])

    isUnreachable() // that entry has been read back: from here on it is about the connection only
    await expect(layer.loadSnapshot()).rejects.toThrow()
    expect(messages()).toEqual([expect.stringContaining('連不上 Mac Studio')])
  })

  it('says that it is stored also when one asked for before that entry comes in later', async () => {
    let arrive = () => {}
    const later = new Promise<void>((done) => (arrive = done))
    answers({ rev: 7, items: [], versions: [], records: [], settings: null }, later)
    answers({ ok: true, rev: 8 })
    isUnreachable()
    const download = layer.loadSnapshot()
    await layer.putRecord(record)
    await expect(layer.loadSnapshot()).rejects.toThrow()
    arrive()
    await download
    expect(messages()).toEqual(['已存，畫面稍後更新。'])
  })

  it('with nothing entered before it: does not speak of an entry that was lost', async () => {
    for (const failing of [isUnreachable, () => refuses(500)]) {
      failing()
      await expect(layer.loadSnapshot()).rejects.toThrow()
      expect(messages()).toEqual([expect.not.stringContaining('沒有存到')])
    }
  })

  it('leaves a message about a lost entry where it is', async () => {
    refuses(500)
    await expect(layer.putRecord(record)).rejects.toThrow('500')
    isUnreachable()
    await expect(layer.loadSnapshot()).rejects.toThrow()
    expect(messages()).toEqual([expect.stringMatching(/500.*沒有存到/)])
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

  it('without an answer to an entry: looks by itself whether that is in', async () => {
    breaksOff()
    await expect(layer.putRecord(record)).rejects.toThrow('連不上')
    expect(messages()).toEqual([expect.stringContaining('沒有存到')])
    answers({ ok: true, rev: 8 })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(stale).toHaveBeenCalledTimes(1)
    replies.push({ status: 200, body: { rev: 8, ...EMPTY, records: [record] } })
    await layer.loadSnapshot() // what store.ts does about it
    expect(messages()).toEqual([])
  })

  it('leaves a message about a lost entry where it is', async () => {
    refuses(500)
    await expect(layer.putRecord(record)).rejects.toThrow('500')
    isUnreachable()
    await comeBack()
    expect(messages()).toEqual([expect.stringContaining('500')])
  })

  it('does not bring back a message he has closed, until the server has answered in between', async () => {
    isUnreachable()
    await comeBack()
    closeMessage()
    isUnreachable()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(requests).toHaveLength(2)
    expect(messages()).toEqual([])

    replies.push({ status: 200, body: { rev: 7, items: [], versions: [], records: [] } })
    await layer.loadSnapshot()
    isUnreachable()
    await comeBack()
    expect(messages()).toEqual([expect.stringContaining('連不上 Mac Studio')])
  })

  it('brings back a message he has closed when he comes back to the page once more: he may have been away to see to it', async () => {
    isUnreachable()
    await comeBack()
    closeMessage()
    await comeBack('hidden')
    isUnreachable()
    await comeBack()
    expect(messages()).toEqual([expect.stringContaining('連不上 Mac Studio')])
  })

  it('is news when the message he closed before it was about an entry the server refused', async () => {
    refuses(500)
    await expect(layer.putRecord(record)).rejects.toThrow('500')
    closeMessage()
    isUnreachable()
    await comeBack()
    expect(messages()).toEqual([expect.stringContaining('連不上 Mac Studio')])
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
