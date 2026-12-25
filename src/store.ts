import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  Band,
  Category,
  DataType,
  DayRecord,
  Item,
  ItemVersion,
  RecordValue,
  Scoring,
  Settings,
  TimeAnchor,
} from './types'
import {
  deleteItemCascade,
  deleteRecord,
  loadSnapshot,
  putDefinitions,
  putItemWithVersion,
  putItemsWithVersions,
  putRecord,
  putVersion,
  replaceAll,
  saveSettings,
  type Snapshot,
} from './lib/db'
import { presetDrift } from './lib/reconcile'
import { groupVersionsByItem, sortVersions, versionInForce } from './lib/versions'
import { WorkingCopy } from './lib/working-copy'
import { ALL_DAYS, PRESETS, type Preset } from './lib/presets'
import { CATEGORIES } from './types'

// IndexedDB returns items in UUID order — meaningless to a human. Present
// them in category order, then preset definition order, then creation time.
const PRESET_INDEX = new Map(PRESETS.map((p, i) => [p.key, i]))
function sortItems(items: Item[]): Item[] {
  return [...items].sort((a, b) => {
    const cat = CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category)
    if (cat !== 0) return cat
    const ai = a.presetKey ? (PRESET_INDEX.get(a.presetKey) ?? 999) : 999
    const bi = b.presetKey ? (PRESET_INDEX.get(b.presetKey) ?? 999) : 999
    if (ai !== bi) return ai - bi
    return a.createdAt.localeCompare(b.createdAt)
  })
}

export function newId(): string {
  return crypto.randomUUID()
}

/**
 * The ids of an item that is being added. Every try uses the same ones: a save that failed may have been stored
 * with only its answer lost, and then the next try writes over it instead of making a second item.
 */
export interface NewIds {
  item: string
  version: string
}
export const newIds = (): NewIds => ({ item: newId(), version: newId() })

function withItem(data: Snapshot, item: Item, version: ItemVersion): Snapshot {
  return {
    ...data,
    items: sortItems([...data.items.filter((i) => i.id !== item.id), item]),
    versions: [...data.versions.filter((v) => v.id !== version.id), version],
  }
}

export interface Store {
  loading: boolean
  snapshot: Snapshot
  versionsByItem: Map<string, ItemVersion[]>
  recordsByKey: Map<string, DayRecord>
  reload: () => Promise<void>
  /** With `was`: only while the stored value is still that one (null: none); false when it is not. */
  setValue: (
    itemId: string,
    date: string,
    value: RecordValue,
    was?: RecordValue | RecordValue[],
  ) => Promise<boolean>
  setNotApplicable: (itemId: string, date: string, flag: boolean) => Promise<boolean>
  addPresetItems: (presets: Preset[], effectiveFrom: string) => Promise<void>
  addCustomItem: (input: CustomItemInput, effectiveFrom: string, ids: NewIds) => Promise<void>
  appendVersion: (
    itemId: string,
    patch: Partial<Omit<ItemVersion, 'id' | 'itemId' | 'createdAt'>>,
    effectiveFrom: string,
    id: string,
  ) => Promise<void>
  removeItem: (itemId: string) => Promise<void>
  updateSettings: (patch: Partial<Settings>) => Promise<void>
  /** Everything as it is stored now, by this and every other device: for a backup file. */
  readAgain: () => Promise<Snapshot>
  /** Resolves once everything is replaced; whether it reads back as it should is a question of its own. */
  applyRestore: (next: Snapshot) => Promise<void>
}

export interface CustomItemInput {
  category: Category
  name: string
  dataType: DataType
  unit?: string
  scoring: Scoring
  direction?: 'atLeast' | 'atMost' | 'range'
  bands?: Band[]
  anchor?: TimeAnchor
  choices?: string[]
  choiceMap?: ItemVersion['choiceMap']
  required: boolean
  applicableDays: number[]
}

const EMPTY: Snapshot = {
  items: [],
  versions: [],
  records: [],
  settings: { lastBackupAt: null, suggestionSnoozedUntil: {}, onboarded: false },
}

async function load(): Promise<Snapshot> {
  let next = await loadSnapshot()
  // An install created before a preset changed shape still holds the old
  // definition. Re-point it here, once, before anything renders — otherwise
  // the phone keeps the retired control forever while a fresh install shows
  // the new one. A no-op on every load after the first.
  const drift = presetDrift(next.items, next.versions)
  if (drift.items.length > 0 || drift.versions.length > 0) {
    await putDefinitions(drift.items, drift.versions)
    next = await loadSnapshot()
  }
  return { ...next, items: sortItems(next.items) }
}

export function useStore(): Store {
  const [snapshot, setSnapshot] = useState<Snapshot>(EMPTY)
  const [loading, setLoading] = useState(true)
  const [copy] = useState(
    () =>
      new WorkingCopy(
        EMPTY,
        load,
        (latest) => {
          setSnapshot(latest)
          setLoading(false)
        },
        // The server build has said that it was not stored (src/lib/db-server.ts), and takes that back.
        (reason) => window.dispatchEvent(new CustomEvent('checkin:settled', { detail: reason })),
      ),
  )
  const reload = useCallback(async () => {
    await copy.reload()
  }, [copy])

  useEffect(() => {
    void reload()
  }, [reload])

  // The server build fires this when the page comes back and another device has written meanwhile
  // (src/lib/db-server.ts); the IndexedDB build never does.
  useEffect(() => {
    const onStale = () => void reload()
    window.addEventListener('checkin:stale', onStale)
    return () => window.removeEventListener('checkin:stale', onStale)
  }, [reload])

  // A page that is left may never see the answer the waiting changes wait for.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') copy.sendNow()
    }
    document.addEventListener('visibilitychange', onHide)
    return () => document.removeEventListener('visibilitychange', onHide)
  }, [copy])

  const versionsByItem = useMemo(() => groupVersionsByItem(snapshot.versions), [snapshot.versions])
  const recordsByKey = useMemo(() => {
    const m = new Map<string, DayRecord>()
    for (const r of snapshot.records) m.set(r.key, r)
    return m
  }, [snapshot.records])

  const writeRecord = useCallback(
    async (
      itemId: string,
      date: string,
      mutate: (prev: DayRecord | null) => DayRecord | null,
      was?: RecordValue | RecordValue[],
    ) => {
      const key = `${date}|${itemId}`
      const next = mutate(copy.latest.records.find((r) => r.key === key) ?? null)
      const saved = copy.change(key, {
        lay: (data) => {
          const others = data.records.filter((r) => r.key !== key)
          return { ...data, records: next ? [...others, next] : others }
        },
        save: () => (next ? putRecord(next, was) : deleteRecord(key, was)),
      })
      if (document.visibilityState === 'hidden') copy.sendNow() // a note flushed on the way out
      return saved
    },
    [copy],
  )

  const currentVersionId = useCallback(
    (itemId: string, date: string): string => {
      const versions = copy.latest.versions.filter((v) => v.itemId === itemId)
      return versionInForce(versions, date)?.id ?? ''
    },
    [copy],
  )

  const setValue = useCallback(
    async (itemId: string, date: string, value: RecordValue, was?: RecordValue | RecordValue[]) => {
      const now = new Date().toISOString()
      const entered = (prev: DayRecord | null) => {
        // Clearing a field with nothing else recorded removes the row entirely,
        // so the day reads as genuinely unfilled rather than filled-with-null.
        if ((value === null || value === '') && !prev?.notApplicable) return null
        return {
          key: `${date}|${itemId}`,
          date,
          itemId,
          value,
          notApplicable: prev?.notApplicable ?? false,
          versionId: currentVersionId(itemId, date),
          filledAt: prev?.filledAt ?? now,
          updatedAt: now,
        }
      }
      return writeRecord(itemId, date, entered, was)
    },
    [writeRecord, currentVersionId],
  )

  const setNotApplicable = useCallback(
    async (itemId: string, date: string, flag: boolean) => {
      const now = new Date().toISOString()
      return writeRecord(itemId, date, (prev) => {
        if (!flag && (prev?.value === null || prev?.value === undefined)) return null
        return {
          key: `${date}|${itemId}`,
          date,
          itemId,
          value: flag ? null : (prev?.value ?? null),
          notApplicable: flag,
          versionId: currentVersionId(itemId, date),
          filledAt: prev?.filledAt ?? now,
          updatedAt: now,
        }
      })
    },
    [writeRecord, currentVersionId],
  )

  /** Several, as in the first-run setup, land in one write. A preset that is there, or on its way, is left out. */
  const adding = useRef(new Set<string>())
  const presetIds = useRef(new Map<string, NewIds>())
  const addPresetItems = useCallback(
    async (presets: Preset[], effectiveFrom: string) => {
      const taken = new Set([...adding.current, ...copy.latest.items.map((i) => i.presetKey)])
      const wanted = presets.filter((p) => !taken.has(p.key))
      if (wanted.length === 0) return
      const now = new Date().toISOString()
      const pairs = wanted.map((preset) => {
        const ids = presetIds.current.get(preset.key) ?? newIds()
        presetIds.current.set(preset.key, ids)
        const item: Item = {
          id: ids.item,
          category: preset.category,
          name: preset.name,
          dataType: preset.dataType,
          unit: preset.unit,
          createdAt: now,
          presetKey: preset.key,
        }
        const version: ItemVersion = {
          id: ids.version,
          itemId: item.id,
          effectiveFrom,
          enabled: true,
          required: preset.required ?? preset.scoring !== 'none',
          applicableDays: preset.applicableDays ?? ALL_DAYS,
          scoring: preset.scoring,
          direction: preset.direction,
          anchor: preset.anchor,
          choiceMap: preset.choiceMap,
          choices: preset.choices,
          weeklyCap: preset.weeklyCap,
          createdAt: now,
        }
        return { item, version }
      })
      for (const { key } of wanted) adding.current.add(key)
      try {
        await putItemsWithVersions(pairs)
        copy.landed((data) => pairs.reduce((d, p) => withItem(d, p.item, p.version), data))
        for (const { key } of wanted) presetIds.current.delete(key)
      } finally {
        for (const { key } of wanted) adding.current.delete(key)
      }
    },
    [copy],
  )

  const addCustomItem = useCallback(
    async (input: CustomItemInput, effectiveFrom: string, ids: NewIds) => {
      const now = new Date().toISOString()
      const item: Item = {
        id: ids.item,
        category: input.category,
        name: input.name,
        dataType: input.dataType,
        unit: input.unit,
        createdAt: now,
      }
      const version: ItemVersion = {
        id: ids.version,
        itemId: item.id,
        effectiveFrom,
        enabled: true,
        required: input.required,
        applicableDays: input.applicableDays,
        scoring: input.scoring,
        direction: input.direction,
        bands: input.bands,
        anchor: input.anchor,
        choices: input.choices,
        choiceMap: input.choiceMap,
        createdAt: now,
      }
      await putItemWithVersion(item, version)
      copy.landed((data) => withItem(data, item, version))
    },
    [copy],
  )

  /**
   * Every plan change appends a new version stamped with its effective date.
   * Old versions stay untouched, which is what keeps past judgments stable.
   */
  const appendVersion = useCallback(
    async (
      itemId: string,
      patch: Partial<Omit<ItemVersion, 'id' | 'itemId' | 'createdAt'>>,
      effectiveFrom: string,
      id: string, // the same on every try, like NewIds
    ) => {
      const base = sortVersions(copy.latest.versions.filter((v) => v.itemId === itemId)).at(-1)
      if (!base) return
      const next: ItemVersion = {
        ...base,
        ...patch,
        id,
        itemId,
        effectiveFrom,
        createdAt: new Date().toISOString(),
      }
      await putVersion(next)
      copy.landed((data) => ({
        ...data,
        versions: [...data.versions.filter((v) => v.id !== id), next],
      }))
    },
    [copy],
  )

  const removeItem = useCallback(
    async (itemId: string) => {
      await copy.saved() // a record of it that is still on its way would outlive it
      await deleteItemCascade(itemId)
      copy.landed((data) => ({
        ...data,
        items: data.items.filter((i) => i.id !== itemId),
        versions: data.versions.filter((v) => v.itemId !== itemId),
        records: data.records.filter((r) => r.itemId !== itemId),
      }))
    },
    [copy],
  )

  const updateSettings = useCallback(
    async (patch: Partial<Settings>) => {
      const settings = { ...copy.latest.settings, ...patch }
      await copy.change('settings', {
        lay: (data) => ({ ...data, settings }),
        save: () => saveSettings(settings),
      })
    },
    [copy],
  )

  const readAgain = useCallback(async () => {
    await copy.saved()
    return copy.reload()
  }, [copy])

  const applyRestore = useCallback(
    async (next: Snapshot) => {
      await copy.saved()
      await replaceAll(next)
      copy.adopt(next) // from here on nothing starts from the data before it, even if reading it back fails
    },
    [copy],
  )

  return {
    loading,
    snapshot,
    versionsByItem,
    recordsByKey,
    reload,
    setValue,
    setNotApplicable,
    addPresetItems,
    addCustomItem,
    appendVersion,
    removeItem,
    updateSettings,
    readAgain,
    applyRestore,
  }
}
