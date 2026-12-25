import { describe, expect, it } from 'vitest'
import { makeRecord } from '../test/fixtures'
import { DEFAULT_SETTINGS } from '../types'
import type { Snapshot } from './db'
import { WorkingCopy } from './working-copy'

const DAY = '2026-02-10'

const stored = (values: Record<string, number>): Snapshot => ({
  items: [],
  versions: [],
  records: Object.entries(values).map(([item, value]) => makeRecord(item, DAY, value)),
  settings: DEFAULT_SETTINGS,
})

/** A page on a storage that answers each request when, and how, the test says. */
function openPage(values: Record<string, number> = {}) {
  const saves: Array<{
    what: string
    ok: () => Promise<void>
    /** Another device has written something newer, and that stays. */
    givesWay: () => Promise<void>
    refuse: () => Promise<void>
  }> = []
  const downloads: Array<(values: Record<string, number>) => Promise<void>> = []
  const handedOn: string[] = []
  let screen = {}
  const settled = () => new Promise<void>((done) => setTimeout(done))

  const copy = new WorkingCopy(
    stored(values),
    () =>
      new Promise((resolve) => {
        downloads.push((values) => (resolve(stored(values)), settled()))
      }),
    ({ records }) => (screen = Object.fromEntries(records.map((r) => [r.itemId, r.value]))),
    (reason) => handedOn.push((reason as Error).message),
  )
  return {
    copy,
    saves,
    downloads,
    handedOn,
    screen: () => screen,
    sent: () => saves.map((s) => s.what),
    set(item: string, value: number) {
      const record = makeRecord(item, DAY, value)
      const change = copy.change(item, {
        lay: (data) => ({
          ...data,
          records: [...data.records.filter((r) => r.key !== record.key), record],
        }),
        save: () =>
          new Promise((resolve, reject) => {
            saves.push({
              what: `${item} ${value}`,
              ok: () => (resolve(true), settled()),
              givesWay: () => (resolve(false), settled()),
              refuse: () => (reject(new Error(`${item} ${value} refused`)), settled()),
            })
          }),
      })
      return change.then(
        (stored) => (stored ? 'stored' : 'gave way'),
        (err: Error) => err.message,
      )
    },
  }
}

describe('changes', () => {
  it('show at once, and the next one starts from them', () => {
    const { copy, set, screen } = openPage({ snacks: 1 })
    set('snacks', 2)
    set('weight', 70)
    expect(screen()).toEqual({ snacks: 2, weight: 70 })
    expect(copy.latest.records.map((r) => r.value)).toEqual([2, 70])
  })

  it('are stored one at a time, in order; of those waiting for one thing only the newest', async () => {
    const { set, sent, saves, screen } = openPage()
    const first = set('snacks', 1)
    set('snacks', 2)
    set('weight', 70)
    const last = set('snacks', 3)
    expect(sent()).toEqual(['snacks 1'])
    await saves[0].ok()
    expect(sent()).toEqual(['snacks 1', 'weight 70'])
    await saves[1].ok()
    expect(sent()).toEqual(['snacks 1', 'weight 70', 'snacks 3'])
    await saves[2].ok()
    expect(sent()).toHaveLength(3)
    expect(await Promise.all([first, last])).toEqual(['stored', 'stored'])
    expect(screen()).toEqual({ snacks: 3, weight: 70 })
  })

  it('on a page that is being left: what waits is sent at once', async () => {
    const { copy, set, sent } = openPage()
    set('snacks', 1)
    copy.sendNow()
    expect(sent()).toEqual(['snacks 1'])
    set('snacks', 2)
    set('note', 5)
    copy.sendNow()
    expect(sent()).toEqual(['snacks 1', 'snacks 2', 'note 5'])
  })

  it('are sent once, also when the page that was left stays: by then another device may have written', async () => {
    const { copy, set, saves, sent, screen } = openPage()
    const all = [set('snacks', 1), set('weight', 70), set('note', 5)]
    copy.sendNow()
    copy.sendNow()
    await saves[1].ok()
    await saves[2].refuse()
    await saves[0].ok()
    expect(sent()).toEqual(['snacks 1', 'weight 70', 'note 5'])
    expect(await Promise.all(all)).toEqual(['stored', 'stored', 'note 5 refused'])
    expect(screen()).toEqual({ snacks: 1, weight: 70 })
  })

  it('go out after an older one to the same thing that was sent ahead of its turn', async () => {
    const { copy, set, saves, sent, screen } = openPage()
    const all = [set('snacks', 1), set('stretch', 2)]
    copy.sendNow()
    all.push(set('stretch', 3)) // the page was opened again before that one arrived
    await saves[0].ok()
    expect(sent()).toEqual(['snacks 1', 'stretch 2'])
    await saves[1].ok()
    expect(sent()).toEqual(['snacks 1', 'stretch 2', 'stretch 3'])
    await saves[2].refuse()
    expect(await Promise.all(all)).toEqual(['stored', 'stretch 3 refused', 'stretch 3 refused'])
    expect(screen()).toEqual({ snacks: 1, stretch: 2 })
  })

  it('saved() waits for all of them', async () => {
    const { copy, set, saves } = openPage()
    let done = false
    await copy.saved() // nothing on its way
    set('snacks', 1)
    set('snacks', 2)
    void copy.saved().then(() => (done = true))
    await saves[0].ok()
    expect(done).toBe(false)
    await saves[1].ok()
    expect(done).toBe(true)
  })
})

describe('a save that fails', () => {
  it('takes the screen back to what is stored, and tells whoever made the change', async () => {
    const { set, saves, sent, downloads, screen } = openPage({ snacks: 1 })
    const first = set('snacks', 2)
    await saves[0].ok()
    const second = set('snacks', 3)
    await saves[1].refuse()

    expect(await Promise.all([first, second])).toEqual(['stored', 'snacks 3 refused'])
    expect(screen()).toEqual({ snacks: 2 })
    expect(sent()).toHaveLength(2)
    expect(downloads).toHaveLength(1) // the one after the first save; the message about the second asks for a reload
  })

  it('costs only itself: what waits behind it goes on, each with its own answer', async () => {
    const { set, saves, sent, downloads, screen } = openPage()
    const all = [set('snacks', 1), set('weight', 70), set('note', 5), set('bento', 4)]
    await saves[0].refuse()
    expect(sent()).toEqual(['snacks 1', 'weight 70'])
    expect(screen()).toEqual({ weight: 70, note: 5, bento: 4 })
    await saves[1].ok()
    await saves[2].refuse()
    await saves[3].ok()
    expect(await Promise.all(all)).toEqual([
      'snacks 1 refused',
      'stored',
      'note 5 refused',
      'stored',
    ])
    expect(screen()).toEqual({ weight: 70, bento: 4 })
    expect(sent()).toHaveLength(4)
    expect(downloads).toHaveLength(0) // the message asks for a reload

    set('snacks', 1) // it is not stuck
    expect(sent()).toHaveLength(5)
    await saves[4].ok()
    expect(downloads).toHaveLength(1)
  })

  it('says nothing while a newer change to the same thing waits: that one says how it ended', async () => {
    const { set, saves, sent, screen, handedOn } = openPage()
    const all = [set('weight', 7), set('snacks', 1), set('weight', 70)]
    await saves[0].refuse()
    expect(handedOn).toEqual(['weight 7 refused']) // so the message about it can go
    await saves[1].ok()
    expect(sent()).toEqual(['weight 7', 'snacks 1', 'weight 70'])
    expect(screen()).toEqual({ snacks: 1, weight: 70 })
    await saves[2].ok()
    expect(await Promise.all(all)).toEqual(['stored', 'stored', 'stored'])
    expect(handedOn).toHaveLength(1)
  })

  it('and was sent ahead of its turn: a newer change to the same thing says how it ended as well', async () => {
    const { copy, set, saves, screen, handedOn } = openPage()
    const all = [set('snacks', 1), set('stretch', 2)]
    copy.sendNow()
    all.push(set('stretch', 3)) // the page was opened again
    await saves[1].refuse()
    await saves[0].ok()
    expect(handedOn).toEqual(['stretch 2 refused'])
    await saves[2].ok()
    expect(await Promise.all(all)).toEqual(['stored', 'stored', 'stored'])
    expect(screen()).toEqual({ snacks: 1, stretch: 3 })
  })

  it('and so does the newer one, which was sent ahead: only the older one is handed on', async () => {
    const { copy, set, saves, handedOn } = openPage()
    const all = [set('snacks', 1), set('snacks', 2)]
    copy.sendNow() // the phone is locked
    await saves[1].refuse()
    await saves[0].refuse()
    expect(await Promise.all(all)).toEqual(['snacks 2 refused', 'snacks 2 refused'])
    expect(handedOn).toEqual(['snacks 1 refused'])
  })

  it('and nothing newer to the same thing waits: is not handed on', async () => {
    const { set, saves, handedOn } = openPage()
    const all = [set('weight', 7), set('snacks', 1)]
    await saves[0].refuse()
    await saves[1].refuse()
    expect(await Promise.all(all)).toEqual(['weight 7 refused', 'snacks 1 refused'])
    expect(handedOn).toEqual([])
  })
})

describe('a save that gives way to something newer in the store', () => {
  it('is taken off the screen, says so, and what is there is asked for', async () => {
    const { set, saves, downloads, screen } = openPage({ note: 1 })
    const outcome = set('note', 2)
    await saves[0].givesWay()
    expect(await outcome).toBe('gave way')
    expect(screen()).toEqual({ note: 1 })
    await downloads[0]({ note: 3 })
    expect(screen()).toEqual({ note: 3 })
  })
})

describe('downloads', () => {
  it('bring what other devices wrote, under the changes still on their way', async () => {
    const { copy, set, saves, downloads, screen } = openPage({ snacks: 1 })
    void copy.reload()
    set('snacks', 2)
    await downloads[0]({ snacks: 1, bento: 4 })
    expect(screen()).toEqual({ snacks: 2, bento: 4 })

    await saves[0].refuse() // and a failure does not lose them again
    expect(screen()).toEqual({ snacks: 1, bento: 4 })
  })

  it('that were asked for before a save ended do not undo it', async () => {
    const { copy, set, saves, downloads, screen } = openPage({ snacks: 1 })
    void copy.reload()
    set('snacks', 2)
    set('weight', 70)
    await saves[0].ok()
    await downloads[0]({ snacks: 1 })
    expect(screen()).toEqual({ snacks: 2, weight: 70 })

    await saves[1].ok()
    expect(downloads).toHaveLength(2) // the one that follows the last save
    await downloads[1]({ snacks: 2, weight: 70, bento: 4 })
    expect(screen()).toEqual({ snacks: 2, weight: 70, bento: 4 })
  })

  it('count in the order they were asked for, not in which they arrive', async () => {
    const { copy, downloads, screen } = openPage()
    void copy.reload()
    void copy.reload()
    await downloads[1]({ snacks: 2 })
    await downloads[0]({ snacks: 1 })
    expect(screen()).toEqual({ snacks: 2 })
  })

  it('are handed over as they came, for a backup file, also when the screen is ahead of them', async () => {
    const { copy, set, saves, downloads, screen } = openPage()
    const file = copy.reload()
    set('snacks', 1)
    await saves[0].ok()
    await downloads[0]({ weight: 70 })
    expect((await file).records.map((r) => r.value)).toEqual([70])
    expect(screen()).toEqual({ snacks: 1 })
  })

  it('that came in after a change was stored are not undone by a newer one to the same thing that fails', async () => {
    const { copy, set, saves, downloads, screen } = openPage()
    set('snacks', 1)
    set('weight', 70)
    const last = set('snacks', 2)
    await saves[0].ok()
    void copy.reload()
    await downloads[0]({ snacks: 9 }) // from another device
    await saves[1].ok()
    await saves[2].refuse()
    expect(await last).toBe('snacks 2 refused')
    expect(screen()).toEqual({ snacks: 9, weight: 70 })
  })

  it('from before an item was added do not take it off the screen again', async () => {
    const { copy, downloads, screen } = openPage()
    void copy.reload()
    copy.landed((data) => ({ ...data, records: stored({ walk: 1 }).records }))
    expect(screen()).toEqual({ walk: 1 })
    await downloads[0]({})
    expect(screen()).toEqual({ walk: 1 })
    await downloads[1]({ walk: 1, bento: 4 })
    expect(screen()).toEqual({ walk: 1, bento: 4 })
  })

  it('from before a restore do not undo it, and the next change starts from the restored data', async () => {
    const { copy, set, downloads, screen } = openPage({ snacks: 1 })
    void copy.reload()
    copy.adopt(stored({ weight: 70 }))
    await downloads[0]({ snacks: 1 })
    expect(screen()).toEqual({ weight: 70 })
    set('bento', 4)
    expect(screen()).toEqual({ weight: 70, bento: 4 })
  })
})
