import { describe, expect, it } from 'vitest'
import { lostMessage, type LostEntry } from './lost-message'

const DAY = '2026-12-25'
const EVE = '2026-12-24'

const entry = (item: string, rest: Partial<LostEntry> = {}): LostEntry => ({
  what: '「」',
  item,
  day: DAY,
  status: 500,
  ...rest,
})
/** As the page shows it where there is room; the texts after it say less, for where there is not. */
const full = (...lost: LostEntry[]) => lostMessage(lost, DAY)[0]

describe('the message about entries that were not stored', () => {
  it('names the one there is, after what went wrong', () => {
    expect(full(entry('伸展'))).toBe('伺服器回 500，「伸展」沒有存到；重新整理後再做一次。')
    expect(full(entry('伸展', { status: undefined }))).toBe(
      '連不上 Mac Studio：這台裝置的 Tailscale 有開嗎？「伸展」沒有存到。',
    )
    expect(full(entry('散步', { what: '新增的「」', day: undefined }))).toBe(
      '伺服器回 500，新增的「散步」沒有存到；重新整理後再做一次。',
    )
    expect(full({ what: '設定', status: 500 })).toBe(
      '伺服器回 500，設定沒有存到；重新整理後再做一次。',
    )
  })

  it('says for which day, when that is not the day on the screen', () => {
    expect(full(entry('伸展', { day: EVE }))).toContain('，12/24 的「伸展」沒有存到')
  })

  it('names all there are, those of the day on the screen first, or says how many', () => {
    const lost = [
      entry('冥想'),
      entry('肌力', { day: EVE }),
      entry('便當達標', { day: EVE }),
      entry('伸展'),
    ]
    const [first, ...others] = lostMessage(lost, DAY)
    expect(first).toContain('，「冥想」、「伸展」、12/24 的「肌力」、「便當達標」沒有存到')
    expect(others[0]).toContain('，「冥想」等 4 筆沒有存到')
    expect(others.at(-1)).toBe('伺服器回 500，4 筆沒有存到；重新整理後再做一次。')
  })

  it('does not ask him to reload while words wait in a box: they could get lost by that', () => {
    const note = entry('今日備註', { words: true })
    expect(full(note)).toBe('伺服器回 500，「今日備註」沒有存到；你打的字還在那一格。')
    for (const lost of [[note], [note, entry('伸展')], [entry('伸展'), note]]) {
      for (const text of lostMessage(lost, DAY)) expect(text).not.toContain('重新整理')
    }
    // Nor when it is a note he has closed the message about.
    expect(lostMessage([entry('伸展')], DAY, true)[0]).toBe(
      '伺服器回 500，「伸展」沒有存到；再做一次。',
    )
  })

  it('has a shorter text at hand for a name that is too long', () => {
    const texts = lostMessage([entry('每天晚上十點以前把手機放到客廳充電', { day: EVE })], DAY)
    const lengths = texts.map((text) => text.length)
    expect(lengths).toEqual([...lengths].sort((a, b) => b - a))
    expect(texts.at(-1)).toBe('伺服器回 500，12/24 的「每天晚上…」沒有存到；重新整理後再做一次。')
  })

  it('has no name for an item that is gone: another device deleted it, and this page knows that by now', () => {
    expect(full({ what: '「」', day: DAY, status: 400 })).toContain('，打卡沒有存到')
    expect(full({ what: '「」的新標準', status: 400 })).toContain('，新標準沒有存到')
  })

  it('does not take a name for more than a name', () => {
    expect(full(entry("$& $' $1"))).toContain("「$& $' $1」沒有存到")
  })
})

describe('a note that another device has written since', () => {
  const clash = entry('今日備註', { words: true, clash: true })

  it('comes before everything else, whatever was lost after it, and never asks him to reload', () => {
    expect(full(clash)).toBe('別台已經改過「今日備註」，你打的字還在那一格，請把兩段合起來。')
    for (const lost of [
      [clash, entry('伸展')],
      [entry('伸展', { status: undefined }), clash],
      [{ what: '還原', unsure: true }, clash],
    ]) {
      expect(full(...lost)).toBe('別台已經改過「今日備註」，請把兩段合起來；另有 1 筆沒有存到。')
      for (const text of lostMessage(lost, DAY)) expect(text).not.toContain('重新整理')
    }
  })

  it('says for which day, when the box on the screen is that of another', () => {
    expect(full({ ...clash, day: EVE })).toBe(
      '別台已經改過 12/24 的「今日備註」，你打的字還在那一格，請把兩段合起來。',
    )
  })

  it('is one of two: the one on the screen is the one to begin with', () => {
    const lastNight = { ...clash, day: EVE }
    expect(full(lastNight, clash)).toContain('別台已經改過「今日備註」')
    expect(full(lastNight, { ...clash, day: '2026-12-23' })).toContain('改過 12/24 的「今日備註」')
  })
})

it('a full replace without an answer: nobody knows, and nobody says that it was not stored', () => {
  const unsure = { what: '還原', unsure: true }
  for (const text of [
    ...lostMessage([unsure], DAY),
    ...lostMessage([entry('伸展'), unsure], DAY),
  ]) {
    expect(text).toMatch(/^連不上 Mac Studio.*不確定資料換掉了沒有；連上後重新整理看看。$/)
  }
  expect(full({ what: '還原', status: 500 })).toContain('還原沒有存到')
})
