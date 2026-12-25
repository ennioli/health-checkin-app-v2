import { expect, type Page } from '@playwright/test'
import { dayOffset, openData, seedBackup, seedRecord } from '../e2e/seed'
import { openOn, recorded } from './page'
import { cannotRun, test } from './server'

test.skip(cannotRun !== null, cannotRun ?? '')

const yesterday = dayOffset(1)
const oneRecord = (id: string, name: string) =>
  seedBackup([{ id, name }], { [yesterday]: { [id]: seedRecord(id, yesterday, 'gold') } })

const UNCHANGED = '既有資料未被更動'
const card = (page: Page, title: string) =>
  page.locator('.card', { has: page.getByRole('heading', { name: title }) })
const replace = (page: Page) => page.getByRole('button', { name: '確認全量取代' }).click()

test.describe('a restore', () => {
  // As far as its last tap: 伸展 is in the store, 便當達標 in the file.
  test.beforeEach(async ({ page, server }) => {
    await openOn(page, server, oneRecord('it-stretch', '伸展'))
    await openData(page)
    await page.locator('input[type=file]').setInputFiles({
      name: 'older.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(oneRecord('it-bento', '便當達標')), 'utf8'),
    })
    const copy = page.waitForEvent('download')
    await page.getByRole('button', { name: '下載目前資料的 safety backup' }).click()
    await copy
    await page.getByRole('checkbox').check()
  })

  test('that landed, but could not be read back, says that it landed', async ({ page, server }) => {
    await page.route('**/api/snapshot', (route) => route.abort())
    await replace(page)
    await expect(card(page, '還原完成')).toContainText('已全量取代：1 個項目、1 天、1 筆紀錄')
    await expect(card(page, '還原完成')).toContainText('請重新整理')
    await expect(page.getByText(UNCHANGED)).toHaveCount(0)
    expect(recorded(server.store())).toEqual({ 便當達標: 'gold' })
  })

  test('cannot be cancelled any more once it is under way', async ({ page, server }) => {
    server.writesArriveAfter = [1500]
    await replace(page)
    await expect(page.getByRole('button', { name: '取代中…' })).toBeVisible()
    await expect(page.getByRole('button', { name: '取消（不更動任何資料）' })).toBeDisabled()
    await expect(card(page, '還原完成')).toBeVisible()
    expect(recorded(server.store())).toEqual({ 便當達標: 'gold' })
  })

  test('that the server refuses changes nothing, says so, and can be cancelled', async ({
    page,
    server,
  }) => {
    server.refusesWith = 500
    await replace(page)
    await expect(page.getByText(UNCHANGED)).toBeVisible()
    expect(recorded(server.store())).toEqual({ 伸展: 'gold' })
    await page.getByRole('button', { name: '取消（不更動任何資料）' }).click()
    await expect(card(page, '確認還原')).toHaveCount(0)
  })

  test('whose answer got lost does not say that nothing was changed', async ({ page, server }) => {
    await page.route('**/api/ops', async (route) => {
      await route.fetch()
      await route.abort()
    })
    await replace(page)
    for (const place of [page.getByRole('main'), page.getByRole('alert')]) {
      await expect(place).toContainText('不確定資料換掉了沒有')
      await expect(place).not.toContainText(UNCHANGED)
      await expect(place).not.toContainText('沒有存到')
    }
    expect(recorded(server.store())).toEqual({ 便當達標: 'gold' })
    // Nor does the way out of it.
    await expect(page.getByRole('button', { name: '不更動任何資料' })).toHaveCount(0)
    await page.getByRole('button', { name: '關閉', exact: true }).click()
    await expect(card(page, '確認還原')).toHaveCount(0)
  })
})
