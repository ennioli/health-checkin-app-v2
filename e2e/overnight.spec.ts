import { expect, test, type Page } from '@playwright/test'
import { dayOffset, openPlan, readStore, restoreSeed, seedBackup, showsDay } from './seed'

/** A page that stays open overnight: last evening it was opened, this morning he goes on with it. */

const [EVENING, MORNING] = [dayOffset(1), dayOffset(0)]
const at = (day: string, time: string) => new Date(`${day}T${time}:00`)

const BENTO = { id: 'it-bento', name: '便當達標' }
const WEIGHT = {
  id: 'it-weight',
  name: '晨測體重',
  dataType: 'number',
  unit: 'kg',
  presetKey: 'weight_morning',
  scoring: 'recorded',
}
const BP = { category: 'bp', dataType: 'bp', scoring: 'none', required: false }
const NOTE = {
  id: 'it-note',
  category: 'mind',
  name: '今日備註',
  dataType: 'text',
  presetKey: 'note',
  scoring: 'none',
  required: false,
}
const ITEMS = [
  BENTO,
  WEIGHT,
  { ...BP, id: 'it-bp-morning', name: '早', presetKey: 'bp_morning' },
  { ...BP, id: 'it-bp-evening', name: '晚', presetKey: 'bp_evening' },
  NOTE,
]
const gold = (page: Page) => page.getByRole('button', { name: '便當達標：完全' })
const isPicked = (page: Page, picked: boolean) =>
  expect(gold(page)).toHaveAttribute('aria-pressed', String(picked))
const note = (page: Page) => page.getByRole('textbox', { name: '今日備註' })
const yesterday = (page: Page) => page.getByRole('button', { name: '前一天' })

/** What is stored, by day and by item. */
async function stored(page: Page) {
  const records = await readStore<{ key: string; value: unknown }>(page, 'records')
  return Object.fromEntries(records.map(({ key, value }) => [key, value]))
}

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: at(EVENING, '22:00') })
  await restoreSeed(page, seedBackup(ITEMS))
  await showsDay(page, EVENING)
})

test('goes on to the new day at four, and what is tapped then is recorded there', async ({
  page,
}) => {
  await gold(page).click()
  await isPicked(page, true)

  await page.clock.fastForward('05:59:00') // 03:59: the night is not over yet
  await showsDay(page, EVENING)
  await isPicked(page, true)

  await page.clock.fastForward('02:00')
  await showsDay(page, MORNING)
  await expect(page.locator('.topbar')).toContainText('今天')
  await isPicked(page, false)
  await gold(page).click()
  await isPicked(page, true)

  await yesterday(page).click()
  await isPicked(page, true) // last evening's was not taken away
})

/** The laptop was asleep: the clock has gone on, and nothing on the page has run since. */
const wakeUp = (page: Page, day = MORNING, time = '08:00') =>
  page.clock.setSystemTime(at(day, time))
/** Now something has: the page looks at the clock by itself every 30 seconds. */
const halfAMinute = (page: Page) => page.clock.runFor(31_000)

test('the first tap of the morning counts for the new day', async ({ page }) => {
  await gold(page).click()
  await isPicked(page, true)
  await wakeUp(page)
  await gold(page).click() // on the old day this would take the pick away
  await showsDay(page, MORNING)
  await isPicked(page, true)
  await yesterday(page).click()
  await isPicked(page, true)
})

test('so does the first key, in a field he had left the cursor in', async ({ page }) => {
  const weight = page.getByRole('spinbutton', { name: '晨測體重' })
  await weight.pressSequentially('71')
  await wakeUp(page)
  await weight.pressSequentially('70.4')
  await showsDay(page, MORNING)
  await expect(weight).toHaveValue('70.4')
  await yesterday(page).click()
  await expect(weight).toHaveValue('71')
})

test.describe('a note', () => {
  const BOTH = { [`${EVENING}|it-note`]: 'late', [`${MORNING}|it-note`]: 'early' }

  test('that is the first thing he taps in the morning: what he types goes there, under the new day', async ({
    page,
  }) => {
    await note(page).fill('late')
    await note(page).blur()
    await wakeUp(page)
    await note(page).click()
    await showsDay(page, MORNING)
    await page.keyboard.type('early')
    await expect(note(page)).toHaveValue('early')
    await expect.poll(() => stored(page)).toEqual(BOTH)
  })

  test('that he had left the cursor in: so does what he types there first thing in the morning', async ({
    page,
  }) => {
    await note(page).pressSequentially('late')
    await wakeUp(page)
    await page.keyboard.type('early')
    await showsDay(page, MORNING)
    await expect(note(page)).toHaveValue('early')
    await expect.poll(() => stored(page)).toEqual(BOTH)
  })

  test('he is typing as it strikes four: not a word is lost, each is stored under its own day', async ({
    page,
  }) => {
    await wakeUp(page, MORNING, '03:59')
    await note(page).pressSequentially('late')
    await wakeUp(page, MORNING, '04:01')
    await halfAMinute(page)
    await showsDay(page, MORNING)
    await page.keyboard.type('early')
    await expect(note(page)).toHaveValue('early')
    await expect.poll(() => stored(page)).toEqual(BOTH)
  })

  test('with half a word in the input method at four: the day waits until that word is chosen', async ({
    page,
  }) => {
    // As in checkin.spec.ts: the letters stand in the box, but they are no text yet.
    const compose = (event: 'compositionstart' | 'compositionend', text: string) =>
      note(page).evaluate(
        (box: HTMLTextAreaElement, [event, text]) => {
          const type = (isComposing: boolean) => {
            box.setRangeText(text, 0, box.value.length, 'end')
            box.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing }))
          }
          if (event === 'compositionend') type(false)
          box.dispatchEvent(new CompositionEvent(event, { bubbles: true, data: text }))
          if (event === 'compositionstart') type(true)
        },
        [event, text] as const,
      )
    await wakeUp(page, MORNING, '03:59')
    await note(page).focus()
    await compose('compositionstart', 'ㄨㄢˇ')
    await wakeUp(page, MORNING, '04:01')
    await halfAMinute(page)
    await showsDay(page, EVENING)
    await compose('compositionend', '晚')
    await halfAMinute(page)
    await showsDay(page, MORNING)
    await expect(note(page)).toHaveValue('')
    await expect(note(page)).toBeFocused()
    await expect.poll(() => stored(page)).toEqual({ [`${EVENING}|it-note`]: '晚' })
  })

  test('is left alone when he turns to another day himself: the keyboard stays away', async ({
    page,
  }) => {
    await note(page).fill('late')
    await yesterday(page).dispatchEvent('click') // as on an iPhone, where the focus stays in the box
    await showsDay(page, dayOffset(2))
    await expect(note(page)).not.toBeFocused()
  })
})

test.describe('two fields that share a row', () => {
  const systolic = (page: Page, which: string) =>
    page.getByRole('spinbutton', { name: `${which} 收縮壓` })
  const switchTo = (page: Page, which: string) =>
    page.getByRole('button', { name: `切換到 ${which}` }).click()

  test('last evening he had switched to the second: the first reading of the morning goes into the first', async ({
    page,
  }) => {
    await switchTo(page, '晚')
    await systolic(page, '晚').fill('118')
    await yesterday(page).click()
    await expect(systolic(page, '晚')).toBeVisible() // turning to another day himself leaves it as it is
    await page.getByRole('button', { name: '今天', exact: true }).click()

    await wakeUp(page)
    await systolic(page, '晚').click()
    await page.keyboard.type('121')
    await showsDay(page, MORNING)
    await expect(systolic(page, '早')).toHaveValue('121')
    await expect
      .poll(() => stored(page))
      .toEqual({ [`${EVENING}|it-bp-evening`]: '118/80', [`${MORNING}|it-bp-morning`]: '121/80' })
    await yesterday(page).click()
    await expect(systolic(page, '早')).toBeVisible() // it is the first one everywhere now
  })

  test('the first tap of the morning is on the switch: it leads to the field it named', async ({
    page,
  }) => {
    await switchTo(page, '晚')
    await wakeUp(page)
    await switchTo(page, '早')
    await showsDay(page, MORNING)
    await expect(systolic(page, '早')).toBeVisible()

    await wakeUp(page, dayOffset(-1))
    await switchTo(page, '晚')
    await showsDay(page, dayOffset(-1))
    await expect(systolic(page, '晚')).toBeVisible()
  })
})

test('a day he turned back to stays, and 「今天」 leads to the new day', async ({ page }) => {
  await yesterday(page).click()
  await showsDay(page, dayOffset(2))
  await page.clock.fastForward('10:00:00')
  await showsDay(page, dayOffset(2))
  await page.getByRole('button', { name: '今天', exact: true }).click()
  await showsDay(page, MORNING)
})

test('a look at the day before after midnight, and back: it is still that evening, and in the morning the page goes on', async ({
  page,
}) => {
  await gold(page).click()
  await isPicked(page, true)
  await wakeUp(page, MORNING, '00:10')
  await yesterday(page).click()
  await showsDay(page, dayOffset(2))
  await page.getByRole('button', { name: '後一天' }).click()
  await showsDay(page, EVENING)

  await wakeUp(page)
  await gold(page).click()
  await showsDay(page, MORNING)
  await expect
    .poll(() => stored(page))
    .toEqual({ [`${EVENING}|it-bento`]: 'gold', [`${MORNING}|it-bento`]: 'gold' })
})

test('a page last used the day before yesterday goes on to the evening that is not over yet', async ({
  page,
}) => {
  await wakeUp(page, dayOffset(-1), '00:30')
  await gold(page).click()
  await showsDay(page, MORNING)
  await expect.poll(() => stored(page)).toEqual({ [`${MORNING}|it-bento`]: 'gold' })
})

/** The versions made since the page was opened. */
async function newVersions(page: Page) {
  const versions = await readStore<{ id: string; effectiveFrom: string }>(page, 'itemVersions')
  return versions.filter(({ id }) => !ITEMS.some((item) => id === `ver-${item.id}`))
}

for (const [when, time] of [
  ['in the morning', '08:00'],
  ['after midnight', '00:30'],
]) {
  test(`an item added ${when} on a plan page from the evening starts on the new day`, async ({
    page,
  }) => {
    await openPlan(page)
    await wakeUp(page, MORNING, time)
    await page.getByRole('button', { name: '＋ 伸展' }).click()
    await expect(page.locator('.item-name', { hasText: '伸展' })).toBeVisible()
    expect((await newVersions(page)).map((version) => version.effectiveFrom)).toEqual([MORNING])
  })
}

test('a new standard, in a dialog that stayed open overnight, starts on the new day, or on the one he chose', async ({
  page,
}) => {
  await openPlan(page)
  const from = page.getByLabel('生效日')
  const edit = () => page.getByRole('button', { name: '編輯標準' }).first().click()
  const save = async () => {
    await page.getByRole('button', { name: '儲存為新版次' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  await edit()
  await expect(from).toHaveValue(EVENING)
  await wakeUp(page)
  await halfAMinute(page)
  await expect(from).toHaveValue(MORNING)
  await expect(page.getByRole('dialog')).toContainText(`只影響 ${MORNING} 起的簽到`)
  await save()
  expect((await newVersions(page)).map((version) => version.effectiveFrom)).toEqual([MORNING])

  await edit()
  await from.fill(EVENING)
  await wakeUp(page, dayOffset(-1))
  await save()
  const all = (await newVersions(page)).map((version) => version.effectiveFrom)
  expect(all.sort()).toEqual([EVENING, MORNING])
})
