import { formatDateHuman } from './dates'

/**
 * The words of the server build's message (`db-server.ts`) about entries that were not stored. It stays until he
 * closes it, so it names what was lost: by then he may have entered something else.
 */
export interface LostEntry {
  /** What it was. An item's own name goes into the 「」: '「」', '「」的新標準', '設定'. */
  what: string
  item?: string
  /** The day it was entered for, if any. */
  day?: string
  /** What the server answered; none when no answer came. */
  status?: number
  /** Free text: his words are still in their box, and go out again by themselves. */
  words?: boolean
  /** That note was written on another device since: his words stay there until he has put the two together. */
  clash?: boolean
  /** A full replace without an answer: it may be in all the same. */
  unsure?: boolean
}

export const OFFLINE = '連不上 Mac Studio：這台裝置的 Tailscale 有開嗎？'
const OFFLINE_SHORT = '連不上 Mac Studio：Tailscale 有開嗎？'
const UNSURE = '不確定資料換掉了沒有；連上後重新整理看看。'

/** A name as it is, or cut to that many letters. */
const LENGTHS = [Infinity, 12, 8, 5]

function named({ what, item }: LostEntry, length: number): string {
  if (item === undefined) return what.replace(/「」的?/, '') || '打卡' // an item that is gone by now, or no item at all
  const letters = [...item]
  const name = letters.length > length ? `${letters.slice(0, length - 1).join('')}…` : item
  return what.replace('「」', () => `「${name}」`)
}

/** Said only when it is not the day on the screen. */
const dayOf = ({ day }: LostEntry, shownDay: string): string =>
  day === undefined || day === shownDay ? '' : `${formatDateHuman(day).split(' ')[0]} 的`

/** 「冥想」、「伸展」、12/24 的「肌力」、「便當達標」 */
function listed(lost: LostEntry[], shownDay: string): string {
  const days = new Map<string, string[]>([['', []]])
  for (const entry of lost) {
    const day = dayOf(entry, shownDay)
    days.set(day, [...(days.get(day) ?? []), named(entry, Infinity)])
  }
  return [...days]
    .flatMap(([day, names]) => (names.length > 0 ? day + names.join('、') : []))
    .join('、')
}

/**
 * What the message says, the newest entry first in `lost`. The fullest text comes first and the shortest last: the
 * page takes the first one that fits on two lines. `wordsWait`: a note that is not among them has words in its box that
 * are not stored, so nothing here may ask for a reload.
 */
export function lostMessage(lost: LostEntry[], shownDay: string, wordsWait = false): string[] {
  const all = lost.length
  // Before anything else: the other texts ask him to reload, and that would cost him the words that wait in a box.
  const clash =
    lost.find((one) => one.clash && one.day === shownDay) ?? lost.find((one) => one.clash)
  if (clash) {
    const day = dayOf(clash, shownDay)
    const asks = '請把兩段合起來'
    const then =
      all > 1
        ? [`${asks}；另有 ${all - 1} 筆沒有存到。`]
        : [`你打的字還在那一格，${asks}。`, `${asks}。`]
    return LENGTHS.flatMap((length) =>
      then.map((rest) => `別台已經改過${day && ' '}${day}${named(clash, length)}，${rest}`),
    )
  }
  if (lost.some((one) => one.unsure)) return [OFFLINE + UNSURE, `連不上 Mac Studio，${UNSURE}`]

  const [newest] = lost
  const { status } = newest
  const one = (length: number) => dayOf(newest, shownDay) + named(newest, length)
  const names =
    all > 1
      ? [listed(lost, shownDay), ...LENGTHS.map((l) => `${one(l)}等 ${all} 筆`), `${all} 筆`]
      : LENGTHS.map(one)
  const causes = status === undefined ? [OFFLINE, OFFLINE_SHORT] : [`伺服器回 ${status}，`]
  const again = wordsWait ? '再做一次。' : '重新整理後再做一次。'
  const then = lost.some(({ words }) => words) ? '你打的字還在那一格。' : again
  return names.flatMap((name) =>
    causes.map((cause) => `${cause}${name}沒有存到${status === undefined ? '。' : `；${then}`}`),
  )
}
