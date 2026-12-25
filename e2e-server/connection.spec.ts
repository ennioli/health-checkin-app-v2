import { expect, type Page } from '@playwright/test'
import { dayOffset, downloaded, openData, seedBackup, seedRecord } from '../e2e/seed'
import { comeBackTo, isPicked, openOn, pick, recorded, setUp, snacks } from './page'
import { cannotRun, test } from './server'

test.skip(cannotRun !== null, cannotRun ?? '')

const STRETCH = { id: 'it-stretch', name: '伸展' }
const BENTO = { id: 'it-bento', name: '便當達標' }
const today = dayOffset(0)
const onThePhone = (value: string) => ({
  op: 'putRecord',
  record: seedRecord('it-stretch', today, value),
})
const OFFLINE = '連不上 Mac Studio'
const message = (page: Page) => page.getByRole('alert')
const connectionIsBack = (page: Page) =>
  page.evaluate(() => void window.dispatchEvent(new Event('online')))

test('a page opened without a connection shows the store once there is one', async ({
  page,
  server,
}) => {
  await openOn(page, server, seedBackup([STRETCH]))
  await page.route('**/api/**', (route) => route.abort())
  await page.reload()
  await expect(message(page)).toContainText(OFFLINE)
  await page.unroute('**/api/**')
  await connectionIsBack(page)
  await isPicked(page, '伸展：完全', false)
  await expect(message(page)).toHaveCount(0)
})

test('a download that breaks off half way ends in the message, not in silence', async ({
  page,
  server,
}) => {
  await openOn(page, server, seedBackup([STRETCH]))
  await page.route('**/api/snapshot', (route) =>
    route.fulfill({ contentType: 'application/json', body: '{"rev": 1, "items": [{"id": "it-' }),
  )
  await page.reload()
  await expect(message(page)).toContainText(OFFLINE)
})

test('a check that fails is made again while the page is on the screen', async ({
  page,
  server,
}) => {
  await openOn(page, server, seedBackup([STRETCH]))
  await server.quiet()
  await server.writeElsewhere(onThePhone('gold'))
  await page.route('**/api/**', (route) => route.abort())
  await comeBackTo(page) // the phone wakes up before its connection does
  await expect(message(page)).toContainText(OFFLINE)
  await page.unroute('**/api/**')
  await expect(pick(page, '伸展：完全')).toHaveAttribute('aria-pressed', 'true', {
    timeout: 15_000,
  })
  await expect(message(page)).toHaveCount(0)
})

test('after a save whose download failed the page does not take itself for up to date', async ({
  page,
  server,
}) => {
  await openOn(page, server, seedBackup([STRETCH, BENTO]))
  await server.quiet()
  await server.writeElsewhere(onThePhone('silver'))
  await page.route('**/api/snapshot', (route) => route.abort())
  await pick(page, '便當達標：完全').click()
  await expect(message(page)).toContainText('已存，畫面稍後更新')
  expect(recorded(server.store())).toEqual({ 伸展: 'silver', 便當達標: 'gold' })

  await page.unroute('**/api/snapshot')
  await comeBackTo(page)
  await isPicked(page, '伸展：大致')
  await isPicked(page, '便當達標：完全')
  await expect(message(page)).toHaveCount(0)
})

test('a backup file and the copy before a restore hold what the phone stored meanwhile', async ({
  page,
  server,
}) => {
  await openOn(page, server, seedBackup([STRETCH]))
  await openData(page)
  await server.quiet()
  await server.writeElsewhere(onThePhone('gold'))
  const backup = await downloaded(page, '下載備份 JSON')
  expect(backup.records[today]['it-stretch'].value).toBe('gold')

  await page.locator('input[type=file]').setInputFiles({
    name: 'older.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(seedBackup([STRETCH])), 'utf8'),
  })
  await expect(page.getByRole('heading', { name: '確認還原' })).toBeVisible()
  await server.quiet()
  await server.writeElsewhere(onThePhone('silver'))
  const copy = await downloaded(page, '下載目前資料的 safety backup')
  expect(copy.records[today]['it-stretch'].value).toBe('silver')
})

test('the number of records he confirms before a restore is the number in the safety copy', async ({
  page,
  server,
}) => {
  const [leftover, yesterday] = [seedRecord('it-gone', today, 'gold'), dayOffset(1)]
  await openOn(page, server, seedBackup([STRETCH]))
  await server.writeElsewhere(
    onThePhone('gold'),
    { op: 'putRecord', record: seedRecord('it-stretch', yesterday, 'gold') },
    // A leftover, as a store written before the server refused them can hold it: a full replace takes it as it is.
  )
  const { items, itemVersions, records, meta } = server.store()
  const snapshot = {
    items: Object.values(items),
    versions: Object.values(itemVersions),
    records: [...Object.values(records), leftover],
    settings: meta.settings,
  }
  await server.writeElsewhere({ op: 'replaceAll', snapshot })
  await page.reload()
  await openData(page)
  await page.locator('input[type=file]').setInputFiles({
    name: 'older.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(seedBackup([STRETCH])), 'utf8'),
  })
  const copy = await downloaded(page, '下載目前資料的 safety backup')
  expect(Object.keys(copy.records).sort()).toEqual([yesterday, today])
  const confirm = page.getByText('我已經確認 safety backup 檔案真的存下來了')
  await expect(confirm).toContainText('（2 筆紀錄）')
  await expect(page.getByRole('row', { name: '紀錄筆數' }).last()).toContainText('2')

  // What is stored after the copy was made is not in it.
  const later = seedRecord('it-stretch', dayOffset(2), 'gold')
  await server.writeElsewhere({ op: 'putRecord', record: later })
  await comeBackTo(page)
  await expect(page.getByRole('row', { name: '紀錄筆數' }).last()).toContainText('3')
  await expect(confirm).toContainText('（2 筆紀錄）')
})

test('a tap made while a backup is being fetched stays on the screen, and the next one counts on from it', async ({
  page,
  server,
}) => {
  await setUp(page)
  await openData(page)
  await server.quiet()
  let held = false
  await page.route('**/api/snapshot', async (route) => {
    const response = await route.fetch()
    if (!held) {
      held = true
      await new Promise((done) => setTimeout(done, 1200))
    }
    await route.fulfill({ response })
  })
  server.answersAfter = 100
  const file = page.waitForEvent('download')
  await page.getByRole('button', { name: '下載備份 JSON' }).click()
  await page.getByRole('button', { name: '返回' }).click()
  await pick(page, '零食甜食 加一').click()
  await page.evaluate(() => {
    const count = document.querySelectorAll('.count')[0]
    const seen: Array<string | null> = ((window as unknown as { seen: unknown }).seen = [])
    new MutationObserver(() => seen.push(count.textContent)).observe(count, {
      characterData: true,
      childList: true,
      subtree: true,
    })
  })
  await file
  await pick(page, '零食甜食 加一').click()
  await server.quiet()
  expect(await page.evaluate(() => (window as unknown as { seen: unknown }).seen)).toEqual(['2'])
  await expect(snacks(page)).toHaveText('2')
  expect(recorded(server.store())).toEqual({ 零食甜食: 2 })
})

test('no connection, no backup file: the page says so and counts none', async ({
  page,
  server,
}) => {
  await openOn(page, server, seedBackup([STRETCH]))
  await openData(page)
  await server.quiet()
  const { lastBackupAt } = server.store().meta.settings as { lastBackupAt: string }
  await page.route('**/api/snapshot', (route) => route.abort())
  let files = 0
  page.on('download', () => files++)
  await page.getByRole('button', { name: '下載備份 JSON' }).click()
  await expect(message(page)).toContainText(OFFLINE)
  await server.quiet()
  expect(files).toBe(0)
  expect(server.store().meta.settings).toMatchObject({ lastBackupAt })
})
