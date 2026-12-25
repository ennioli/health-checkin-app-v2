import { describe, expect, it } from 'vitest'
import { goneOn, turnedTo } from './dates'

const BEFORE = '2026-12-23'
const EVE = '2026-12-24'
const DAY = '2026-12-25'
const NEXT = '2026-12-26'
const at = (day: string, time: string) => new Date(`${day}T${time}:00`)

/** Turned to `date` then, where does the page stand at that time? */
const standsOn = (date: string, then: Date, now: Date) => goneOn(turnedTo(date, then), now).date

describe('a page that stays open while the clock goes on', () => {
  const evening = at(EVE, '22:00')

  it('stands on 「今天」: goes on to the new day at four in the morning, not at midnight', () => {
    const shown = turnedTo(EVE, evening)
    for (const now of [at(EVE, '23:59'), at(DAY, '00:00'), at(DAY, '03:59')]) {
      expect(goneOn(shown, now)).toBe(shown)
    }
    expect(goneOn(shown, at(DAY, '04:00'))).toEqual({ date: DAY, wakingDay: DAY })
  })

  it('stands on 「今天」, and is looked at again two days later: goes on to that day', () => {
    expect(standsOn(EVE, evening, at(NEXT, '08:00'))).toBe(NEXT)
  })

  it('stands on 「今天」, and is looked at again in the night after the next day: goes on to the evening that is not over yet', () => {
    const inTheNight = goneOn(turnedTo(BEFORE, at(BEFORE, '22:00')), at(DAY, '00:30'))
    expect(inTheNight.date).toBe(EVE)
    expect(goneOn(inTheNight, at(DAY, '08:00')).date).toBe(DAY)
  })

  it('stands on 「今天」, and the clock is put back: goes back with it', () => {
    expect(standsOn(DAY, at(DAY, '10:00'), at(EVE, '22:00'))).toBe(EVE)
  })

  it('stands on a day he turned back to: stays there, also on the mornings after', () => {
    const morning = goneOn(turnedTo('2026-12-20', evening), at(DAY, '08:00'))
    expect(morning.date).toBe('2026-12-20')
    expect(goneOn(morning, at(NEXT, '08:00')).date).toBe('2026-12-20')
  })
})

describe('a day he turns to after midnight, before he has gone to bed', () => {
  it('is the evening that is not over yet: still today, so the page goes on from there in the morning', () => {
    for (const time of ['00:10', '03:59']) {
      expect(standsOn(EVE, at(DAY, time), at(DAY, '08:00'))).toBe(DAY)
    }
    expect(standsOn(EVE, at(DAY, '04:00'), at(DAY, '08:00'))).toBe(EVE) // by then it is a day back
  })

  it('is the new day, which has only just begun: goes on from there a day later, not in the morning', () => {
    const morning = goneOn(turnedTo(DAY, at(DAY, '00:10')), at(DAY, '08:00'))
    expect(morning.date).toBe(DAY)
    expect(goneOn(morning, at(NEXT, '08:00')).date).toBe(NEXT)
  })

  it('is the new day, and the page is not looked at before the day after: goes on to that day', () => {
    expect(standsOn(DAY, at(DAY, '00:10'), at(NEXT, '08:00'))).toBe(NEXT)
  })

  it('is one further back: the page stays there', () => {
    expect(standsOn(BEFORE, at(DAY, '00:10'), at(DAY, '08:00'))).toBe(BEFORE)
  })
})
