import { expect, test, type Page } from '@playwright/test'
import { dayOffset, openAllCards, openWeek, restoreSeed, seedBackup, showsDay } from './seed'

async function resetAndOnboard(page: Page) {
  await page.goto('./')
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('health-checkin-v2')
      req.onsuccess = () => resolve()
      req.onerror = () => resolve()
      req.onblocked = () => resolve()
    })
  })
  await page.goto('./')
  await openAllCards(page)
  await page.getByRole('button', { name: /開始使用/ }).click()
  await expect(page.locator('.topbar')).toBeVisible()
}

test('week view: summary card on top, badge matrix below, day columns navigate', async ({
  page,
}) => {
  await resetAndOnboard(page)

  // Make today distinctive: one gold, one snack.
  await page.getByRole('button', { name: '伸展：完全' }).click()
  await page.getByRole('button', { name: '零食甜食 加一' }).click()

  await openWeek(page)

  // One single card: summary pills on top, ONE table with category header
  // rows spanning the width.
  const card = page.locator('section.card').filter({ hasText: '近一週' })
  await expect(card).toBeVisible()
  await expect(card.locator('table')).toHaveCount(1)
  await expect(card.locator('.week-cat-row')).toHaveCount(6) // 六大區
  await expect(card.locator('.pill.ok')).toContainText('達成 1')
  await expect(card.locator('.chip').filter({ hasText: '零食甜食' })).toHaveText('週零食甜食 1/4')
  await expect(card.locator('.chip').filter({ hasText: '含糖飲料' })).toHaveText('週含糖飲料 0/2')
  await expect(card.locator('.chip').filter({ hasText: '大餐日' })).toHaveText('大餐日 0/1')

  // Today's gold shows in the stretch row; today is the highlighted last column.
  const stretchRow = card.locator('tr').filter({ hasText: '伸展' })
  await expect(stretchRow.locator('.cell-badge')).toHaveText('🥇')
  await expect(card.locator('thead th.sel-col')).toHaveCount(1)

  // Clicking a day column jumps back to that day's check-in.
  await card.locator('thead th.today-col button').click()
  await expect(page.getByRole('heading', { name: '近一週' })).toHaveCount(0)
  await expect(page.locator('.topbar')).toContainText('今天')
})

test('feast day moves snacks out of the weekly total in the summary', async ({ page }) => {
  await resetAndOnboard(page)

  const plus = page.getByRole('button', { name: '零食甜食 加一' })
  await plus.click()
  await plus.click()
  await plus.click()
  await page.getByRole('switch', { name: '大餐日' }).click()

  await openWeek(page)
  const card = page.locator('section.card').filter({ hasText: '近一週' })
  await expect(card.locator('.chip').filter({ hasText: '零食甜食' })).toHaveText('週零食甜食 0/4')
  await expect(card.locator('.chip').filter({ hasText: '大餐日' })).toHaveText('大餐日 1/1')
})

test('the week matrix keeps history judged by the standard of its own day', async ({ page }) => {
  // Seeded so the standard already covered yesterday (onboarding versions
  // deliberately start today).
  await restoreSeed(page, seedBackup([{ id: 'it-bento', name: '便當達標', category: 'weight' }]))

  // Yesterday: fill a five-level pick.
  await page.getByRole('button', { name: '前一天' }).click()
  await page.getByRole('button', { name: '便當達標：部分' }).click()
  await page.getByRole('button', { name: '今天' }).click()

  await openWeek(page)
  // The table is a calendar week (owner 2026-09-02), so on a Monday yesterday
  // belongs to the previous week and is off screen until one step back. The
  // browser's clock decides, as it does for the app.
  if ((await page.evaluate(() => new Date().getDay())) === 1) {
    await page.getByRole('button', { name: '‹ 上一週' }).click()
  }
  const bentoRow = page.locator('tr').filter({ hasText: '便當達標' })
  await expect(bentoRow.locator('.cell-badge', { hasText: '🥉' })).toHaveCount(1)
})

test('the week page moves its own window, and never past today', async ({ page }) => {
  await resetAndOnboard(page)
  await openWeek(page)
  const card = page.locator('section.card').filter({ hasText: '近一週' })
  const range = () => card.locator('.cat-sub').textContent()

  // The page owns its window now: the check-in date header is not on screen.
  await expect(page.locator('.topbar')).toHaveCount(0)
  const thisWeek = await range()

  // Always a calendar week: Monday first, Sunday last, whatever day it is.
  await expect(card.locator('thead th button')).toHaveText([
    /一$/,
    /二$/,
    /三$/,
    /四$/,
    /五$/,
    /六$/,
    /日$/,
  ])

  await expect(page.getByRole('button', { name: '下一週 ›' })).toBeDisabled()
  await expect(page.getByRole('button', { name: '回到本週' })).toBeDisabled()

  await page.getByRole('button', { name: '‹ 上一週' }).click()
  const lastWeek = await range()
  expect(lastWeek).not.toBe(thisWeek)
  await expect(page.getByRole('button', { name: '下一週 ›' })).toBeEnabled()

  await page.getByRole('button', { name: '下一週 ›' }).click()
  expect(await range()).toBe(thisWeek)

  // Still Monday-first two weeks back, and 回到本週 returns from there.
  await page.getByRole('button', { name: '‹ 上一週' }).click()
  await page.getByRole('button', { name: '‹ 上一週' }).click()
  await expect(card.locator('thead th button').first()).toHaveText(/一$/)
  await expect(card.locator('thead th button').last()).toHaveText(/日$/)
  await expect(page.getByRole('button', { name: '回到本週' })).toBeEnabled()
  await page.getByRole('button', { name: '回到本週' }).click()
  expect(await range()).toBe(thisWeek)
  await expect(page.getByRole('button', { name: '下一週 ›' })).toBeDisabled()
})

test.describe('on a Wednesday, with days behind it and days still to come', () => {
  const sinceWednesday = (new Date().getDay() + 4) % 7
  const daysBefore = (days: number) => dayOffset(sinceWednesday + days)
  const back = (page: Page) => page.getByRole('button', { name: '返回' }).click()

  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date(`${daysBefore(0)}T12:00:00`))
    const snacks = { id: 'it-snacks', name: '零食甜食', category: 'diet', dataType: 'counter' }
    const backup = seedBackup([{ id: 'it-bento', name: '便當達標' }, snacks])
    const { versions } = backup.definitions[1]
    const allows = (weeklyCap: number, more = {}) => ({ ...versions[0], weeklyCap, ...more })
    const fromFriday = { id: 'ver-from-friday', effectiveFrom: daysBefore(-2) }
    versions.splice(0, 1, allows(4), allows(9, fromFriday))
    await restoreSeed(page, backup)
    await showsDay(page, daysBefore(0))
  })

  test('a look at other weeks leaves the check-in screen on its day; a tap on a day moves it', async ({
    page,
  }) => {
    await page.getByRole('button', { name: '前一天' }).click()
    await openWeek(page)
    await page.getByRole('button', { name: '‹ 上一週' }).click()
    await back(page)
    await showsDay(page, daysBefore(1))

    await openWeek(page)
    await expect(page.locator('thead th.sel-col')).toHaveText(/二$/)
    await page.getByRole('button', { name: '‹ 上一週' }).click()
    await expect(page.locator('thead th.sel-col')).toHaveCount(0) // that day is not in this week
    await page.getByRole('button', { name: '回到本週' }).click()
    await back(page)
    await showsDay(page, daysBefore(1))

    await openWeek(page)
    await page.getByRole('button', { name: '‹ 上一週' }).click()
    await page.getByTitle(`前往 ${daysBefore(9)}`).click()
    await showsDay(page, daysBefore(9))
  })

  test('a day that has not come yet cannot be opened', async ({ page }) => {
    await openWeek(page)
    const days = page.locator('thead th button')
    for (const come of [0, 1, 2]) await expect(days.nth(come)).toBeEnabled()
    for (const toCome of [3, 4, 5, 6]) await expect(days.nth(toCome)).toBeDisabled()
  })

  test('「下一週」 does not lead to a day that has not come yet either', async ({ page }) => {
    for (let day = 0; day < 3; day++) await page.getByRole('button', { name: '前一天' }).click()
    await openWeek(page) // from last Sunday, seven days on is next Sunday
    await page.getByRole('button', { name: '下一週 ›' }).click()
    await expect(page.locator('thead th.today-col')).toHaveCount(1)
    // The limits shown are those of that day: today's, not those that begin on Friday.
    await expect(page.locator('.chip', { hasText: '零食甜食' })).toHaveText('週零食甜食 0/4')
    await back(page)
    await showsDay(page, daysBefore(3))
  })
})
