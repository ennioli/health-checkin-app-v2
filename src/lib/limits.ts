import type { Band, EarnedBadge, TimeAnchor } from '../types'
import { isValidTime } from './dates'

/**
 * A limit as it was typed, made into what the judging reads: 7:30 is the time 07:30, anything else a number. A
 * Chinese keyboard's ： and ， mean what : and , do. What still makes no sense is kept (24:00) or becomes NaN, which a
 * store or a backup file holds as null; validate.ts lets both pass.
 */
function toLimit(typed = ''): number | string | undefined {
  const text = typed.normalize('NFKC').trim()
  if (text === '') return undefined
  if (/^\d{1,2}:\d{2}$/.test(text)) return text.padStart(5, '0')
  return Number(/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(text) ? text.replaceAll(',', '') : text)
}

/** One tier from its text boxes. With all of them empty it has no limits, and is not used. */
export function toBand(badge: EarnedBadge, typed: { min?: string; max?: string }): Band {
  const min = toLimit(typed.min)
  const max = toLimit(typed.max)
  return { badge, ...(min !== undefined && { min }), ...(max !== undefined && { max }) }
}

/**
 * Where a new time item cuts its day. A limit from 21:00 to 03:59 is a bedtime, which can run past midnight, so that
 * day starts at noon. Any other is about the day itself: a wake time, or the last meal, which is not late at 07:00.
 */
export function anchorFor(bands: Band[] = []): TimeAnchor {
  const isBedtime = (limit?: number | string) =>
    isValidTime(limit) && (limit >= '21:00' || limit < '04:00')
  return bands.some(({ min, max }) => isBedtime(min) || isBedtime(max)) ? 'noon' : 'midnight'
}
