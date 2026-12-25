import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  dayOffset,
  downloaded,
  openData,
  openPlan,
  readStore,
  restoreSeed,
  seedBackup,
  type SeedItem,
} from './seed'

const WATER: SeedItem = {
  id: 'it-water',
  category: 'diet',
  name: '飲水量',
  dataType: 'number',
  unit: 'ml',
  bands: [
    { badge: 'diamond', min: 2500 },
    { badge: 'gold', min: 2000 },
  ],
}
const BED: SeedItem = {
  id: 'it-bed',
  category: 'sleep',
  name: '上床時間',
  dataType: 'time',
  direction: 'atMost',
  bands: [{ badge: 'gold', max: '23:30' }],
}

type Version = { createdAt: string; effectiveFrom: string; bands?: object[]; anchor?: string }

const dialog = (page: Page) => page.getByRole('dialog')
const box = (page: Page, name: string) => dialog(page).getByRole('textbox', { name, exact: true })
const badgeOf = (page: Page, name: string) =>
  page.locator('.item-row', { has: page.getByText(name, { exact: true }) }).locator('.badge')

async function edit(page: Page, name: string) {
  const card = page.locator('.card', { has: page.getByText(name, { exact: true }) })
  await card.getByRole('button', { name: '編輯標準' }).click()
}

/** Saves the open dialog and hands back the version it made. */
async function saved(page: Page, button: string): Promise<Version> {
  await dialog(page).getByRole('button', { name: button, exact: true }).click()
  await expect(dialog(page)).toHaveCount(0)
  const versions = await readStore<Version>(page, 'itemVersions')
  return versions.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1)!
}

/** A new item of type 時間 with one limit, for 🥇, at most `limit`. */
async function addDeadline(page: Page, name: string, limit: string) {
  await page.getByRole('button', { name: '＋ 自訂項目' }).click()
  await dialog(page).getByLabel('名稱').fill(name)
  await dialog(page).getByLabel('資料型態').selectOption('time')
  await dialog(page).getByLabel('判定方向').selectOption('atMost')
  await box(page, 'gold 門檻').pressSequentially(limit)
  return saved(page, '新增')
}

test('limits are stored as they were typed, key by key', async ({ page }) => {
  await restoreSeed(page, seedBackup([WATER, BED]))
  await openPlan(page)

  await edit(page, '飲水量')
  await box(page, '完全 下限').fill('')
  await box(page, '完全 下限').pressSequentially('7.5')
  await expect(box(page, '完全 下限')).toHaveValue('7.5')
  expect((await saved(page, '儲存為新版次')).bands).toEqual([
    { badge: 'diamond', min: 2500 },
    { badge: 'gold', min: 7.5 },
  ])

  await edit(page, '上床時間')
  await box(page, '完全 上限').fill('')
  await box(page, '完全 上限').pressSequentially('23:00')
  await expect(box(page, '完全 上限')).toHaveValue('23:00')
  expect((await saved(page, '儲存為新版次')).bands).toEqual([{ badge: 'gold', max: '23:00' }])
})

test('7:30 as a limit is half past seven, in both dialogs', async ({ page }) => {
  await restoreSeed(page, seedBackup([WATER, BED]))
  await openPlan(page)
  await edit(page, '上床時間')
  await box(page, '完全 上限').fill('7:30')
  expect((await saved(page, '儲存為新版次')).bands).toEqual([{ badge: 'gold', max: '07:30' }])

  expect((await addDeadline(page, '起床', '7:30')).bands).toEqual([{ badge: 'gold', max: '07:30' }])
  await page.getByRole('button', { name: '返回' }).click()
  await page.getByLabel('起床', { exact: true }).fill('11:45')
  await expect(badgeOf(page, '起床')).toHaveText('⊘')
  await page.getByLabel('起床', { exact: true }).fill('07:10')
  await expect(badgeOf(page, '起床')).toHaveText('🥇')
})

test('an emptied tier is not used, keeps its row, and does not spoil the backup', async ({
  page,
}) => {
  await restoreSeed(page, seedBackup([WATER]))
  await openPlan(page)
  await edit(page, '飲水量')
  await box(page, '超標 下限').fill('')
  expect((await saved(page, '儲存為新版次')).bands).toEqual([
    { badge: 'diamond' },
    { badge: 'gold', min: 2000 },
  ])
  await edit(page, '飲水量')
  await expect(box(page, '超標 下限')).toHaveValue('')
  await dialog(page).getByRole('button', { name: '取消' }).click()

  await page.getByRole('button', { name: '返回' }).click()
  await page.getByRole('spinbutton', { name: '飲水量' }).fill('1')
  await expect(badgeOf(page, '飲水量')).toHaveText('⊘')

  await openData(page)
  const backup = await downloaded(page, '下載備份 JSON')
  await page.locator('input[type=file]').setInputFiles({
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(backup), 'utf8'),
  })
  await expect(page.getByRole('heading', { name: '確認還原' })).toBeVisible()
})

test('an emptied 生效日 is ignored, once the box is left or on saving', async ({ page }) => {
  await restoreSeed(page, seedBackup([WATER]))
  await openPlan(page)
  await edit(page, '飲水量')
  const date = dialog(page).getByLabel('生效日')
  await date.fill('')
  await expect(date).toHaveValue('')
  await date.blur()
  await expect(date).toHaveValue(dayOffset(0))
  await date.fill('')
  expect((await saved(page, '儲存為新版次')).effectiveFrom).toBe(dayOffset(0))

  await edit(page, '飲水量')
  await date.fill('0020-12-25') // a year typed half way; the restore would refuse a backup with it
  expect((await saved(page, '儲存為新版次')).effectiveFrom).toBe(dayOffset(0))
})

/** Types into a date box part by part; → goes on to the next one where the browser does not do so by itself. */
async function typeDate(page: Page, date: Locator, parts: string[]) {
  await date.focus()
  for (const part of parts) {
    if (part === '→') await page.keyboard.press('ArrowRight')
    else await page.keyboard.type(part, { delay: 20 })
  }
}

/** The keys for a date. Which part comes first differs by browser and system, so a plain date box tells. */
async function keysForDates(page: Page) {
  const orders: Array<(y: string, m: string, d: string) => string[]> = [
    (y, m, d) => [y, '→', m, d],
    (y, m, d) => [y, '→', m, '→', d],
    (y, m, d) => [m, d, y],
    (y, m, d) => [m, '→', d, '→', y],
    (y, m, d) => [d, m, y],
    (y, m, d) => [d, '→', m, '→', y],
  ]
  await page.evaluate(() => {
    document.body.append(
      Object.assign(document.createElement('input'), { type: 'date', id: 'plain' }),
    )
  })
  const plain = page.locator('#plain')
  for (const order of orders) {
    await plain.fill('2026-12-25')
    await typeDate(page, plain, order('2027', '01', '28'))
    if ((await plain.inputValue()) === '2027-01-28') return order
  }
}

test('a 生效日 typed on the keyboard is the one that is stored, in every month', async ({
  page,
}) => {
  await restoreSeed(page, seedBackup([WATER]))
  await openPlan(page)
  const keys = await keysForDates(page)
  test.skip(!keys, 'no date can be typed into a date box of this browser')
  for (let month = 1; month <= 12; month++) {
    const [mm, dd] = [month, 29 - month].map((n) => String(n).padStart(2, '0'))
    await edit(page, '飲水量')
    await typeDate(page, dialog(page).getByLabel('生效日'), keys!('2027', mm, dd))
    expect((await saved(page, '儲存為新版次')).effectiveFrom).toBe(`2027-${mm}-${dd}`)
  }
})

test('limits as a Chinese keyboard types them, and some no app can read, do not spoil the backup', async ({
  page,
}) => {
  await restoreSeed(page, seedBackup([WATER, BED]))
  await openPlan(page)
  const type = async (name: string, limit: string, text: string) => {
    await edit(page, name)
    await box(page, limit).fill('')
    await box(page, limit).pressSequentially(text)
    await expect(box(page, limit)).toHaveValue(text)
    return (await saved(page, '儲存為新版次')).bands!.at(-1)
  }
  for (const text of ['晚上', '25:00', '24:00']) await type('上床時間', '完全 上限', text)
  expect(await type('上床時間', '完全 上限', '23：00')).toEqual({ badge: 'gold', max: '23:00' })
  for (const text of ['兩千', '2,00']) await type('飲水量', '完全 下限', text)
  expect(await type('飲水量', '完全 下限', '2,000')).toEqual({ badge: 'gold', min: 2000 })

  await page.getByRole('button', { name: '返回' }).click()
  await openData(page)
  const backup = await downloaded(page, '下載備份 JSON')
  await page.locator('input[type=file]').setInputFiles({
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(backup), 'utf8'),
  })
  await expect(page.getByRole('heading', { name: '確認還原' })).toBeVisible()
})

test('a bedtime limit ranks half past two after half past eleven', async ({ page }) => {
  await restoreSeed(page, seedBackup([WATER]))
  await openPlan(page)
  expect((await addDeadline(page, '就寢', '23:30')).anchor).toBe('noon')
  expect((await addDeadline(page, '熄燈', '00:00')).anchor).toBe('noon')
  expect((await addDeadline(page, '起床', '07:30')).anchor).toBe('midnight')
  await page.getByRole('button', { name: '返回' }).click()

  for (const name of ['就寢', '熄燈']) {
    await page.getByLabel(name, { exact: true }).fill('02:30')
    await expect(badgeOf(page, name)).toHaveText('⊘')
    await page.getByLabel(name, { exact: true }).fill('23:10')
    await expect(badgeOf(page, name)).toHaveText('🥇')
  }
  await page.getByLabel('起床', { exact: true }).fill('13:00')
  await expect(badgeOf(page, '起床')).toHaveText('⊘')
})

test('a limit in the early evening is about the day itself: done in the morning is in time', async ({
  page,
}) => {
  await restoreSeed(page, seedBackup([WATER]))
  await openPlan(page)
  expect((await addDeadline(page, '運動結束', '20:00')).anchor).toBe('midnight')
  await page.getByRole('button', { name: '返回' }).click()
  for (const [time, badge] of [
    ['07:00', '🥇'],
    ['19:30', '🥇'],
    ['21:00', '⊘'],
  ]) {
    await page.getByLabel('運動結束', { exact: true }).fill(time)
    await expect(badgeOf(page, '運動結束')).toHaveText(badge)
  }
})
