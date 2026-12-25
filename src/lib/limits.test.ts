import { describe, expect, it } from 'vitest'
import { anchorFor, toBand } from './limits'

describe('toBand — a tier from what is typed in its boxes', () => {
  it.each([
    ['7.5', 7.5],
    [' 2000 ', 2000],
    ['0', 0],
    ['23:00', '23:00'],
    ['7:30', '07:30'],
    ['0:15', '00:15'],
    ['23：00', '23:00'], // as a Chinese keyboard types it
    ['２３：００', '23:00'],
    ['7：30', '07:30'],
    ['2,000', 2000],
    ['2，000', 2000],
    ['1,234,567.5', 1234567.5],
  ])('%j is the limit %j', (typed, limit) => {
    expect(toBand('gold', { min: typed })).toEqual({ badge: 'gold', min: limit })
    expect(toBand('gold', { max: typed })).toEqual({ badge: 'gold', max: limit })
  })

  it('empty boxes leave no limit behind, not even an undefined one', () => {
    expect(Object.keys(toBand('gold', { min: '', max: ' ' }))).toEqual(['badge'])
    expect(Object.keys(toBand('gold', { max: '60' }))).toEqual(['badge', 'max'])
  })
})

describe('anchorFor — where the day of a new time item is cut', () => {
  const upTo = (...limits: string[]) => anchorFor(limits.map((max) => toBand('gold', { max })))

  it.each(['21:00', '23:30', '00:00', '0:30', '03:59'])('%s is a bedtime', (limit) => {
    expect(upTo(limit)).toBe('noon')
  })

  it.each(['04:00', '5:30', '07:30', '13:00', '18:00', '20:00', '20:59'])('%s is not', (limit) => {
    expect(upTo(limit)).toBe('midnight')
  })

  it('one bedtime limit is enough', () => {
    expect(upTo('20:30', '21:30', '22:30')).toBe('noon')
    expect(upTo('18:00', '19:00', '20:00')).toBe('midnight')
  })

  it('without a time to go by it stays at midnight', () => {
    expect(anchorFor()).toBe('midnight')
    expect(upTo('later')).toBe('midnight')
  })
})
