import { useEffect, useRef, useState } from 'react'
import type { Badge, Item, ItemVersion, RecordValue } from '../types'
import { BADGE_ICON, BADGE_LABEL, BADGE_PICK_ORDER } from '../types'

/** One-tap five-level picker, worst → best, v1-style. */
export function BadgePicker({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string
  value: RecordValue
  disabled?: boolean
  onChange: (value: RecordValue) => void
}) {
  return (
    <div className="badge-picker" role="group" aria-label={label}>
      {BADGE_PICK_ORDER.map((badge) => (
        <button
          key={badge}
          type="button"
          disabled={disabled}
          aria-pressed={value === badge}
          aria-label={`${label}：${BADGE_LABEL[badge]}`}
          title={BADGE_LABEL[badge]}
          onClick={() => onChange(value === badge ? null : badge)}
        >
          {BADGE_ICON[badge]}
        </button>
      ))}
    </div>
  )
}

export function Counter({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string
  value: RecordValue
  disabled?: boolean
  onChange: (value: RecordValue) => void
}) {
  // Nothing recorded yet still shows 0 — that is the resting state of a counter.
  // It is muted so a real recorded 0 stays distinguishable from an untouched one.
  const committed = typeof value === 'number' && Number.isFinite(value)
  const n = committed ? (value as number) : 0
  return (
    <div className="counter" role="group" aria-label={label}>
      <button
        type="button"
        disabled={disabled || n <= 0}
        aria-label={`${label} 減一`}
        onClick={() => onChange(n - 1 <= 0 ? (n - 1 === 0 ? 0 : null) : n - 1)}
      >
        −
      </button>
      <span
        className="count"
        aria-live="polite"
        style={committed ? undefined : { color: 'var(--muted)' }}
      >
        {n}
      </span>
      <button
        type="button"
        disabled={disabled}
        aria-label={`${label} 加一`}
        onClick={() => onChange(n + 1)}
      >
        ＋
      </button>
    </div>
  )
}

export function Toggle({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string
  value: RecordValue
  disabled?: boolean
  onChange: (value: RecordValue) => void
}) {
  const on = value === true
  return (
    <button
      type="button"
      className="switch"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(on ? null : true)}
    />
  )
}

const NOT_STORED_MS = 2000

/** For the message about what could not be stored (lib/db-server.ts). */
const tell = (what: 'clash' | 'settled', about: unknown) =>
  window.dispatchEvent(new CustomEvent(`checkin:${what}`, { detail: about }))

/**
 * Numeric field with explicit ▲▼ steppers. iOS renders no spinner on a bare
 * number input, so without these the phone would have no tap-to-adjust at
 * all. Stepping from the suggestion commits it (±step).
 *
 * The suggestion (last recorded value, else the preset default) lives in the
 * `placeholder`, never in `value` — it used to be real text in the field, and
 * a suggestion you cannot type over is not a suggestion: the caret landed
 * after it so one keystroke turned 79 into 798, and clearing the field wrote
 * null, which put the suggestion straight back (owner report, 2026-09-13).
 */
function NumField({
  recordKey,
  ariaLabel,
  shown,
  suggestion,
  step,
  beside,
  disabled,
  onCommit,
}: {
  recordKey: string
  ariaLabel: string
  /** The recorded value as a string, or '' while nothing is recorded. */
  shown: string
  /** Muted hint shown while the field is empty; also the ▲▼ starting point. */
  suggestion?: string
  step: number
  /** What is stored together with it: the other half of a blood pressure. */
  beside?: string
  disabled?: boolean
  onCommit: (value: number | null, raw?: string) => Promise<unknown>
}) {
  // What is being typed, and for which record. It stays in the box until the
  // field is left: the store knows "70.0" only as 70, and neither a save nor a
  // download may change the box under the typist's fingers.
  const [typed, setTyped] = useState<{
    recordKey: string
    text: string
    /** One for all the keys of one typing: those that could not be stored. */
    refused: Array<{ reason: unknown; beside?: string }>
  } | null>(null)
  const type = ({ value: text, validity }: HTMLInputElement) => {
    const refused = typed?.recordKey === recordKey ? typed.refused : []
    const now = { recordKey, text, refused }
    setTyped(now)
    if (validity.badInput) return // "70e" reads as '', but the field is not empty
    onCommit(text === '' ? null : Number(text)).then(
      () => {
        // This holds those digits as well, but not what was lost in the other half of a blood pressure.
        for (const lost of refused.splice(0))
          if (lost.beside === beside) tell('settled', lost.reason)
      },
      (reason) => {
        refused.push({ reason, beside })
        // Not stored. Show what is, once the typing has stopped.
        setTimeout(() => setTyped((t) => (t === now ? null : t)), NOT_STORED_MS)
      },
    )
  }
  const decimals = Number.isInteger(step) ? 0 : 1
  const bump = (dir: 1 | -1) => {
    // An empty field steps off the suggestion, so one tap still commits
    // yesterday's value ±step rather than jumping to ±step from zero.
    const from = shown !== '' ? shown : (suggestion ?? '')
    const base = from === '' ? 0 : Number(from)
    const next = Number((base + dir * step).toFixed(decimals))
    setTyped(null)
    void onCommit(next)
  }
  return (
    <span className="stepper">
      <input
        type="number"
        inputMode="decimal"
        step={step}
        placeholder={suggestion ?? '—'}
        aria-label={ariaLabel}
        disabled={disabled}
        value={typed?.recordKey === recordKey ? typed.text : shown}
        onChange={(e) => type(e.target)}
        onBlur={() => setTyped(null)}
      />
      <span className="stepper-btns">
        <button
          type="button"
          tabIndex={-1}
          aria-label={`${ariaLabel} 增加`}
          disabled={disabled}
          onClick={() => bump(1)}
        >
          ▲
        </button>
        <button
          type="button"
          tabIndex={-1}
          aria-label={`${ariaLabel} 減少`}
          disabled={disabled}
          onClick={() => bump(-1)}
        >
          ▼
        </button>
      </span>
    </span>
  )
}

/**
 * Systolic/diastolic pair stored as a single "120/80" string.
 *
 * With no record yet both halves are empty and the preset default sits in
 * their placeholders. Nothing is written until the user touches a field — and
 * the first edit commits both sides, the untouched one at its default, so
 * "adjust one number" stays a one-step act.
 */
export function BPInput({
  recordKey,
  label,
  value,
  fallback,
  disabled,
  onChange,
}: {
  recordKey: string
  label: string
  value: RecordValue
  fallback?: string
  disabled?: boolean
  onChange: (value: RecordValue) => Promise<unknown>
}) {
  const committed = typeof value === 'string'
  const [defSys, defDia] = (fallback ?? '/').split('/')
  const [sys, dia] = committed ? (value as string).split('/') : ['', '']
  // What an edit to one half commits the other at: its default on the first entry, after that what is recorded,
  // so a half that was cleared stays empty.
  const baseSys = committed ? sys : (defSys ?? '')
  const baseDia = committed ? (dia ?? '') : (defDia ?? '')
  const emit = (s: string, d: string) => onChange(s === '' && d === '' ? null : `${s}/${d}`)
  return (
    <div className="row" role="group" aria-label={label} style={{ gap: 4, flexWrap: 'nowrap' }}>
      <NumField
        recordKey={recordKey}
        ariaLabel={`${label} 收縮壓`}
        shown={sys ?? ''}
        suggestion={defSys || undefined}
        step={1}
        beside={baseDia}
        disabled={disabled}
        onCommit={(v) => emit(v === null ? '' : String(v), baseDia)}
      />
      <span className="muted">/</span>
      <NumField
        recordKey={recordKey}
        ariaLabel={`${label} 舒張壓`}
        shown={dia ?? ''}
        suggestion={defDia || undefined}
        step={1}
        beside={baseSys}
        disabled={disabled}
        onCommit={(v) => emit(baseSys, v === null ? '' : String(v))}
      />
    </div>
  )
}

export function YesNo({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string
  value: RecordValue
  disabled?: boolean
  onChange: (value: RecordValue) => void
}) {
  return (
    <div className="badge-picker" role="group" aria-label={label}>
      <button
        type="button"
        disabled={disabled}
        aria-pressed={value === false}
        aria-label={`${label}：沒有`}
        onClick={() => onChange(value === false ? null : false)}
      >
        ✕
      </button>
      <button
        type="button"
        disabled={disabled}
        aria-pressed={value === true}
        aria-label={`${label}：有做到`}
        onClick={() => onChange(value === true ? null : true)}
      >
        ✔
      </button>
    </div>
  )
}

const TEXT_COMMIT_MS = 700

/** Words that were not in yet when their box went from the screen: another day, another page, a folded card. */
const left = new Map<string, { text: string; own: Array<{ text: string }>; forget: () => void }>()

/** Two notes as one, or the longer one where it holds the other. */
const together = (theirs: string, his: string) =>
  theirs.includes(his) ? theirs : his.includes(theirs) ? his : `${theirs}\n${his}`

/**
 * Free-text field that keeps its own draft.
 *
 * Writing straight through to the store on every keystroke round-trips the
 * value through IndexedDB and a full reload, so React pushes `value` back into
 * the element asynchronously — mid-composition on iOS that discards the IME's
 * buffer, and the Pinyin keyboard commits the raw latin letters instead of the
 * characters (owner, 2026-08-30). The draft lives here, the store is written on
 * a pause, and the element is never overwritten while the user is mid-edit.
 */
export function TextField({
  recordKey,
  label,
  value,
  disabled,
  onChange,
}: {
  recordKey: string
  label: string
  value: RecordValue
  disabled?: boolean
  onChange: (value: RecordValue, was?: RecordValue | RecordValue[]) => Promise<boolean>
}) {
  const committed = typeof value === 'string' ? value : ''
  const [found] = useState(() => left.get(recordKey))
  const [draft, setDraft] = useState(found?.text ?? committed)
  const box = useRef<HTMLTextAreaElement>(null)
  // Composing = the IME is holding an unconfirmed buffer; dirty = the draft is
  // ahead of the store. Refs, not state: both are read inside timers and event
  // handlers that must see the current value, not the one from their render.
  const composing = useRef(false)
  const dirty = useRef(found !== undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Latest onChange, so the unmount flush never fires a stale closure.
  const emit = useRef(onChange)
  emit.current = onChange
  // Words that could not be stored stay in the box and go out again on the next
  // pause, on blur or on leaving, whichever comes first. That can be hours
  // later, so they may only replace what is this box's own (`own`): the note
  // they started from and all it has sent since, as an answer can get lost or
  // still be on its way. One written on another device since then stays.
  const refused = useRef(found !== undefined)
  const own = useRef(found?.own ?? [{ text: committed }])
  const sending = useRef(0)
  // By then another device has written this note. His words stay in the box, beside that note, and go nowhere until
  // he has put the two together (owner 2026-12-25).
  const [clash, showClash] = useState(false)
  const clashing = useRef(false)
  const setClash = (now: boolean) => {
    clashing.current = now
    showClash(now)
    if (now) tell('clash', recordKey)
  }

  const adopt = () => {
    setDraft(committed)
    if (sending.current === 0) own.current = [{ text: committed }]
  }
  const giveWay = () => {
    dirty.current = refused.current = false
    setClash(false)
    tell('settled', recordKey)
    adopt()
  }
  const putTogether = () => {
    const both = together(committed, draft)
    own.current = [{ text: committed }] // the note he has just seen: one that is newer still stays
    setClash(false)
    setDraft(both)
    void commit(both)
  }

  // Adopt an external change (a restore, a day switch) only when this field is
  // not mid-edit — otherwise it would yank the text out from under the typist.
  useEffect(() => {
    if (!dirty.current && !composing.current) return adopt()
    const theirs = refused.current && !own.current.some(({ text }) => text === committed)
    // A note that holds all his words is one he can just have, once he is not in the box.
    if (theirs && committed.includes(latest.current) && !box.current?.matches(':focus')) giveWay()
    else setClash(theirs)
  }, [committed])

  const commit = async (text: string) => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    if (!dirty.current || clashing.current) return
    dirty.current = false
    sending.current++
    const was = refused.current ? own.current.map((sent) => sent.text || null) : undefined
    // Sent before and still not in: listed once, or every look at the app would make the request longer, until it
    // is too long to outlive the page.
    const sent = own.current.find((one) => one.text === text) ?? { text }
    if (!own.current.includes(sent)) own.current.push(sent)
    const stored = await emit.current(text || null, was).catch(() => null)
    sending.current--
    if (stored) {
      refused.current = false
      own.current = own.current.slice(own.current.indexOf(sent)) // and what was sent after it
      if (gone.current && !dirty.current && sending.current === 0) gone.current()
      return
    }
    refused.current = dirty.current = true // they stay in the box until they are in
    if (stored === false && gone.current) {
      clashing.current = true // no use sending them again before he is back here
      tell('clash', recordKey)
    }
  }

  const schedule = (text: string) => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      // A pause inside composition is still composition — wait for it to end.
      if (composing.current) return schedule(text)
      void commit(text)
    }, TEXT_COMMIT_MS)
  }

  // Leaving the page without blurring (app switch, screen lock) must not lose
  // the pause window's worth of typing.
  const latest = useRef(draft)
  latest.current = draft
  // Set once the box has gone from the screen with words that were not in yet: forgets them.
  const gone = useRef<(() => void) | null>(null)
  useEffect(() => {
    const flush = () => void commit(latest.current)
    const forget = () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', flush)
      if (left.get(recordKey)?.forget === forget) left.delete(recordKey)
    }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', flush)
    gone.current = null
    if (found) {
      left.get(recordKey)?.forget() // they are here again
      schedule(found.text)
    }
    return () => {
      flush()
      if (!dirty.current && sending.current === 0) return forget()
      gone.current = forget
      left.set(recordKey, { text: latest.current, own: own.current, forget })
    }
  }, [])

  return (
    <div className="note">
      <textarea
        ref={box}
        id={`note-${recordKey.split('|')[1]}`} // the same on every day: App.tsx finds the box of the new day by it
        aria-label={label}
        disabled={disabled}
        value={draft}
        placeholder="今天想記下什麼？"
        onCompositionStart={() => {
          composing.current = true
        }}
        onCompositionEnd={(e) => {
          composing.current = false
          // Chrome fires compositionend *after* the final input event, Safari
          // before it — read the element rather than trusting the order.
          const text = e.currentTarget.value
          dirty.current = true
          setDraft(text)
          schedule(text)
        }}
        onChange={(e) => {
          const text = e.target.value
          dirty.current = true
          setDraft(text)
          if (!composing.current) schedule(text)
        }}
        onBlur={(e) => {
          if (clash && committed.includes(e.target.value)) giveWay()
          else void commit(e.target.value)
        }}
      />
      {clash ? (
        <div className="banner warn" role="status">
          別台已經改過這則備註：
          <p>{committed || '（清空了）'}</p>
          <button type="button" className="small" onClick={putTogether}>
            把兩段合起來
          </button>
        </div>
      ) : null}
    </div>
  )
}

/** Renders the right control for an item's data type. */
export function ItemControl({
  recordKey,
  item,
  version,
  value,
  fallback,
  carried,
  disabled,
  onChange,
}: {
  /** Which record the control edits: a day switch puts another one into the same control. */
  recordKey: string
  item: Item
  version: ItemVersion
  value: RecordValue
  /** Preset default shown muted while nothing is recorded yet. */
  fallback?: number | string
  /** Last recorded value, preferred over the preset default when present. */
  carried?: number
  disabled?: boolean
  /**
   * Rejects when the value could not be stored. With `was` it replaces that value only: false when the stored one
   * is another by now.
   */
  onChange: (value: RecordValue, was?: RecordValue | RecordValue[]) => Promise<boolean>
}) {
  switch (item.dataType) {
    case 'fiveLevel':
      return <BadgePicker label={item.name} value={value} disabled={disabled} onChange={onChange} />
    case 'boolean':
      return <YesNo label={item.name} value={value} disabled={disabled} onChange={onChange} />
    case 'toggle':
      return <Toggle label={item.name} value={value} disabled={disabled} onChange={onChange} />
    case 'counter':
      return <Counter label={item.name} value={value} disabled={disabled} onChange={onChange} />
    case 'bp':
      return (
        <BPInput
          recordKey={recordKey}
          label={item.name}
          value={value}
          fallback={typeof fallback === 'string' ? fallback : undefined}
          disabled={disabled}
          onChange={onChange}
        />
      )
    case 'text':
      return (
        <TextField
          key={recordKey} // a new day gets a new field; the old one saves its draft as it goes
          recordKey={recordKey}
          label={item.name}
          value={value}
          disabled={disabled}
          onChange={onChange}
        />
      )
    case 'time':
      return (
        <input
          type="time"
          aria-label={item.name}
          disabled={disabled}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
        />
      )
    case 'choice':
      return (
        <div className="badge-picker" role="group" aria-label={item.name}>
          {(version.choices ?? []).map((choice) => (
            <button
              key={choice}
              type="button"
              disabled={disabled}
              aria-pressed={value === choice}
              onClick={() => onChange(value === choice ? null : choice)}
              style={{ fontSize: '0.85rem', padding: '4px 10px' }}
            >
              {choice}
            </button>
          ))}
        </div>
      )
    default: {
      // number / duration. With no record yet the field is empty and the
      // suggestion (last recorded value, else the preset default) sits in the
      // placeholder; only a user change writes anything.
      const committed = typeof value === 'number'
      const shown = committed ? String(value) : ''
      const suggestion =
        typeof carried === 'number'
          ? String(carried)
          : typeof fallback === 'number'
            ? String(fallback)
            : undefined
      // Step size stays tied to the preset default, not to whatever was last
      // recorded — a morning that happened to weigh exactly 77 must not turn
      // the ▲▼ buttons into 1 kg jumps.
      const step = typeof fallback === 'number' && !Number.isInteger(fallback) ? 0.1 : 1
      return (
        <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
          <NumField
            recordKey={recordKey}
            ariaLabel={item.name}
            shown={shown}
            suggestion={suggestion}
            step={step}
            disabled={disabled}
            onCommit={(v) => onChange(v)}
          />
          {item.unit ? <span className="muted">{item.unit}</span> : null}
        </div>
      )
    }
  }
}

export function badgeIconFor(badge: Badge | null): string {
  return badge ? BADGE_ICON[badge] : ''
}
