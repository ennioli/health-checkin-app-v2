import { expect, test, type Page } from '@playwright/test'
import { dayOffset, readStore, restoreSeed, seedBackup, seedRecord } from './seed'

/**
 * What is typed or tapped is what gets stored. e2e-server/entry.spec.ts has the
 * same for the server build, where every write takes as long as the connection.
 */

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
const weight = (page: Page) => page.getByRole('spinbutton', { name: '晨測體重' })

test('a number typed digit by digit, with a zero after the point', async ({ page }) => {
  await restoreSeed(page, seedBackup([WEIGHT]))
  await weight(page).pressSequentially('70.05', { delay: 100 })
  await expect(weight(page)).toHaveValue('70.05')
  await page.reload()
  await expect(weight(page)).toHaveValue('70.05')
})

test('a stray letter after a number does not take the number away', async ({ page }) => {
  await restoreSeed(page, seedBackup([WEIGHT]))
  await weight(page).pressSequentially('70e', { delay: 100 })
  await page.reload()
  await expect(weight(page)).toHaveValue('70')
})

for (const how of ['reload', 'close', 'navigate'] as const) {
  test(`a note typed just before the page goes away (${how}) is there again`, async ({
    page,
    context,
  }) => {
    await restoreSeed(page, seedBackup([NOTE]))
    await note(page).pressSequentially('hello', { delay: 20 })
    if (how === 'reload') await page.reload()
    else if (how === 'close') await page.close()
    else await page.goto('about:blank')

    const again = how === 'close' ? await context.newPage() : page
    await again.goto('./')
    await expect(note(again)).toHaveValue('hello')
  })
}

test('a note and a number stay with the day they were typed on', async ({ page }) => {
  const yesterday = dayOffset(1)
  await restoreSeed(
    page,
    seedBackup([WEIGHT, NOTE], {
      [yesterday]: {
        'it-weight': seedRecord('it-weight', yesterday, 71.2),
        'it-note': seedRecord('it-note', yesterday, '昨天的備註'),
      },
    }),
  )
  // On an iPhone a tap on a button leaves the focus in the field, so nothing
  // tells it that the typing is over.
  const tap = (name: string) => page.getByRole('button', { name }).dispatchEvent('click')
  await weight(page).pressSequentially('70.4', { delay: 100 })
  await tap('前一天')
  await expect(weight(page)).toHaveValue('71.2')
  await tap('後一天')
  await note(page).fill('今天寫的')
  await tap('前一天')
  await expect(note(page)).toHaveValue('昨天的備註')
  await page.waitForTimeout(1000) // past the pause after which a note is stored

  await page.reload()
  await expect(note(page)).toHaveValue('今天寫的')
  await expect(weight(page)).toHaveValue('70.4')
  await tap('前一天')
  await expect(note(page)).toHaveValue('昨天的備註')
  await expect(weight(page)).toHaveValue('71.2')
})

test('a restore brings its own settings, not those the page had before', async ({ page }) => {
  const suggestionSnoozedUntil = { 'it-stretch': dayOffset(-7) }
  const backup = seedBackup([
    { id: 'it-stretch', name: '伸展' },
    { id: 'it-bento', name: '便當達標' },
  ])
  await restoreSeed(page, { ...backup, settings: { ...backup.settings, suggestionSnoozedUntil } })

  await expect(page.locator('.banner', { hasText: '便當達標' })).toBeVisible()
  await expect(page.locator('.banner', { hasText: '伸展' })).toHaveCount(0)
})

test('a cleared blood pressure is gone, and no default takes its place', async ({ page }) => {
  const [today, bp] = [dayOffset(0), { id: 'it-bp', category: 'bp', name: '早', dataType: 'bp' }]
  await restoreSeed(
    page,
    seedBackup([{ ...bp, presetKey: 'bp_morning', scoring: 'none', required: false }], {
      [today]: { 'it-bp': seedRecord('it-bp', today, '118/75') },
    }),
  )
  const half = (name: string) => page.getByRole('spinbutton', { name: `早 ${name}` })
  const stored = async () =>
    (await readStore<{ value: string }>(page, 'records')).map((record) => record.value)

  for (const [first, second, left] of [
    ['舒張壓', '收縮壓', '118/'],
    ['收縮壓', '舒張壓', '/75'],
  ]) {
    await half(first).fill('')
    await expect.poll(stored).toEqual([left])
    await half(second).fill('')
    await expect.poll(stored).toEqual([])
    await expect(half('收縮壓')).toHaveValue('')
    await expect(half('舒張壓')).toHaveValue('')

    // On the first entry the other half still comes along at its default.
    await half('收縮壓').fill('118')
    await expect.poll(stored).toEqual(['118/80'])
    await half('舒張壓').fill('75')
    await expect.poll(stored).toEqual(['118/75'])
  }
})
