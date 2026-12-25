import { expect } from '@playwright/test'
import { restoreSeed, seedBackup, seedRecord, dayOffset } from '../e2e/seed'
import {
  closeMessage,
  comeBackTo,
  isPicked,
  open,
  openOn,
  pick,
  recorded,
  setUp,
  snacks,
} from './page'
import { cannotRun, test } from './server'

test.skip(cannotRun !== null, cannotRun ?? '')

test('a few check-ins are there after a reload, kept by the server and not by the browser', async ({
  page,
  server,
}) => {
  await setUp(page)
  await pick(page, '伸展：完全').click()
  await isPicked(page, '伸展：完全')
  await server.quiet() // a `fill` right after a tap can come too early for Safari
  const weight = page.getByRole('spinbutton', { name: '晨測體重' })
  const systolic = page.getByRole('spinbutton', { name: '早 收縮壓' })
  await weight.fill('70.4')
  await systolic.fill('118')
  await pick(page, '零食甜食 加一').click()
  await expect(snacks(page)).toHaveText('1')
  await pick(page, '零食甜食 加一').click()
  await expect(snacks(page)).toHaveText('2')

  await page.reload()
  await isPicked(page, '伸展：完全')
  await expect(weight).toHaveValue('70.4')
  await expect(systolic).toHaveValue('118')
  await expect(page.getByRole('spinbutton', { name: '早 舒張壓' })).toHaveValue('80')
  await expect(snacks(page)).toHaveText('2')

  expect(recorded(server.store())).toEqual({
    伸展: 'gold',
    晨測體重: 70.4,
    早: '118/80',
    零食甜食: 2,
  })
  const inBrowser = await page.evaluate(async () => ({
    databases: (await indexedDB.databases()).length,
    serviceWorkers: (await navigator.serviceWorker?.getRegistrations())?.length ?? 0,
  }))
  expect(inBrowser).toEqual({ databases: 0, serviceWorkers: 0 })

  // Taking a pick back takes the record out of the store as well.
  await pick(page, '伸展：完全').click()
  await isPicked(page, '伸展：完全', false)
  await server.quiet()
  expect(recorded(server.store())).toEqual({ 晨測體重: 70.4, 早: '118/80', 零食甜食: 2 })
})

test('two pages open at once: neither undoes the other, and each catches up', async ({
  page,
  browser,
  server,
}) => {
  await setUp(page)
  const other = await (await browser.newContext()).newPage() // another device: it shares no storage
  await open(other)
  await expect(other.locator('.topbar')).toBeVisible() // the first page's setup is already there

  // The other page writes while its screen is one check-in behind. Both survive, and it now shows both.
  await pick(page, '伸展：完全').click()
  await isPicked(page, '伸展：完全')
  await server.quiet()
  await isPicked(other, '伸展：完全', false)
  await pick(other, '冥想：大致').click()
  await isPicked(other, '冥想：大致')
  await isPicked(other, '伸展：完全')
  expect(recorded(server.store())).toEqual({ 伸展: 'gold', 冥想: 'silver' })

  // The first page catches up on coming back to it, without a reload.
  await isPicked(page, '冥想：大致', false)
  await comeBackTo(page)
  await isPicked(page, '冥想：大致')
  await isPicked(page, '伸展：完全')
  await other.context().close()
})

test('a check-in while the server is down says so, and is not shown as done', async ({
  page,
  server,
}) => {
  await setUp(page)
  await server.stop()
  await pick(page, '伸展：完全').click()
  await expect(page.getByRole('alert')).toContainText('沒有存到')
  await isPicked(page, '伸展：完全', false)

  await server.start()
  await pick(page, '伸展：完全').click()
  await isPicked(page, '伸展：完全')
  await closeMessage(page)
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(recorded(server.store())).toEqual({ 伸展: 'gold' })
})

test('a restore replaces the whole store, and the server keeps the one before it', async ({
  page,
  server,
}) => {
  await setUp(page)
  await pick(page, '伸展：完全').click()
  await isPicked(page, '伸展：完全')

  const yesterday = dayOffset(1)
  await restoreSeed(
    page,
    seedBackup([{ id: 'it-bento', name: '便當達標' }], {
      [yesterday]: { 'it-bento': seedRecord('it-bento', yesterday, 'bronze') },
    }),
  )
  await page.getByRole('button', { name: '前一天' }).click()
  await isPicked(page, '便當達標：部分')

  const now = server.store()
  expect(Object.keys(now.items)).toEqual(['it-bento'])
  expect(Object.keys(now.itemVersions)).toEqual(['ver-it-bento'])
  expect(recorded(now)).toEqual({ 便當達標: 'bronze' })
  expect(server.copiesBeforeReplace().map(recorded)).toEqual([{ 伸展: 'gold' }])
})

test('it never asks for a backup, however old the last one: no copy lives on the device', async ({
  page,
  server,
}) => {
  const longAgo = dayOffset(30)
  const backup = seedBackup([{ id: 'it-bento', name: '便當達標' }], {
    [longAgo]: { 'it-bento': seedRecord('it-bento', longAgo, 'gold') },
  })
  await openOn(page, server, { ...backup, settings: { ...backup.settings, lastBackupAt: null } })
  await expect(pick(page, '便當達標：完全')).toBeVisible()
  await expect(page.getByText('沒有下載備份')).toHaveCount(0)
})
