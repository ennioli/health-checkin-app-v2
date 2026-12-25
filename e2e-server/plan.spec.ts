import { expect, type Page } from '@playwright/test'
import { openPlan, seedBackup } from '../e2e/seed'
import { closeMessage, open, openOn } from './page'
import { cannotRun, test, type StoreFile } from './server'

test.skip(cannotRun !== null, cannotRun ?? '')

const BENTO = { id: 'it-bento', name: '便當達標' }
const REFUSED = '沒有存到'
const dialog = (page: Page) => page.getByRole('dialog')
const names = ({ items }: StoreFile) => Object.values(items).map((item) => item.name)

/** Taps that come faster than any answer. */
async function tapThreeTimes(page: Page, button: string) {
  const target = page.getByRole('button', { name: button, exact: true })
  for (let i = 0; i < 3; i++) await target.dispatchEvent('click')
}

test('one item, however often its button is tapped', async ({ page, server }) => {
  await openOn(page, server, seedBackup([BENTO]))
  await openPlan(page)
  server.answersAfter = 300
  await tapThreeTimes(page, '＋ 伸展')
  await tapThreeTimes(page, '＋ 冥想')
  await server.quiet()
  expect(names(server.store()).sort()).toEqual(['便當達標', '伸展', '冥想'].sort())

  await page.getByRole('button', { name: '＋ 自訂項目' }).click()
  await dialog(page).getByLabel('名稱').fill('散步')
  await tapThreeTimes(page, '新增')
  await expect(dialog(page)).toHaveCount(0)
  await server.quiet()
  expect(names(server.store()).sort()).toEqual(['便當達標', '伸展', '冥想', '散步'].sort())
})

/** The server stores the next save, and the page never hears of it. */
const loseOneAnswer = (page: Page) =>
  page.route(
    '**/api/ops',
    async (route) => {
      await route.fetch()
      await route.abort()
    },
    { times: 1 },
  )

test('one item as well when the server stored it but its answer got lost', async ({
  page,
  server,
}) => {
  await openOn(page, server, seedBackup([BENTO]))
  await openPlan(page)
  const made = () => {
    const { items, itemVersions } = server.store()
    return Object.values(itemVersions).map((version) => items[version.itemId].name)
  }

  await loseOneAnswer(page)
  await page.getByRole('button', { name: '＋ 伸展' }).click()
  await expect(page.getByRole('alert')).toContainText(REFUSED)
  await closeMessage(page)
  await page.getByRole('button', { name: '＋ 伸展' }).click()
  await expect(page.getByRole('button', { name: '＋ 伸展' })).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await server.quiet()
  expect(made().sort()).toEqual(['便當達標', '伸展'].sort())

  await page.getByRole('button', { name: '＋ 自訂項目' }).click()
  await dialog(page).getByLabel('名稱').fill('散布')
  await loseOneAnswer(page)
  await dialog(page).getByRole('button', { name: '新增', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText(REFUSED)
  await dialog(page).getByLabel('名稱').fill('散步')
  await dialog(page).getByRole('button', { name: '新增', exact: true }).click()
  await expect(dialog(page)).toHaveCount(0)
  await server.quiet()
  expect(made().sort()).toEqual(['便當達標', '伸展', '散步'].sort())
})

test('one version as well when the answer to 儲存為新版次 got lost', async ({ page, server }) => {
  await openOn(page, server, seedBackup([BENTO]))
  await openPlan(page)
  await page.getByRole('button', { name: '編輯標準' }).click()
  await page.getByLabel('方法備註').fill('半碗')
  await loseOneAnswer(page)
  await dialog(page).getByRole('button', { name: '儲存為新版次', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText(REFUSED)
  await page.getByLabel('方法備註').fill('半碗飯')
  await dialog(page).getByRole('button', { name: '儲存為新版次', exact: true }).click()
  await expect(dialog(page)).toHaveCount(0)
  await server.quiet()
  const notes = Object.values(server.store().itemVersions).map((version) => version.note)
  expect(notes.filter(Boolean)).toEqual(['半碗飯'])
})

test('a preset that was deleted can be added again', async ({ page, server }) => {
  await openOn(page, server, seedBackup([BENTO]))
  await openPlan(page)
  await page.getByRole('button', { name: '＋ 伸展' }).click()
  page.once('dialog', (question) => question.accept())
  const card = page.locator('.card', { has: page.getByText('伸展', { exact: true }) })
  await card.getByRole('button', { name: '刪除' }).click()
  await expect(card).toHaveCount(0)
  await page.getByRole('button', { name: '＋ 伸展' }).click()
  await expect(card).toHaveCount(1)
  await server.quiet()
  expect(names(server.store()).sort()).toEqual(['便當達標', '伸展'].sort())
})

test.describe('after a refused save', () => {
  const save = (page: Page, button: string) =>
    dialog(page).getByRole('button', { name: button, exact: true }).click({ timeout: 2000 })

  test('編輯標準 keeps what was typed, and the next tap stores it', async ({ page, server }) => {
    await openOn(page, server, seedBackup([BENTO]))
    await openPlan(page)
    await page.getByRole('button', { name: '編輯標準' }).click()
    await page.getByLabel('方法備註').fill('半碗飯')
    server.refusesWith = 500
    await save(page, '儲存為新版次')
    await expect(page.getByRole('alert')).toContainText(REFUSED)
    await expect(page.getByLabel('方法備註')).toHaveValue('半碗飯')

    server.refusesWith = null
    await save(page, '儲存為新版次')
    await expect(dialog(page)).toHaveCount(0)
    await server.quiet()
    const notes = Object.values(server.store().itemVersions).map((version) => version.note)
    expect(notes.filter(Boolean)).toEqual(['半碗飯'])
  })

  test('新增 keeps what was typed, and the next tap stores it', async ({ page, server }) => {
    await openOn(page, server, seedBackup([BENTO]))
    await openPlan(page)
    await page.getByRole('button', { name: '＋ 自訂項目' }).click()
    await dialog(page).getByLabel('名稱').fill('散步')
    server.refusesWith = 500
    await save(page, '新增')
    await expect(page.getByRole('alert')).toContainText(REFUSED)

    server.refusesWith = null
    await save(page, '新增')
    await expect(dialog(page)).toHaveCount(0)
    await server.quiet()
    expect(names(server.store()).sort()).toEqual(['便當達標', '散步'].sort())
  })

  test('開始使用 works on the next tap', async ({ page, server }) => {
    await open(page)
    const start = page.getByRole('button', { name: /開始使用/ })
    server.refusesWith = 500
    await start.click()
    await expect(page.getByRole('alert')).toContainText(REFUSED)

    server.refusesWith = null
    await start.click({ timeout: 2000 })
    await expect(page.locator('.topbar')).toBeVisible()
    await server.quiet()
    const made = names(server.store())
    expect(made).toEqual([...new Set(made)])
    expect(made).toContain('伸展')
  })
})
