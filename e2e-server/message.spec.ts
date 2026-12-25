import { expect, type Locator, type Page, type Route } from '@playwright/test'
import { dayOffset, openPlan, seedBackup, seedRecord } from '../e2e/seed'
import {
  closeMessage,
  comeBackTo,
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
import { cannotRun, test, type CheckinServer } from './server'

test.skip(cannotRun !== null, cannotRun ?? '')

const message = (page: Page) => page.getByRole('alert')
const top = async (what: Locator) => (await what.boundingBox())!.y
const bottom = async (what: Locator) => {
  const { y, height } = (await what.boundingBox())!
  return y + height
}

test.describe('the message about an entry that was not stored', () => {
  test.beforeEach(async ({ page, server }) => {
    await setUp(page)
    await server.quiet()
    server.refusesWith = 500
  })

  test('is in sight wherever he is on the page, moves nothing there, and stays until he closes it', async ({
    page,
    server,
  }) => {
    await page.setViewportSize({ width: page.viewportSize()!.width, height: 500 })
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    const meditation = pick(page, '冥想：完全')
    const before = await top(meditation)
    const hasNotMoved = async () =>
      expect(Math.abs((await top(meditation)) - before)).toBeLessThanOrEqual(1) // Safari scrolls whole pixels
    await meditation.click()
    await expect(message(page)).toContainText('沒有存到')
    await expect(message(page)).toBeInViewport({ ratio: 1 })
    await hasNotMoved()

    server.refusesWith = null
    await meditation.click()
    await isPicked(page, '冥想：完全')
    await server.quiet()
    await expect(message(page)).toContainText('沒有存到')
    await closeMessage(page)
    await expect(message(page)).toHaveCount(0)
    await hasNotMoved()
  })

  test('covers neither the top of a page, nor the menu, nor a dialog', async ({ page }) => {
    await pick(page, '伸展：完全').click()
    await expect(message(page)).toBeVisible()
    await page.evaluate(() => window.scrollTo(0, 0))
    const clear = async (what: Locator) =>
      expect(await top(what)).toBeGreaterThanOrEqual(await bottom(message(page)))
    await clear(page.locator('.topbar'))

    await page.getByRole('button', { name: '選單', exact: true }).click()
    await clear(page.getByRole('button', { name: '關閉選單' }))
    await page.getByRole('button', { name: '關閉選單' }).click()

    await openPlan(page)
    await clear(page.getByRole('button', { name: '返回' }))
    await page.getByRole('button', { name: '編輯標準' }).first().click()
    await clear(page.locator('.dialog'))
  })
})

test.describe('an entry that was stored, though its answer never got back', () => {
  test.beforeEach(async ({ page, server }) => {
    await setUp(page)
    await server.quiet()
  })

  /** On a phone that is locked right after the tap, for one. */
  const comesBackAfter = async (page: Page, tap: () => Promise<void>, what: string) => {
    await loseTheAnswer(page)
    await tap()
    await expect(message(page)).toContainText(`${what}沒有存到`)
    await comeBackTo(page)
  }

  test('a badge is on when he comes back, and nothing says any more that it was lost', async ({
    page,
    server,
  }) => {
    const gold = pick(page, '伸展：完全')
    await comesBackAfter(page, () => gold.click(), '「伸展」')
    await isPicked(page, '伸展：完全')
    await expect(message(page)).toHaveCount(0)

    await comesBackAfter(page, () => gold.click(), '「伸展」') // the same for one that is taken back
    await isPicked(page, '伸展：完全', false)
    await expect(message(page)).toHaveCount(0)
    expect(recorded(server.store())).toEqual({})
  })

  test('a tap on ＋ counts once, and is not asked for again', async ({ page, server }) => {
    await comesBackAfter(page, () => pick(page, '零食甜食 加一').click(), '「零食甜食」')
    await expect(snacks(page)).toHaveText('1')
    await expect(message(page)).toHaveCount(0)
    expect(recorded(server.store())).toEqual({ 零食甜食: 1 })
  })

  test('an item added to the plan is there, and is not asked for again', async ({ page }) => {
    await openPlan(page)
    const add = page.getByRole('button', { name: '＋ 今日備註' })
    await comesBackAfter(page, () => add.click(), '新增的「今日備註」')
    await expect(page.locator('.item-name', { hasText: '今日備註' })).toBeVisible()
    await expect(message(page)).toHaveCount(0)
  })
})

test('the first of three quick taps on ＋ is refused: the last one brings it along, and nothing is called lost', async ({
  page,
  server,
}) => {
  await setUp(page)
  await server.quiet()
  const refuse = await refuseLater(page)
  for (let i = 0; i < 3; i++) await pick(page, '零食甜食 加一').click()
  refuse()
  await expect.poll(() => recorded(server.store())).toEqual({ 零食甜食: 3 })
  await server.quiet()
  await expect(snacks(page)).toHaveText('3')
  await expect(message(page)).toHaveCount(0)
})

test('two taps on ＋ and the phone is locked: both are lost, the second one first, and the message stays', async ({
  page,
  server,
}) => {
  await setUp(page)
  await server.quiet()
  const held: Route[] = []
  await page.route('**/api/ops', (route) => void held.push(route))
  await pick(page, '零食甜食 加一').click()
  await expect.poll(() => held.length).toBe(1)
  await pick(page, '零食甜食 加一').click()
  await turn(page, 'hidden') // that one is sent at once
  await expect.poll(() => held.length).toBe(2)
  for (const route of held.reverse()) {
    await route.abort()
    await expect(message(page)).toContainText('「零食甜食」沒有存到')
  }
  await expect(snacks(page)).toHaveText('0')
  await page.unroute('**/api/ops')
  await turn(page, 'visible')
  await server.quiet()
  await expect(message(page)).toContainText('「零食甜食」沒有存到')
  expect(recorded(server.store())).toEqual({})
})

for (const [how, slowly] of [
  ['each by itself', []],
  ['both in one request', [500, 500]],
] as Array<[string, number[]]>) {
  test(`the halves of a blood pressure are refused, ${how}, and then one digit goes in: the message stays, as the other number is not his`, async ({
    page,
    server,
  }) => {
    const half = (which: string) => page.getByRole('spinbutton', { name: `早 ${which}` })
    await setUp(page)
    await server.quiet()
    server.refusesWith = 502
    server.writesArriveAfter = slowly
    await half('收縮壓').pressSequentially('138')
    if (slowly.length === 0) await server.quiet()
    await half('舒張壓').fill('8') // over the 80 that stands there while the first number is on its way
    await expect(message(page)).toContainText('血壓「早」沒有存到')
    await server.quiet()
    server.refusesWith = null
    await half('舒張壓').pressSequentially('5')
    await expect.poll(() => recorded(server.store())).toEqual({ 早: '120/85' })
    await server.quiet()
    await expect(message(page)).toContainText('「早」沒有存到')
  })
}

test.describe('the message names what was not stored, on no more than two lines of a phone', () => {
  const [, month, day] = dayOffset(0).split('-').map(Number)
  const TODAY = `${month}/${day}`
  const NOTE = { id: 'it-note', name: '今日備註', dataType: 'text', category: 'mind' }
  const TOO_LONG = '每天晚上十點以前把手機放到客廳充電'
  const names = ['伸展', '便當達標', '今日平靜程度', '08:00 ±15 分起床', TOO_LONG]

  const says = async (page: Page, text: string | RegExp) => {
    await expect(message(page)).toContainText(text)
    const lines = await message(page)
      .locator('span')
      .evaluate((text) => text.clientHeight / parseFloat(getComputedStyle(text).lineHeight))
    expect([1, 2]).toContain(Math.round(lines))
  }
  const BEGINS = { refused: '伺服器回 500，', offline: '連不上 Mac Studio：' }
  const fail = async (server: CheckinServer, how: keyof typeof BEGINS) => {
    server.refusesWith = how === 'refused' ? 500 : null
    if (how === 'offline') await server.stop()
  }

  test.beforeEach(async ({ page, server }) => {
    await openOn(page, server, seedBackup([...names.map((name) => ({ id: name, name })), NOTE]))
    await server.quiet()
    await page.setViewportSize({ width: 375, height: 664 })
  })

  for (const how of ['refused', 'offline'] as const) {
    test(`one entry, today or on another day, ${how}`, async ({ page, server }) => {
      await fail(server, how)
      for (const name of names) {
        const called = name === TOO_LONG ? /「每天晚上.*…」沒有存到/ : `「${name}」沒有存到`
        await pick(page, `${name}：完全`).click()
        await says(page, called)
        await pick(page, '前一天').click() // now it has to say for which day it is
        await says(page, new RegExp(`^${BEGINS[how]}.*${TODAY} 的「`))
        await says(page, called)
        await pick(page, '今天').click()
        await closeMessage(page)
      }
    })

    test(`several entries, ${how}: their names, or how many where those take too much room`, async ({
      page,
      server,
    }) => {
      await fail(server, how)
      await pick(page, '伸展：完全').click()
      await says(page, '「伸展」沒有存到')
      await pick(page, '便當達標：完全').click()
      await says(page, '「便當達標」、「伸展」沒有存到')
      for (const name of names.slice(2)) await pick(page, `${name}：完全`).click()
      await says(page, `等 ${names.length} 筆沒有存到`)
      await expect(message(page)).toContainText(BEGINS[how])

      await page.setViewportSize({ width: 1280, height: 664 }) // there is room for all of them here
      await pick(page, '伸展：大致').click()
      for (const name of names) await says(page, `「${name}」`)
    })
  }

  test('a note that another device has written since', async ({ page, server }) => {
    const note = page.getByRole('textbox', { name: '今日備註' })
    server.refusesWith = 500
    await note.fill('晚餐太晚吃')
    await says(page, '伺服器回 500，「今日備註」沒有存到；你打的字還在那一格')
    const swim = seedRecord('it-note', dayOffset(0), '去游泳')
    await server.writeElsewhere({ op: 'putRecord', record: swim })
    server.refusesWith = null
    await note.blur()
    await says(page, '別台已經改過「今日備註」，你打的字還在那一格，請把兩段合起來。')
    await pick(page, '前一天').click()
    await says(page, `別台已經改過 ${TODAY} 的「今日備註」，`)
    server.refusesWith = 500
    await pick(page, '伸展：完全').click()
    await says(page, `別台已經改過 ${TODAY} 的「今日備註」，請把兩段合起來；另有 1 筆沒有存到。`)
  })
})

test('an entry that was stored, but not read back, is not called lost', async ({
  page,
  server,
}) => {
  await setUp(page)
  await server.quiet()
  await page.route('**/api/snapshot', (route) => route.abort())
  await pick(page, '零食甜食 加一').click()
  await expect(message(page)).toContainText('已存，畫面稍後更新')
  await expect(message(page)).not.toContainText('沒有存到')
  await expect(snacks(page)).toHaveText('1')

  await page.unroute('**/api/snapshot')
  await expect(message(page)).toHaveCount(0, { timeout: 15_000 }) // the page asks again by itself
  expect(recorded(server.store())).toEqual({ 零食甜食: 1 })
})
