import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { addDays, formatDateHuman, goneOn, today, turnedTo } from './lib/dates'
import { useStore } from './store'
import { About } from './ui/About'
import { CheckinView } from './ui/CheckinView'
import { DataPage } from './ui/DataPage'
import { Onboarding } from './ui/Onboarding'
import { Plan } from './ui/Plan'
import { UpdatePrompt } from './ui/UpdatePrompt'
import { WeekView } from './ui/WeekView'

// 近一週 is a sub-page like the rest (owner 2026-09-02): a permanent
// 打卡/近一週 switch cost a row on every screen for a view opened once a week.
type SubPage = 'week' | 'plan' | 'data' | 'about' | null

const SUBPAGE_TITLE = {
  week: '近一週',
  plan: '計畫',
  data: '資料',
  about: '關於',
} as const

const CLOCK_MS = 30_000

/** The day on the screen. It goes on with the clock, or what he taps in the morning would count for yesterday. */
function useDate() {
  const [shown, setShown] = useState(() => turnedTo(today()))
  useEffect(() => {
    /** Where the input method holds half a word. The day waits for the rest of it. */
    let halfAWord: EventTarget | null = null
    const compose = ({ type, target }: Event) =>
      void (halfAWord = type === 'compositionstart' ? target : null)
    // At once, so that a tap or a key that comes before any other sign of the morning is already one on the new day.
    const goOn = () => {
      const box = document.activeElement
      if (halfAWord && halfAWord === box) return
      flushSync(() => setShown((shown) => goneOn(shown)))
      if (box?.isConnected) return
      // The note of the new day is a box of its own (ui/controls.tsx): what he types goes on there.
      const note = document.getElementById(box?.id ?? '')
      if (!(note instanceof HTMLTextAreaElement)) return
      note.focus()
      note.setSelectionRange(note.value.length, note.value.length)
    }
    const signs = ['visibilitychange', 'click', 'keydown']
    const words = ['compositionstart', 'compositionend']
    for (const sign of signs) window.addEventListener(sign, goOn, true)
    for (const event of words) window.addEventListener(event, compose, true)
    const clock = setInterval(goOn, CLOCK_MS)
    return () => {
      for (const sign of signs) window.removeEventListener(sign, goOn, true)
      for (const event of words) window.removeEventListener(event, compose, true)
      clearInterval(clock)
    }
  }, [])
  // The server build's message about an entry says its day when that is not this one (lib/db-server.ts).
  useEffect(
    () => void window.dispatchEvent(new CustomEvent('checkin:day', { detail: shown.date })),
    [shown.date],
  )
  return [shown, (date: string) => setShown(turnedTo(date))] as const
}

export default function App() {
  const store = useStore()
  const [{ date, wakingDay }, setDate] = useDate()
  const [menuOpen, setMenuOpen] = useState(false)
  const [subPage, setSubPage] = useState<SubPage>(null)

  if (store.loading) {
    return (
      <div className="app">
        <main className="main">
          <p className="muted">載入中…</p>
        </main>
      </div>
    )
  }

  const needsOnboarding = !store.snapshot.settings.onboarded && store.snapshot.items.length === 0
  if (needsOnboarding) {
    return (
      <div className="app">
        <main className="main">
          <UpdatePrompt />
          <Onboarding store={store} />
        </main>
      </div>
    )
  }

  const todayKey = today()
  const isToday = date === todayKey

  const openSubPage = (page: SubPage) => {
    setSubPage(page)
    setMenuOpen(false)
  }

  // 計畫 / 資料 are full sub-pages reached from the menu — never on the main
  // screen, per the owner's call.
  if (subPage) {
    return (
      <div className="app">
        <main className="main">
          <div className="subpage-head">
            <button type="button" aria-label="返回" onClick={() => setSubPage(null)}>
              ← 返回
            </button>
            <h1>{SUBPAGE_TITLE[subPage]}</h1>
          </div>
          {subPage === 'week' ? (
            <WeekView
              store={store}
              date={date}
              onPickDate={(d) => {
                setDate(d)
                setSubPage(null)
              }}
            />
          ) : subPage === 'plan' ? (
            <Plan store={store} />
          ) : subPage === 'data' ? (
            <DataPage store={store} />
          ) : (
            <About />
          )}
        </main>
      </div>
    )
  }

  return (
    <div className="app">
      <main className="main">
        <UpdatePrompt />

        <header className="topbar">
          <button
            type="button"
            className="nav-arrow"
            aria-label="前一天"
            onClick={() => setDate(addDays(date, -1))}
          >
            ‹
          </button>
          <div className="date-main" style={{ position: 'relative' }}>
            <strong>{date.replaceAll('-', '/')}</strong>
            <span className="muted">
              {formatDateHuman(date).split(' ')[1]}
              {isToday ? '・今天' : ''}
            </span>
            {/* Invisible native picker over the date text: tap to jump. */}
            <input
              type="date"
              aria-label="選擇日期"
              value={date}
              max={todayKey}
              onChange={(e) => e.target.value && setDate(e.target.value)}
              style={{
                position: 'absolute',
                inset: 0,
                opacity: 0,
                width: '100%',
                height: '100%',
                minHeight: 0,
              }}
            />
          </div>
          {!isToday ? (
            <button type="button" className="today-link active" onClick={() => setDate(todayKey)}>
              今天
            </button>
          ) : null}
          <button
            type="button"
            className="nav-arrow"
            aria-label="後一天"
            disabled={date >= todayKey}
            onClick={() => setDate(addDays(date, 1))}
          >
            ›
          </button>
          <button
            type="button"
            className="nav-arrow"
            aria-label="選單"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(true)}
          >
            ☰
          </button>
        </header>

        <CheckinView
          store={store}
          date={date}
          wakingDay={wakingDay}
          onOpenData={() => openSubPage('data')}
        />
      </main>

      {menuOpen ? (
        <>
          <div className="drawer-backdrop" onClick={() => setMenuOpen(false)} />
          <nav className="drawer" aria-label="選單">
            <div className="row-between">
              <strong>選單</strong>
              <button type="button" className="small ghost" aria-label="關閉選單" onClick={() => setMenuOpen(false)}>
                ✕
              </button>
            </div>
            <button type="button" className="menu-item" onClick={() => openSubPage('week')}>
              📅 近一週（徽章矩陣）
            </button>
            <button type="button" className="menu-item" onClick={() => openSubPage('plan')}>
              🎯 計畫（項目與標準）
            </button>
            <button type="button" className="menu-item" onClick={() => openSubPage('data')}>
              💾 資料（備份・還原）
            </button>
            <button type="button" className="menu-item" onClick={() => openSubPage('about')}>
              ℹ️ 關於（版本）
            </button>
            <p className="menu-note">
              資料只存在這台裝置的瀏覽器。
              {store.snapshot.settings.lastBackupAt
                ? `最近備份：${new Date(store.snapshot.settings.lastBackupAt).toLocaleDateString('zh-TW')}`
                : '尚未備份過。'}
            </p>
          </nav>
        </>
      ) : null}
    </div>
  )
}
