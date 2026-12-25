import { expect, type Page } from '@playwright/test'
import { openAllCards, type seedBackup } from '../e2e/seed'
import type { CheckinServer, StoreFile } from './server'

export async function open(page: Page) {
  await page.goto('./')
  await openAllCards(page)
  await page.reload()
}

/** First run: every item that is ticked by default. */
export async function setUp(page: Page) {
  await open(page)
  await page.getByRole('button', { name: /開始使用/ }).click()
  await expect(page.locator('.topbar')).toBeVisible()
}

type Backup = Omit<ReturnType<typeof seedBackup>, 'settings'> & { settings: object }

/** Puts a made-up backup into the store and opens the page on it. */
export async function openOn(
  page: Page,
  server: CheckinServer,
  { definitions, records, settings }: Backup,
) {
  const snapshot = {
    items: definitions.map((d) => d.item),
    versions: definitions.flatMap((d) => d.versions),
    records: Object.values(records).flatMap((day) => Object.values(day)),
    settings,
  }
  await server.writeElsewhere({ op: 'replaceAll', snapshot })
  await open(page)
  await expect(page.locator('.topbar')).toBeVisible()
}

/** The page goes into the background, as when the screen is locked, or comes back from there. */
export const turn = (page: Page, state: 'hidden' | 'visible') =>
  page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)

/** Leaves the page and comes back to it, as when the owner picks up the other device. */
export async function comeBackTo(page: Page) {
  await turn(page, 'hidden')
  await turn(page, 'visible')
}

/** The server stores the next entry, but its answer never gets back to the page. */
export const loseTheAnswer = (page: Page) =>
  page.route(
    '**/api/ops',
    async (route) => {
      await route.fetch()
      await route.abort()
    },
    { times: 1 },
  )

/** The next entry is refused, though not before the function handed back here is called. */
export async function refuseLater(page: Page) {
  let refuse = () => {}
  const called = new Promise<void>((done) => (refuse = done))
  await page.route(
    '**/api/ops',
    async (route) => {
      await called
      await route.fulfill({ status: 502, body: '{}' })
    },
    { times: 1 },
  )
  return refuse
}

/** The message at the top of the page stays until this. */
export const closeMessage = (page: Page) => page.getByRole('button', { name: '關閉訊息' }).click()

export const pick = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
export const isPicked = (page: Page, name: string, picked = true) =>
  expect(pick(page, name)).toHaveAttribute('aria-pressed', String(picked))
export const field = (page: Page, name: string) => page.getByRole('spinbutton', { name })
export const snacks = (page: Page) =>
  page.locator('.item-row', { has: page.getByText('零食甜食', { exact: true }) }).locator('.count')

/** What the store holds, by item name. */
export function recorded({ items, records }: StoreFile) {
  return Object.fromEntries(Object.values(records).map((r) => [items[r.itemId].name, r.value]))
}
