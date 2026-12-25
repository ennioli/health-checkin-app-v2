import { expect, type Page } from '@playwright/test'
import { dayOffset, restoreHere, restoreSeed, seedBackup, seedRecord, showsDay } from '../e2e/seed'
import {
  closeMessage,
  comeBackTo,
  field,
  isPicked,
  loseTheAnswer,
  openOn,
  pick,
  recorded,
  refuseLater,
  setUp,
  snacks,
  turn,
} from './page'
import { cannotRun, test } from './server'

test.skip(cannotRun !== null, cannotRun ?? '')

const NOTE = {
  id: 'it-note',
  category: 'mind',
  name: '今日備註',
  dataType: 'text',
  presetKey: 'note',
  scoring: 'none',
  required: false,
}
const WEIGHT = {
  id: 'it-weight',
  name: '晨測體重',
  dataType: 'number',
  unit: 'kg',
  presetKey: 'weight_morning',
  scoring: 'recorded',
}
const note = (page: Page) => page.getByRole('textbox', { name: '今日備註' })

/** A tap as on an iPhone, where it leaves the focus in the field, so nothing tells the field it was left. */
const tap = (page: Page, name: string) => page.getByRole('button', { name }).dispatchEvent('click')

/** Presses the keys one by one, as a person does. */
const typeInto = (page: Page, name: string, keys: string) =>
  field(page, name).pressSequentially(keys, { delay: 100 })

for (const ms of [60, 300]) {
  test.describe(`on a connection where every answer takes ${ms} ms`, () => {
    test('numbers typed digit by digit are stored as typed', async ({ page, server }) => {
      await setUp(page)
      server.answersAfter = ms
      await typeInto(page, '晨測體重', '70.4')
      await typeInto(page, '早 收縮壓', '118')
      await server.quiet()

      expect(recorded(server.store())).toEqual({ 晨測體重: 70.4, 早: '118/80' })
      await expect(field(page, '晨測體重')).toHaveValue('70.4')
      await expect(field(page, '早 收縮壓')).toHaveValue('118')

      // The steppers go on from the typed number, also when the tap leaves the focus in the field.
      await field(page, '晨測體重').fill('71')
      for (let i = 0; i < 2; i++) await tap(page, '晨測體重 增加')
      await expect(field(page, '晨測體重')).toHaveValue('71.2')
      await server.quiet()
      expect(recorded(server.store())).toEqual({ 晨測體重: 71.2, 早: '118/80' })
    })

    test('a number deleted and typed again, with a zero after the point', async ({
      page,
      server,
    }) => {
      await setUp(page)
      server.answersAfter = ms
      const weight = field(page, '晨測體重')
      await typeInto(page, '晨測體重', '71')
      for (let i = 0; i < 2; i++) await weight.press('Backspace')
      await expect(weight).toHaveValue('')
      await server.quiet()
      expect(recorded(server.store())).toEqual({})

      await typeInto(page, '晨測體重', '70.05')
      await server.quiet()
      expect(recorded(server.store())).toEqual({ 晨測體重: 70.05 })
      await expect(weight).toHaveValue('70.05')
    })

    test('the second half of a blood pressure takes the first as typed, not its preset', async ({
      page,
      server,
    }) => {
      await setUp(page)
      server.answersAfter = ms
      await field(page, '早 收縮壓').fill('118')
      await field(page, '早 舒張壓').fill('75')
      await server.quiet()

      expect(recorded(server.store())).toEqual({ 早: '118/75' })
      await expect(field(page, '早 收縮壓')).toHaveValue('118')
      await expect(field(page, '早 舒張壓')).toHaveValue('75')
    })

    test('every tap on ＋ and − counts, quick ones and spaced ones', async ({ page, server }) => {
      await setUp(page)
      server.answersAfter = ms
      const plus = pick(page, '零食甜食 加一')
      for (let i = 0; i < 3; i++) await plus.click()
      await server.quiet()
      expect(recorded(server.store())).toEqual({ 零食甜食: 3 })

      for (let i = 0; i < 2; i++) await pick(page, '零食甜食 減一').click()
      await server.quiet()
      expect(recorded(server.store())).toEqual({ 零食甜食: 1 })

      for (let i = 0; i < 4; i++) {
        await plus.click()
        await page.waitForTimeout(ms + 100) // the download after the last tap is on its way
      }
      await server.quiet()
      expect(recorded(server.store())).toEqual({ 零食甜食: 5 })
      await expect(snacks(page)).toHaveText('5')
    })

    test('a reload for another device leaves what is being typed alone', async ({
      page,
      server,
    }) => {
      await openOn(page, server, seedBackup([WEIGHT, { id: 'it-bento', name: '便當達標' }]))
      server.answersAfter = ms
      await typeInto(page, '晨測體重', '70')
      await server.quiet()

      const today = dayOffset(0)
      await server.writeElsewhere(
        { op: 'putRecord', record: seedRecord('it-bento', today, 'gold') },
        { op: 'putRecord', record: seedRecord('it-weight', today, 65.5) },
      )
      await comeBackTo(page)
      await isPicked(page, '便當達標：完全') // the reload is in
      await expect(field(page, '晨測體重')).toHaveValue('70')

      await typeInto(page, '晨測體重', '.4')
      await server.quiet()
      expect(recorded(server.store())).toEqual({ 便當達標: 'gold', 晨測體重: 70.4 })
      await expect(field(page, '晨測體重')).toHaveValue('70.4')

      // Once it is left, the field follows the store again.
      await field(page, '晨測體重').blur()
      await server.writeElsewhere({
        op: 'putRecord',
        record: seedRecord('it-weight', today, 65.5),
      })
      await comeBackTo(page)
      await expect(field(page, '晨測體重')).toHaveValue('65.5')
    })

    test('維持現狀 tapped on several suggestions in a row is kept for each', async ({
      page,
      server,
    }) => {
      const names = ['伸展', '便當達標', '冥想']
      await openOn(page, server, seedBackup(names.map((name) => ({ id: name, name }))))
      server.answersAfter = ms
      for (const name of names) {
        const suggestion = page.locator('.banner', { hasText: name })
        await suggestion.getByRole('button', { name: '維持現狀' }).click()
      }
      await server.quiet()

      const { suggestionSnoozedUntil } = server.store().meta.settings!
      expect(Object.keys(suggestionSnoozedUntil).sort()).toEqual([...names].sort())
      await expect(page.locator('.banner')).toHaveCount(0)
    })
  })
}

test('two changes to one record reach the server in the order they were made', async ({
  page,
  server,
}) => {
  await setUp(page)
  await server.quiet()
  server.writesArriveAfter = [400] // the first one is held up on the way
  await pick(page, '伸展：完全').click()
  await pick(page, '伸展：大致').click()
  await server.quiet()

  expect(recorded(server.store())).toEqual({ 伸展: 'silver' })
  await isPicked(page, '伸展：大致')
})

test.describe('a write the server refuses', () => {
  const refused = (name: string) => `伺服器回 500，「${name}」沒有存到`

  test('says so, and the screen goes back to what is stored', async ({ page, server }) => {
    await setUp(page)
    await field(page, '晨測體重').fill('70.4')
    await pick(page, '零食甜食 加一').click()
    await server.quiet()

    server.refusesWith = 500
    await field(page, '晨測體重').fill('71.9')
    await expect(page.getByRole('alert')).toContainText(refused('晨測體重'))
    await expect(field(page, '晨測體重')).toHaveValue('70.4')
    await pick(page, '零食甜食 加一').click()
    await pick(page, '伸展：完全').click()
    await server.quiet()
    await expect(snacks(page)).toHaveText('1')
    await isPicked(page, '伸展：完全', false)
    await expect(page.getByRole('alert')).toContainText('伺服器回 500，「伸展」') // the newest first

    server.refusesWith = null
    await field(page, '晨測體重').fill('71.9')
    await server.quiet()
    await expect(field(page, '晨測體重')).toHaveValue('71.9')
    await expect(page.getByRole('alert')).toContainText('沒有存到') // the other two are still lost
    await closeMessage(page)
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(recorded(server.store())).toEqual({ 晨測體重: 71.9, 零食甜食: 1 })
  })

  test('in the middle of a number does not cost the digits typed so far', async ({
    page,
    server,
  }) => {
    await setUp(page)
    await server.quiet()
    server.refusesWith = 500
    await typeInto(page, '晨測體重', '7')
    await expect(page.getByRole('alert')).toContainText(refused('晨測體重'))
    server.refusesWith = null
    await typeInto(page, '晨測體重', '0.4')
    await server.quiet()

    expect(recorded(server.store())).toEqual({ 晨測體重: 70.4 })
    await expect(field(page, '晨測體重')).toHaveValue('70.4')
    await expect(page.getByRole('alert')).toHaveCount(0) // all of it is in
  })

  test('of a note: the words stay in the box, and are sent again when it is left', async ({
    page,
    server,
  }) => {
    await openOn(page, server, seedBackup([NOTE]))
    server.refusesWith = 500
    await note(page).fill('晚餐太晚吃')
    await expect(page.getByRole('alert')).toContainText(refused('今日備註'))
    await expect(note(page)).toHaveValue('晚餐太晚吃')
    expect(recorded(server.store())).toEqual({})

    server.refusesWith = null
    await note(page).blur()
    await server.quiet()
    expect(recorded(server.store())).toEqual({ 今日備註: '晚餐太晚吃' })
    await expect(page.getByRole('alert')).toHaveCount(0)

    // They are in, so the next ones are typed now: the last one wins, as for any note.
    const record = seedRecord('it-note', dayOffset(0), '七點前吃完')
    await server.writeElsewhere({ op: 'putRecord', record })
    await note(page).fill('晚餐太晚吃，明天早點')
    await note(page).blur()
    await server.quiet()
    expect(recorded(server.store())).toEqual({ 今日備註: '晚餐太晚吃，明天早點' })
  })

  test('of the first words of a note does not take back those typed since', async ({
    page,
    server,
  }) => {
    await openOn(page, server, seedBackup([NOTE]))
    server.refusesWith = 500
    server.answersAfter = 400
    await note(page).pressSequentially('晚餐')
    await page.waitForTimeout(800) // sent after a pause of 700 ms; the refusal is still on its way
    server.refusesWith = null
    await note(page).pressSequentially('太晚吃')
    await page.waitForTimeout(450) // it is in, and the next pause is not over yet
    expect(await note(page).inputValue()).toBe('晚餐太晚吃')
    await expect(page.getByRole('alert')).toContainText(refused('今日備註'))

    await page.waitForTimeout(700)
    await server.quiet()
    expect(recorded(server.store())).toEqual({ 今日備註: '晚餐太晚吃' })
  })

  test('of the first words of a note, with the next ones on their way: those bring them along, and nothing is called lost', async ({
    page,
    server,
  }) => {
    await openOn(page, server, seedBackup([NOTE]))
    await server.quiet()
    const refuse = await refuseLater(page)
    const onItsWay = page.waitForRequest('**/api/ops')
    await note(page).pressSequentially('晚餐')
    await onItsWay
    await note(page).pressSequentially('太晚吃')
    await note(page).blur()
    refuse()
    await expect.poll(() => recorded(server.store())).toEqual({ 今日備註: '晚餐太晚吃' })
    await server.quiet()
    await expect(note(page)).toHaveValue('晚餐太晚吃')
    await expect(page.getByRole('alert')).toHaveCount(0)
  })
})

test.describe('an entry for an item that was deleted on another device', () => {
  const [BENTO, STRETCH] = [
    { id: 'it-bento', name: '便當達標' },
    { id: 'it-stretch', name: '伸展' },
  ]
  const gone = (name: string) => `伺服器回 400，「${name}」沒有存到`

  for (const ms of [60, 300]) {
    test(`does not cost those made right after it, with answers after ${ms} ms`, async ({
      page,
      server,
    }) => {
      await openOn(page, server, seedBackup([WEIGHT, BENTO, STRETCH]))
      await server.quiet()
      await server.writeElsewhere({ op: 'deleteItemCascade', itemId: 'it-bento' })
      server.answersAfter = ms
      await pick(page, '便當達標：完全').click()
      await pick(page, '伸展：完全').click()
      await field(page, '晨測體重').fill('70.4')
      await server.quiet()

      expect(recorded(server.store())).toEqual({ 伸展: 'gold', 晨測體重: 70.4 })
      const picked = page.getByRole('button', { name: '便當達標：完全', pressed: true })
      await expect(picked).toHaveCount(0) // the whole item may be gone: a slow page has read the store again by now
      await isPicked(page, '伸展：完全')
      await expect(field(page, '晨測體重')).toHaveValue('70.4')
      await expect(page.getByRole('alert')).toContainText(gone('便當達標'))

      await comeBackTo(page) // now the page shows what the other device did; the message waits for him
      await expect(pick(page, '便當達標：完全')).toHaveCount(0)
      await isPicked(page, '伸展：完全')
      await expect(page.getByRole('alert')).toContainText(gone('便當達標'))
      await closeMessage(page)
      await expect(page.getByRole('alert')).toHaveCount(0)
    })
  }

  test('nor does a note, left with a tap on another item', async ({ page, server }) => {
    await openOn(page, server, seedBackup([NOTE, STRETCH]))
    await server.quiet()
    await server.writeElsewhere({ op: 'deleteItemCascade', itemId: 'it-note' })
    server.answersAfter = 60
    await note(page).fill('晚餐太晚吃')
    await pick(page, '伸展：完全').click()
    await server.quiet()
    expect(recorded(server.store())).toEqual({ 伸展: 'gold' })
    await expect(page.getByRole('alert')).toContainText(gone('今日備註'))
    await closeMessage(page)

    await comeBackTo(page) // the note's item goes from the page, and the words with it, without a second message
    await expect(note(page)).toHaveCount(0)
    await server.quiet()
    await expect(page.getByRole('alert')).toHaveCount(0)
  })
})

test.describe('a note that was not stored, and written again on another device', () => {
  const LONGER = '晚餐太晚吃，明天七點前吃完'
  const words = (store: Parameters<typeof recorded>[0]) => recorded(store)['今日備註']
  const otherNote = (page: Page) => page.getByRole('status')
  const putTogether = (page: Page) =>
    page.getByRole('button', { name: '把兩段合起來' }).first().click()
  const fromThePhone = (text: string, itemId = 'it-note') => ({
    op: 'putRecord',
    record: seedRecord(itemId, dayOffset(0), text),
  })
  const [, month, day] = dayOffset(0).split('-').map(Number)
  const DIARY = { ...NOTE, id: 'it-diary', name: '感恩日記', presetKey: undefined }

  test.beforeEach(async ({ page, server }) => {
    await openOn(page, server, seedBackup([NOTE, DIARY, { id: 'it-stretch', name: '伸展' }]))
    await server.quiet()
    await page.route('**/api/**', (route) => route.abort()) // no Tailscale here
    await note(page).fill('晚餐太晚吃')
    await expect(page.getByRole('alert')).toContainText('沒有存到')
    await server.writeElsewhere(fromThePhone(LONGER))
  })

  for (const how of ['reload', 'close', 'navigate'] as const) {
    test(`stays as it is there when this page goes away (${how})`, async ({ page, server }) => {
      await page.unroute('**/api/**')
      if (how === 'reload') await page.reload()
      else if (how === 'close') await page.close()
      else await page.goto('about:blank')
      await server.quiet()
      expect(words(server.store())).toBe(LONGER)
      if (how === 'reload') await expect(note(page)).toHaveValue(LONGER)
    })
  }

  test('stays as it is there when this page comes back, and is shown beside his words until he puts the two together', async ({
    page,
    server,
  }) => {
    await turn(page, 'hidden')
    await page.unroute('**/api/**')
    await turn(page, 'visible')
    await server.quiet()
    expect(words(server.store())).toBe(LONGER)
    await expect(note(page)).toHaveValue('晚餐太晚吃')

    await note(page).pressSequentially('了') // the old words with one more: still not newer than those from there
    await page.waitForTimeout(1000)
    await server.quiet()
    expect(words(server.store())).toBe(LONGER)
    await expect(note(page)).toHaveValue('晚餐太晚吃了')

    await note(page).blur()
    await server.quiet()
    await expect(note(page)).toHaveValue('晚餐太晚吃了')
    await expect(otherNote(page)).toContainText('別台已經改過這則備註')
    await expect(otherNote(page)).toContainText(LONGER)
    expect(words(server.store())).toBe(LONGER)
    await expect(page.getByRole('alert')).toContainText('你打的字還在那一格') // he may be elsewhere on the page
    await expect(page.getByRole('alert')).not.toContainText('重新整理') // that would cost him his words

    const both = `${LONGER}\n晚餐太晚吃了`
    await putTogether(page)
    await expect(note(page)).toHaveValue(both)
    await expect(otherNote(page)).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await server.quiet()
    expect(words(server.store())).toBe(both)

    // From here on it is a note like any other: what is typed last is what is stored.
    await server.writeElsewhere(fromThePhone('七點前吃完'))
    await note(page).fill(`${both}。`)
    await note(page).blur()
    await server.quiet()
    expect(words(server.store())).toBe(`${both}。`)
  })

  test('is all he sees when it holds his words anyway', async ({ page, server }) => {
    await note(page).blur()
    await page.unroute('**/api/**')
    await comeBackTo(page)
    await expect(note(page)).toHaveValue(LONGER)
    await expect(otherNote(page)).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(words(server.store())).toBe(LONGER)
  })

  test('is not written over when it is changed there once more before he puts the two together', async ({
    page,
    server,
  }) => {
    await page.unroute('**/api/**')
    await note(page).fill('明天早點睡')
    await note(page).blur()
    await expect(otherNote(page)).toContainText(LONGER)
    await server.quiet()
    await server.writeElsewhere(fromThePhone('明天去游泳'))
    await putTogether(page)
    await expect(otherNote(page)).toContainText('明天去游泳')
    await expect(note(page)).toHaveValue(`${LONGER}\n明天早點睡`)
    expect(words(server.store())).toBe('明天去游泳')
    await putTogether(page)
    await server.quiet()
    expect(words(server.store())).toBe(`明天去游泳\n${LONGER}\n明天早點睡`)
  })

  test('and his words are both there again after a look at another day', async ({
    page,
    server,
  }) => {
    await page.unroute('**/api/**')
    await note(page).fill('明天早點睡')
    await note(page).blur()
    await expect(otherNote(page)).toContainText(LONGER)
    await pick(page, '前一天').click()
    await expect(note(page)).toHaveValue('')
    await expect(otherNote(page)).toHaveCount(0)
    await pick(page, '後一天').click()
    await expect(note(page)).toHaveValue('明天早點睡')
    await expect(otherNote(page)).toContainText(LONGER)
    await putTogether(page)
    await server.quiet()
    expect(words(server.store())).toBe(`${LONGER}\n明天早點睡`)
  })

  test('keeps his words from getting lost while he looks at another day: the message says where they are, and does not ask for a reload', async ({
    page,
    server,
  }) => {
    await note(page).fill('明天早點睡')
    await pick(page, '前一天').click()
    await page.unroute('**/api/**')
    const alert = page.getByRole('alert')
    // They go out again whenever he comes back to the page, though not while they are still on their way.
    await expect(async () => {
      await comeBackTo(page)
      const there = `別台已經改過 ${month}/${day} 的「今日備註」`
      await expect(alert).toContainText(there, { timeout: 1000 })
    }).toPass()
    await expect(alert).not.toContainText('重新整理')
    await server.quiet()
    await pick(page, '後一天').click()
    await expect(alert).toContainText('別台已經改過「今日備註」')
    await expect(note(page)).toHaveValue('明天早點睡')
    await expect(otherNote(page)).toContainText(LONGER)
    await putTogether(page)
    await expect(alert).toHaveCount(0)
    await server.quiet()
    expect(words(server.store())).toBe(`${LONGER}\n明天早點睡`)
  })

  test('is news to him when he has closed the message that his words were not stored: another entry that is lost does not ask him to reload', async ({
    page,
    server,
  }) => {
    const alert = page.getByRole('alert')
    await note(page).fill('明天早點睡')
    await pick(page, '前一天').click()
    await expect(alert).toContainText(`${month}/${day} 的「今日備註」沒有存到`)
    await closeMessage(page)
    await page.unroute('**/api/**')
    const there = `別台已經改過 ${month}/${day} 的「今日備註」`
    await expect(async () => {
      await comeBackTo(page)
      await expect(alert).toContainText(there, { timeout: 1000 })
    }).toPass({ timeout: 15_000 })
    server.refusesWith = 500
    await pick(page, '伸展：完全').click()
    await expect(alert).toContainText('另有 1 筆沒有存到')
    await expect(alert).toContainText(there)
    await expect(alert).not.toContainText('重新整理')
  })

  test('comes first when something else is lost after it, until he has put the two together', async ({
    page,
    server,
  }) => {
    await page.unroute('**/api/**')
    await note(page).fill('明天早點睡')
    await note(page).blur()
    await expect(otherNote(page)).toContainText(LONGER)
    await server.quiet()
    server.refusesWith = 500
    await pick(page, '伸展：完全').click()
    const alert = page.getByRole('alert')
    await expect(alert).toContainText('另有 1 筆沒有存到')
    await expect(alert).toContainText('別台已經改過「今日備註」')
    await expect(alert).not.toContainText('重新整理')
    server.refusesWith = null
    await putTogether(page)
    await expect(alert).toContainText('伺服器回 500，「伸展」沒有存到；重新整理後再做一次。')
  })

  test('and a second one as well: the message goes on until both are put together', async ({
    page,
    server,
  }) => {
    const diary = page.getByRole('textbox', { name: '感恩日記' })
    await note(page).fill('明天早點睡')
    await diary.fill('晚風')
    await diary.blur()
    await expect(page.getByRole('alert')).toContainText('「感恩日記」')
    await server.writeElsewhere(fromThePhone('家人', 'it-diary'))
    await page.unroute('**/api/**')
    await comeBackTo(page)
    await expect(otherNote(page)).toHaveCount(2)
    for (const left of [1, 0]) {
      await putTogether(page)
      await expect(otherNote(page)).toHaveCount(left)
      await server.quiet()
      if (left === 1) {
        await expect(page.getByRole('alert')).toContainText(
          /別台已經改過「.*」，你打的字還在那一格/,
        )
        await expect(page.getByRole('alert')).not.toContainText('重新整理')
      }
    }
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(recorded(server.store())).toEqual({
      今日備註: `${LONGER}\n明天早點睡`,
      感恩日記: '家人\n晚風',
    })
  })

  test('makes his words wait: while he looks at another day they are not sent over and over', async ({
    page,
    server,
  }) => {
    await page.unroute('**/api/**')
    await note(page).fill('明天早點睡')
    await pick(page, '前一天').click() // they go out once more, and give way
    await server.quiet()
    const writes: string[] = []
    page.on('request', (request) => request.method() === 'POST' && writes.push(request.url()))
    await comeBackTo(page)
    await server.quiet()
    expect(writes).toEqual([])
    await pick(page, '後一天').click()
    await expect(note(page)).toHaveValue('明天早點睡')
    await expect(otherNote(page)).toContainText(LONGER)
    expect(words(server.store())).toBe(LONGER)
  })
})

test('a note that was not stored is there again after a look at another day, and goes in by itself', async ({
  page,
  server,
}) => {
  await openOn(page, server, seedBackup([NOTE]))
  await server.quiet()
  await page.route('**/api/**', (route) => route.abort())
  await note(page).fill('晚餐太晚吃')
  await note(page).blur()
  await expect(page.getByRole('alert')).toContainText('沒有存到')
  await pick(page, '前一天').click()
  await expect(note(page)).toHaveValue('')
  await page.unroute('**/api/**')
  await pick(page, '後一天').click()
  await expect(note(page)).toHaveValue('晚餐太晚吃')
  await expect.poll(() => recorded(server.store())).toEqual({ 今日備註: '晚餐太晚吃' })
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a note that was not stored in the evening goes in under its own day the next morning', async ({
  page,
  server,
}) => {
  const [evening, morning] = [dayOffset(1), dayOffset(0)]
  await page.clock.install({ time: new Date(`${evening}T22:00:00`) })
  await openOn(page, server, seedBackup([NOTE]))
  await server.quiet()
  await page.route('**/api/**', (route) => route.abort())
  await note(page).fill('晚餐太晚吃')
  await expect(page.getByRole('alert')).toContainText('沒有存到')
  await page.unroute('**/api/**')
  await page.clock.setSystemTime(new Date(`${morning}T08:00:00`))
  await comeBackTo(page) // and with that the page goes on to the new day
  await showsDay(page, morning)
  await expect(note(page)).toHaveValue('')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await server.quiet()
  const { records } = server.store()
  expect(Object.values(records).map(({ key, value }) => [key, value])).toEqual([
    [`${evening}|it-note`, '晚餐太晚吃'],
  ])
})

test('a note that waits to be put together overnight: in the morning the message says that it is the one of the day before', async ({
  page,
  server,
}) => {
  const [evening, morning] = [dayOffset(1), dayOffset(0)]
  const [, month, day] = evening.split('-').map(Number)
  await page.clock.install({ time: new Date(`${evening}T22:00:00`) })
  await openOn(page, server, seedBackup([NOTE]))
  await server.quiet()
  await page.route('**/api/**', (route) => route.abort())
  await note(page).fill('晚餐太晚吃')
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('沒有存到')
  await server.writeElsewhere({
    op: 'putRecord',
    record: seedRecord('it-note', evening, '去游泳'),
  })
  await page.unroute('**/api/**')
  await note(page).blur()
  await expect(alert).toContainText('別台已經改過「今日備註」')

  await page.clock.setSystemTime(new Date(`${morning}T08:00:00`))
  await comeBackTo(page)
  await showsDay(page, morning)
  await expect(note(page)).toHaveValue('') // 「那一格」 is not this one
  await expect(alert).toContainText(`別台已經改過 ${month}/${day} 的「今日備註」`)
  await expect(alert).not.toContainText('重新整理')
  await pick(page, '前一天').click()
  await expect(alert).toContainText('別台已經改過「今日備註」')
  await expect(note(page)).toHaveValue('晚餐太晚吃')
  await page.getByRole('button', { name: '把兩段合起來' }).click()
  await expect(alert).toHaveCount(0)
  await server.quiet()
  expect(recorded(server.store())).toEqual({ 今日備註: '去游泳\n晚餐太晚吃' })
})

test('a note that was not stored goes in when the page is closed, if nobody wrote it since', async ({
  page,
  server,
}) => {
  const [today, before] = [dayOffset(0), '今天很累']
  await openOn(
    page,
    server,
    seedBackup([NOTE], { [today]: { 'it-note': seedRecord('it-note', today, before) } }),
  )
  await server.quiet()
  await page.route('**/api/**', (route) => route.abort())
  await note(page).fill(`${before}，晚餐太晚吃`)
  await expect(page.getByRole('alert')).toContainText('沒有存到')
  await page.unroute('**/api/**')
  await page.close()
  await server.quiet()
  expect(recorded(server.store())).toEqual({ 今日備註: `${before}，晚餐太晚吃` })
})

test('a note that was not stored does not grow with every look at the app, and goes in when the page is reloaded', async ({
  page,
  server,
}) => {
  const words = '晚餐太晚吃，明天七點前吃完。'.repeat(21) // about 300 characters
  await openOn(page, server, seedBackup([NOTE]))
  await server.quiet()
  const sent: number[] = []
  await page.route('**/api/**', (route) => {
    if (route.request().method() === 'POST') sent.push(route.request().postDataBuffer()!.length)
    return route.abort() // no Tailscale here
  })
  await note(page).fill(words)
  await expect(page.getByRole('alert')).toContainText('沒有存到')
  for (let looks = 1; looks <= 40; looks++) {
    await turn(page, 'hidden')
    await expect.poll(() => sent.length).toBeGreaterThan(looks)
    await turn(page, 'visible')
  }
  expect(sent.at(-1)).toBe(sent[1]) // a request of over 32 KB would not outlive the page
  await page.unroute('**/api/**')
  await page.reload()
  await server.quiet()
  expect(recorded(server.store())).toEqual({ 今日備註: words })
})

test.describe('the screen is locked while entries are on their way', () => {
  const [BENTO, STRETCH] = [
    { id: 'it-bento', name: '便當達標' },
    { id: 'it-stretch', name: '伸展' },
  ]
  const onThePhone = (itemId: string, value: unknown) => ({
    op: 'putRecord',
    record: seedRecord(itemId, dayOffset(0), value),
  })

  test('what is corrected on another device meanwhile stays corrected', async ({
    page,
    server,
  }) => {
    await openOn(page, server, seedBackup([WEIGHT, BENTO, STRETCH]))
    await server.quiet()
    server.answersAfter = 2500
    await pick(page, '伸展：完全').click()
    await pick(page, '便當達標：完全').click()
    await field(page, '晨測體重').pressSequentially('70.4', { delay: 30 })
    await turn(page, 'hidden')
    await expect
      .poll(() => recorded(server.store()), { timeout: 2000 })
      .toEqual({ 伸展: 'gold', 便當達標: 'gold', 晨測體重: 70.4 })
    await server.writeElsewhere(onThePhone('it-bento', 'bronze'), onThePhone('it-weight', 71.9))
    await turn(page, 'visible')
    await field(page, '晨測體重').blur()
    await page.waitForTimeout(3000)
    server.answersAfter = 0
    await server.quiet()

    expect(recorded(server.store())).toEqual({ 伸展: 'gold', 便當達標: 'bronze', 晨測體重: 71.9 })
    await comeBackTo(page)
    await isPicked(page, '便當達標：部分')
    await expect(field(page, '晨測體重')).toHaveValue('71.9')
  })

  test('a tap made after it is opened again lands on top of them', async ({ page, server }) => {
    await openOn(page, server, seedBackup([STRETCH]))
    await server.quiet()
    server.writesArriveAfter = [400, 2500]
    await pick(page, '伸展：大致').click()
    await pick(page, '伸展：部分').click()
    await comeBackTo(page)
    await pick(page, '伸展：完全').click()
    await server.quiet()
    expect(recorded(server.store())).toEqual({ 伸展: 'gold' })
    await isPicked(page, '伸展：完全')
  })
})

for (const how of ['reload', 'close', 'navigate'] as const) {
  test(`what was entered just before the page goes away (${how}) is stored`, async ({
    page,
    server,
  }) => {
    await openOn(page, server, seedBackup([WEIGHT, NOTE]))
    server.answersAfter = 300 // the last digits are still waiting for the answer to the first
    await field(page, '晨測體重').pressSequentially('70.4', { delay: 20 })
    await note(page).pressSequentially('hello', { delay: 20 })
    if (how === 'reload') await page.reload()
    else if (how === 'close') await page.close()
    else await page.goto('about:blank')

    await server.quiet()
    expect(recorded(server.store())).toEqual({ 晨測體重: 70.4, 今日備註: 'hello' })
  })
}

test('what was typed just before the screen is locked does not wait for the answer to the last write', async ({
  page,
  server,
}) => {
  await openOn(page, server, seedBackup([WEIGHT, NOTE]))
  server.answersAfter = 3000
  await field(page, '晨測體重').pressSequentially('70')
  await note(page).fill('hello')
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect
    .poll(() => recorded(server.store()), { timeout: 1500 })
    .toEqual({ 晨測體重: 70, 今日備註: 'hello' })
})

test('a note too long for a request that outlives its page is stored all the same', async ({
  page,
  server,
}) => {
  await openOn(page, server, seedBackup([NOTE]))
  const long = '很長的備註'.repeat(5000) // 75 KB; browsers refuse such a request above 64 KB
  await note(page).fill(long)
  await note(page).blur()
  await server.quiet()
  expect(recorded(server.store())).toEqual({ 今日備註: long })
})

test('a note and a number stay with the day they were typed on', async ({ page, server }) => {
  const [today, yesterday] = [dayOffset(0), dayOffset(1)]
  await openOn(
    page,
    server,
    seedBackup([WEIGHT, NOTE], {
      [yesterday]: {
        'it-weight': seedRecord('it-weight', yesterday, 71.2),
        'it-note': seedRecord('it-note', yesterday, '昨天的備註'),
      },
    }),
  )
  await typeInto(page, '晨測體重', '70.4')
  await tap(page, '前一天')
  await expect(field(page, '晨測體重')).toHaveValue('71.2')
  await tap(page, '後一天')
  await note(page).fill('今天寫的')
  await tap(page, '前一天')
  await expect(note(page)).toHaveValue('昨天的備註')
  await page.waitForTimeout(1000) // past the pause after which a note is stored

  await server.quiet()
  const { records } = server.store()
  expect(Object.fromEntries(Object.values(records).map((r) => [r.key, r.value]))).toEqual({
    [`${yesterday}|it-weight`]: 71.2,
    [`${yesterday}|it-note`]: '昨天的備註',
    [`${today}|it-weight`]: 70.4,
    [`${today}|it-note`]: '今天寫的',
  })
})

test('deleting an item takes a check-in that was still on its way with it', async ({
  page,
  server,
}) => {
  await openOn(page, server, seedBackup([WEIGHT, { id: 'it-bento', name: '便當達標' }]))
  server.writesArriveAfter = [1500]
  await pick(page, '便當達標：完全').click()
  await page.getByRole('button', { name: '選單' }).click()
  await page.getByRole('button', { name: /計畫（項目與標準）/ }).click()
  page.once('dialog', (dialog) => dialog.accept())
  const card = page.locator('.card').filter({ has: page.getByText('便當達標', { exact: true }) })
  await card.getByRole('button', { name: '刪除' }).click()
  await expect(card).toHaveCount(0)
  await server.quiet()

  const { items, records } = server.store()
  expect(Object.keys(items)).toEqual(['it-weight'])
  expect(records).toEqual({})
})

test('a restore replaces a check-in that was still on its way as well', async ({
  page,
  server,
}) => {
  await setUp(page)
  await server.quiet()
  server.writesArriveAfter = [2500]
  await pick(page, '伸展：完全').click()
  await restoreHere(page, seedBackup([{ id: 'it-bento', name: '便當達標' }]))
  await server.quiet()
  expect(server.store().records).toEqual({})
})

test('a restore brings its own settings, not those the page had before', async ({
  page,
  server,
}) => {
  const suggestionSnoozedUntil = { 'it-stretch': dayOffset(-7) }
  const backup = seedBackup([
    { id: 'it-stretch', name: '伸展' },
    { id: 'it-bento', name: '便當達標' },
  ])
  await restoreSeed(page, { ...backup, settings: { ...backup.settings, suggestionSnoozedUntil } })

  await expect(page.locator('.banner', { hasText: '便當達標' })).toBeVisible()
  await expect(page.locator('.banner', { hasText: '伸展' })).toHaveCount(0)
  expect(server.store().meta.settings).toMatchObject({ onboarded: true, suggestionSnoozedUntil })
})

test.describe('his own words, sent in more than one go, are not taken for a newer note', () => {
  for (const how of ['leaves the box', 'closes the page'] as const) {
    test(`refused once, then on a slow connection he writes on and ${how}`, async ({
      page,
      server,
    }) => {
      await openOn(page, server, seedBackup([NOTE]))
      await server.quiet()
      server.refusesWith = 500
      await note(page).pressSequentially('晚餐')
      await expect(page.getByRole('alert')).toContainText('沒有存到')
      server.refusesWith = null
      server.answersAfter = 800
      const onItsWay = page.waitForRequest('**/api/ops')
      await note(page).pressSequentially('太晚吃')
      await onItsWay
      await note(page).pressSequentially('，明天早點')
      if (how === 'leaves the box') await note(page).blur()
      else await page.close()
      await expect
        .poll(() => recorded(server.store()), { timeout: 5000 })
        .toEqual({ 今日備註: '晚餐太晚吃，明天早點' })
      await server.quiet()
      if (how === 'leaves the box') await expect(note(page)).toHaveValue('晚餐太晚吃，明天早點')
    })
  }

  for (const [what, then] of [
    ['writes on', '晚餐太晚吃，明天早點'],
    ['takes them away', ''],
  ] as const) {
    test(`stored, but the answer is lost, and he ${what}`, async ({ page, server }) => {
      await openOn(page, server, seedBackup([NOTE]))
      await server.quiet()
      await loseTheAnswer(page)
      await note(page).pressSequentially('晚餐太晚吃')
      await expect(page.getByRole('alert')).toContainText('沒有存到')
      expect(recorded(server.store())).toEqual({ 今日備註: '晚餐太晚吃' })

      await note(page).fill(then)
      await note(page).blur()
      await expect
        .poll(() => recorded(server.store()), { timeout: 5000 })
        .toEqual(then ? { 今日備註: then } : {})
      await server.quiet()
      await expect(note(page)).toHaveValue(then)
    })
  }
})
