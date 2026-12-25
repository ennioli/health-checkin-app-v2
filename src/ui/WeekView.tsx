import { Fragment, useMemo, useState } from 'react'
import { BADGE_ICON, CATEGORIES, CATEGORY_LABEL, CATEGORY_SUB } from '../types'
import { addDays, today, weekdayLabel } from '../lib/dates'
import { feastDates, weekCounterTotal, weekDates, weekRows, weekSummary } from '../lib/week'
import { versionInForce } from '../lib/versions'
import type { Store } from '../store'

/**
 * v1-style week review: ONE table for everything, with category header rows
 * spanning the full width. Every cell is judged by the version in force on
 * that cell's day.
 *
 * The columns are a CALENDAR week, Monday to Sunday (owner 2026-09-02). A
 * rolling window ending on the selected day made the header read one range
 * while the weekly contracts underneath it counted another — the snack and
 * drink caps have always been Mon–Sun — so the two now agree, and 上一週 /
 * 下一週 step whole weeks.
 *
 * The window used to be moved with the check-in screen's ‹ › date arrows, but
 * this is a menu page now (owner 2026-09-02) and that header is not on screen —
 * so the controls belong here. They move the window only: the check-in screen
 * stays on its day until a day is tapped (owner 2026-12-25).
 */
export function WeekView({
  store,
  date,
  onPickDate,
}: {
  store: Store
  /** The day of the check-in screen; its week comes up first. */
  date: string
  onPickDate: (date: string) => void
}) {
  const todayKey = today()
  const [steppedTo, setSteppedTo] = useState<string | null>(null)
  const shown = steppedTo ?? date
  const dates = useMemo(() => weekDates(shown), [shown])
  // This week is the last one worth stepping to: the days after today are
  // rendered, but empty, and there is nothing beyond Sunday to look at.
  const isCurrentWeek = dates.includes(todayKey)

  const rows = useMemo(
    () =>
      weekRows(store.snapshot.items, store.versionsByItem, store.recordsByKey, dates, todayKey),
    [store.snapshot.items, store.versionsByItem, store.recordsByKey, dates, todayKey],
  )

  const summary = useMemo(() => weekSummary(rows, todayKey), [rows, todayKey])

  // The weekly contracts count the same seven days the table shows, now that
  // the table is itself a calendar week.
  const calWeek = dates
  const feastItem = store.snapshot.items.find((i) => i.presetKey === 'feast_day') ?? null
  const exempt = useMemo(
    () => feastDates(feastItem?.id ?? null, store.recordsByKey, calWeek),
    [feastItem, store.recordsByKey, calWeek],
  )
  // Every capped counter gets its own chip — 零食甜食 and 含糖飲料 are separate
  // weekly contracts (owner 2026-08-31), and looking up one preset key by name
  // would have shown whichever of them happened to be hard-coded here.
  const capped = useMemo(
    () =>
      store.snapshot.items.flatMap((item) => {
        if (item.dataType !== 'counter') return []
        const cap = versionInForce(store.versionsByItem.get(item.id) ?? [], shown)?.weeklyCap
        if (cap === undefined) return []
        return [
          { item, cap, total: weekCounterTotal(item.id, store.recordsByKey, calWeek, exempt) },
        ]
      }),
    [store.snapshot.items, store.versionsByItem, store.recordsByKey, shown, calWeek, exempt],
  )

  const range = `${fmtShort(dates[0])} – ${fmtShort(dates[6])}`

  return (
    <section className="card" aria-label="近一週">
      <div className="cat-head">
        <span className="cat-name">近一週</span>
        <span className="cat-sub">{range}</span>
      </div>

      <div className="week-nav">
        <button type="button" className="small" onClick={() => setSteppedTo(addDays(shown, -7))}>
          ‹ 上一週
        </button>
        <button
          type="button"
          className="small"
          disabled={isCurrentWeek}
          onClick={() => {
            const next = addDays(shown, 7)
            setSteppedTo(next < todayKey ? next : todayKey) // the caps shown are those of that day
          }}
        >
          下一週 ›
        </button>
        <span className="spacer" />
        <button
          type="button"
          className="small ghost"
          disabled={isCurrentWeek}
          onClick={() => setSteppedTo(todayKey)}
        >
          回到本週
        </button>
      </div>

      <p className="muted" style={{ marginTop: 0 }}>
        一～日 {range}；左右滑動看全部日期，點日期欄跳到那天的打卡。
      </p>

      <div className="row" style={{ marginBottom: 8 }}>
        <span className="pill ok">達成 {summary.achieved}</span>
        <span className="pill bad">未達 {summary.missed}</span>
        <span className="pill warn">未填 {summary.unfilled}</span>
        <span className="pill">不適用 {summary.notApplicable}</span>
        {capped.map((c) => (
          <span
            key={c.item.id}
            className={`chip${c.total > c.cap ? ' over' : ''}`}
            title="本週（週一至週日）累計，大餐日不計"
          >
            週{c.item.name} {c.total}/{c.cap}
          </span>
        ))}
        {feastItem ? (
          <span className="chip" title="本週（週一至週日）">
            大餐日 {exempt.size}/1
          </span>
        ) : null}
      </div>

      <div className="scroll-x">
        <table className="week-table">
          <thead>
            <tr>
              <th style={{ width: '26%' }} />
              {dates.map((d) => (
                <th
                  key={d}
                  className={
                    (d === todayKey ? 'today-col ' : '') + (d === date ? 'sel-col' : '')
                  }
                >
                  <button
                    type="button"
                    disabled={d > todayKey}
                    onClick={() => onPickDate(d)}
                    title={d > todayKey ? '還沒到' : `前往 ${d}`}
                  >
                    {fmtShort(d)}
                    <br />
                    {weekdayLabel(d).replace('週', '')}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {CATEGORIES.map((category) => {
              const catRows = rows.filter(
                (r) =>
                  r.item.category === category &&
                  // Hide rows that are disabled across the whole window.
                  r.cells.some((c) => c.outcome && c.outcome.status !== 'disabled'),
              )
              if (catRows.length === 0) return null
              return (
                <Fragment key={category}>
                  <tr className="week-cat-row">
                    <td colSpan={8}>
                      <strong>{CATEGORY_LABEL[category]}</strong>{' '}
                      <span className="muted">{CATEGORY_SUB[category]}</span>
                    </td>
                  </tr>
                  {catRows.map((row) => (
                    <tr key={row.item.id}>
                      <td className="item-name-cell" title={row.item.name}>
                        {row.item.name}
                        {row.item.unit ? (
                          <span className="muted"> {row.item.unit}</span>
                        ) : null}
                      </td>
                      {row.cells.map((cell) => (
                        <td key={cell.date} className={cell.date === date ? 'sel-col' : undefined}>
                          <CellGlyph cell={cell} todayKey={todayKey} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>

      <p className="muted" style={{ marginBottom: 0 }}>
        💎🥇🥈🥉 徽章・✗ 未填（計未達）・— 不適用・數字/✔ 已記錄・· 未填
      </p>
    </section>
  )
}

function CellGlyph({
  cell,
  todayKey,
}: {
  cell: ReturnType<typeof weekRows>[number]['cells'][number]
  todayKey: string
}) {
  const o = cell.outcome
  if (!o || o.status === 'disabled') return <span className="muted">·</span>
  // The legend promises "— 不適用", and a day the item does not apply to is
  // exactly that. Rendering it blank made 腰圍's Sunday-only row read as six
  // empty days instead of one applicable one (owner, 2026-08-30).
  if (o.status === 'notApplicableDay') return <span className="muted">—</span>
  if (o.status === 'markedNotApplicable') return <span className="muted">—</span>
  if (o.status === 'unfilled') {
    if (cell.date > todayKey) return <span className="muted"> </span>
    return o.achieved === false ? (
      <span className="cell-badge" title="未填（計未達）">✗</span>
    ) : (
      <span className="muted" title="尚未填寫">·</span>
    )
  }
  // filled
  if (o.badge) {
    return <span className="cell-badge">{BADGE_ICON[o.badge]}</span>
  }
  const v = o.record?.value
  if (typeof v === 'number') return <span className="cell-badge">{v}</span>
  if (v === true) return <span className="cell-badge">✔</span>
  if (typeof v === 'string' && o.item.dataType === 'bp') {
    return <span className="cell-badge" style={{ fontSize: '0.7rem' }}>{v}</span>
  }
  return <span className="cell-badge">✔</span>
}

function fmtShort(dateKey: string): string {
  return `${Number(dateKey.slice(5, 7))}/${Number(dateKey.slice(8))}`
}
