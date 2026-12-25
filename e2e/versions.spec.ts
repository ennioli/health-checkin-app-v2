import { expect, test, type Page } from '@playwright/test'
import { openPlan, readStore, restoreSeed, seedBackup } from './seed'

async function saveNewStandard(page: Page, name: string, note: string) {
  const card = page.locator('.card').filter({ has: page.getByText(name, { exact: true }) })
  await card.getByRole('button', { name: '編輯標準' }).click()
  await page.getByLabel('方法備註').fill(note)
  await page.getByRole('button', { name: '儲存為新版次' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

/**
 * `versionId` is the record's proof of which standard it was judged by. The
 * screen judges through versionInForce, where the later of two edits that
 * start on the same day wins; the record has to name that same version.
 */
test('two edits on one day: the record names the later one, like the screen', async ({ page }) => {
  await restoreSeed(page, seedBackup([{ id: 'it-stretch', name: '伸展', category: 'fitness' }]))

  await openPlan(page)
  await saveNewStandard(page, '伸展', '第一次修改')
  await saveNewStandard(page, '伸展', '第二次修改')
  await page.getByRole('button', { name: '返回' }).click()

  await expect(page.locator('.item-row .hint')).toHaveText('第二次修改')
  const gold = page.getByRole('button', { name: '伸展：完全' })
  await gold.click()
  await expect(gold).toHaveAttribute('aria-pressed', 'true')

  const versions = await readStore<{ id: string; note?: string }>(page, 'itemVersions')
  const records = await readStore<{ versionId: string }>(page, 'records')
  expect(records).toHaveLength(1)
  expect(versions.find((v) => v.id === records[0].versionId)?.note).toBe('第二次修改')
})
