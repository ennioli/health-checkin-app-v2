import { beforeEach, describe, expect, it } from 'vitest'
import {
  DB_NAME,
  loadSnapshot,
  putItemWithVersion,
  putRecord,
  putVersion,
  replaceAll,
  resetDBHandle,
  saveSettings,
  type Snapshot,
} from './db'
import {
  backupToSnapshot,
  buildBackup,
  serializeBackup,
  statsFromBackup,
  statsFromSnapshot,
} from './backup'
import { toBand } from './limits'
import { parseAndValidate, validateBackup } from './validate'
import { makeItem, makeRecord, makeVersion } from '../test/fixtures'
import { DEFAULT_SETTINGS, type Band } from '../types'

async function freshDB() {
  await resetDBHandle()
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME)
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
    req.onblocked = () => resolve()
  })
}

function sampleSnapshot(): Snapshot {
  const water = makeItem({ dataType: 'number', name: '飲水量', category: 'diet' })
  const bed = makeItem({ dataType: 'time', name: '上床時間', category: 'sleep' })
  const wv1 = makeVersion(water.id, {
    effectiveFrom: '2026-01-01',
    bands: [{ badge: 'gold', min: 1500 }],
  })
  const wv2 = makeVersion(water.id, {
    effectiveFrom: '2026-03-01',
    bands: [{ badge: 'gold', min: 2200 }],
  })
  const bv = makeVersion(bed.id, {
    effectiveFrom: '2026-01-01',
    anchor: 'noon',
    direction: 'atMost',
    bands: [{ badge: 'gold', max: '23:30' }],
  })
  return {
    items: [water, bed],
    versions: [wv1, wv2, bv],
    records: [
      makeRecord(water.id, '2026-02-10', 1800, { versionId: wv1.id }),
      makeRecord(water.id, '2026-03-10', 2400, { versionId: wv2.id }),
      makeRecord(bed.id, '2026-03-10', '23:10', { versionId: bv.id }),
      makeRecord(bed.id, '2026-03-11', null, { versionId: bv.id, notApplicable: true }),
    ],
    settings: { ...DEFAULT_SETTINGS, lastBackupAt: '2026-03-11T08:00:00.000Z' },
  }
}

async function seed(snapshot: Snapshot) {
  for (const item of snapshot.items) {
    const first = snapshot.versions.find((v) => v.itemId === item.id)!
    await putItemWithVersion(item, first)
  }
  for (const v of snapshot.versions) await putVersion(v)
  for (const r of snapshot.records) await putRecord(r)
  await saveSettings(snapshot.settings)
}

describe('backup round trip', () => {
  beforeEach(async () => {
    await freshDB()
  })

  it('reproduces definitions, threshold versions, settings and records exactly', async () => {
    const original = sampleSnapshot()
    await seed(original)

    const before = await loadSnapshot()
    const json = serializeBackup(buildBackup(before, '2026-03-12T00:00:00.000Z'))

    // Wipe and restore from the serialized file, the way the UI does.
    const parsed = parseAndValidate(json)
    expect(parsed.errors).toEqual([])
    expect(parsed.ok).toBe(true)

    await replaceAll(backupToSnapshot(parsed.backup!))
    const after = await loadSnapshot()

    const sortById = <T extends { id: string }>(xs: T[]) =>
      [...xs].sort((a, b) => a.id.localeCompare(b.id))
    const sortByKey = <T extends { key: string }>(xs: T[]) =>
      [...xs].sort((a, b) => a.key.localeCompare(b.key))

    expect(sortById(after.items)).toEqual(sortById(before.items))
    expect(sortById(after.versions)).toEqual(sortById(before.versions))
    expect(sortByKey(after.records)).toEqual(sortByKey(before.records))
    expect(after.settings).toEqual(before.settings)
  })

  it('keeps a not-applicable day distinguishable after the round trip', async () => {
    await seed(sampleSnapshot())
    const before = await loadSnapshot()
    const json = serializeBackup(buildBackup(before, '2026-03-12T00:00:00.000Z'))
    await replaceAll(backupToSnapshot(parseAndValidate(json).backup!))
    const after = await loadSnapshot()
    const na = after.records.find((r) => r.notApplicable)
    expect(na).toBeDefined()
    expect(na!.value).toBeNull()
  })
})

describe('what no page can show stays out of the file, or the restore would refuse all of it', () => {
  const water = makeItem({ dataType: 'number', name: '飲水量' })
  const plan = makeVersion(water.id, { effectiveFrom: '2026-01-01' })
  const newPlan = makeVersion(water.id, { effectiveFrom: '2026-03-01' })
  const good = makeRecord(water.id, '2026-02-10', 1800, { versionId: plan.id })
  const file = (over: Partial<Snapshot>) => {
    const settings = { ...DEFAULT_SETTINGS }
    const whole = { items: [water], versions: [plan, newPlan], records: [good], settings, ...over }
    const backup = buildBackup(whole, '2026-03-12T00:00:00.000Z')
    expect(validateBackup(JSON.parse(serializeBackup(backup))).errors).toEqual([])
    return backupToSnapshot(backup)
  }

  it('a record or a version whose item is gone', () => {
    const { records, versions } = file({
      records: [good, makeRecord('gone', '2026-02-10', 1)],
      versions: [plan, newPlan, makeVersion('gone')],
    })
    expect(records).toEqual([good])
    expect(versions).toEqual([plan, newPlan])
  })

  it('an item without a version, and its records', () => {
    const bare = makeItem({ name: '沒有版次' })
    const { items, records } = file({
      items: [water, bare],
      records: [good, makeRecord(bare.id, '2026-02-10', 1)],
    })
    expect(items).toEqual([water])
    expect(records).toEqual([good])
  })

  it('a record on a day no version covers', () => {
    const early = makeRecord(water.id, '2025-12-31', 1, { versionId: plan.id })
    expect(file({ records: [early, good] }).records).toEqual([good])
  })

  it('and it is not counted either: he confirms the number of records in the file', () => {
    const [water, plan] = [makeItem(), makeVersion('gone')]
    const own = makeVersion(water.id, { effectiveFrom: '2026-01-01' })
    const snapshot: Snapshot = {
      items: [water],
      versions: [own, plan],
      records: [
        makeRecord(water.id, '2026-03-10', 2400, { versionId: own.id }),
        makeRecord('gone', '2026-03-11', 1),
        makeRecord(water.id, '2025-12-31', 2000), // no version covers it
      ],
      settings: DEFAULT_SETTINGS,
    }
    const { exportedAt, ...file } = statsFromBackup(
      buildBackup(snapshot, '2026-03-12T00:00:00.000Z'),
    )
    expect(file).toMatchObject({ recordCount: 1, dayCount: 1, lastDate: '2026-03-10' })
    expect(statsFromSnapshot(snapshot)).toEqual({ ...file, exportedAt: null })
  })

  it('a version that is gone from a record: the one in force that day takes its place', () => {
    const orphaned = makeRecord(water.id, '2026-03-10', 2400, { versionId: 'gone' })
    expect(file({ records: [orphaned] }).records).toEqual([{ ...orphaned, versionId: newPlan.id }])
  })
})

it('settings that a backup lacks come back at their defaults', () => {
  const { settings, ...rest } = buildBackup(sampleSnapshot(), '2026-03-12T00:00:00.000Z')
  const { onboarded, ...older } = settings
  const file = parseAndValidate(JSON.stringify({ ...rest, settings: older })).backup!
  expect(backupToSnapshot(file).settings).toEqual({
    ...older,
    onboarded: DEFAULT_SETTINGS.onboarded,
  })
})

describe('whatever the app stores as a limit, its own restore accepts', () => {
  /** An app that holds these tiers, backed up and offered to the restore. `store` is how it keeps them. */
  const errors = (bands: Band[], store: (snapshot: Snapshot) => Snapshot = (kept) => kept) => {
    const items = [makeItem({ dataType: 'number' }), makeItem({ dataType: 'time' })]
    const versions = items.map((item) =>
      makeVersion(item.id, { bands, effectiveFrom: '2026-01-01' }),
    )
    const snapshot = store({ items, versions, records: [], settings: DEFAULT_SETTINGS })
    return parseAndValidate(serializeBackup(buildBackup(snapshot, '2026-03-12T00:00:00.000Z')))
      .errors
  }
  const asOnTheServer = (snapshot: Snapshot): Snapshot => JSON.parse(JSON.stringify(snapshot))

  it('typed in any way', () => {
    const typed = [
      '',
      ' ',
      '23：00',
      '24:00',
      '25:00',
      '7:3',
      '7:30',
      '99:99',
      '2,000',
      '2，000',
      '1,2',
      'abc',
    ]
    typed.push(
      '-5',
      '7.',
      '.5',
      '1e999',
      '-1e999',
      'Infinity',
      'NaN',
      'null',
      '0x1f',
      '23:00:00',
      '１２：００',
    )
    // And 5000 more, always the same ones, of what a hand finds on such a keyboard.
    const keys = [...'0123456789:：.,，。-+ 　eExX半點分ml%/']
    let seed = 20261225
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    for (let i = 0; i < 5000; i++) {
      typed.push(Array.from({ length: 1 + next(7) }, () => keys[next(keys.length)]).join(''))
    }
    for (const text of typed) {
      const bands = [
        toBand('diamond', { min: text }),
        toBand('gold', { max: text }),
        toBand('silver', { min: text, max: text }),
      ]
      expect({ text, errors: errors(bands) }).toEqual({ text, errors: [] })
      expect({ text, errors: errors(bands, asOnTheServer) }).toEqual({ text, errors: [] })
    }
  })

  it('or stored by a dialog before this one', () => {
    const held = [null, NaN, '7:30', '24:00', '99:99', 0, 60] as unknown as number[]
    for (const limit of held) expect(errors([{ badge: 'gold', max: limit }])).toEqual([])
  })

  it('but not what no dialog ever stored', () => {
    for (const limit of ['tonight', {}, [], true] as unknown as string[]) {
      expect(errors([{ badge: 'gold', max: limit }])).toHaveLength(2) // one for each item
    }
  })
})

describe('replaceAll is atomic', () => {
  beforeEach(async () => {
    await freshDB()
  })

  it('leaves existing data untouched when the write fails before any put', async () => {
    const original = sampleSnapshot()
    await seed(original)
    const before = await loadSnapshot()

    const incoming: Snapshot = {
      items: [],
      versions: [],
      records: [],
      settings: { ...DEFAULT_SETTINGS },
    }
    await expect(replaceAll(incoming, 'before-write')).rejects.toThrow(/injected failure/)

    const after = await loadSnapshot()
    expect(after.items.length).toBe(before.items.length)
    expect(after.versions.length).toBe(before.versions.length)
    expect(after.records.length).toBe(before.records.length)
    expect(after.settings).toEqual(before.settings)
  })

  it('leaves existing data untouched when the write fails halfway through', async () => {
    const original = sampleSnapshot()
    await seed(original)
    const before = await loadSnapshot()

    const incoming = sampleSnapshot()
    await expect(replaceAll(incoming, 'mid-write')).rejects.toThrow(/injected failure/)

    const after = await loadSnapshot()
    expect(after.records.length).toBe(before.records.length)
    expect(after.items.length).toBe(before.items.length)
    // Not a single record from the incoming payload leaked in.
    const beforeKeys = new Set(before.records.map((r) => r.key))
    for (const r of after.records) expect(beforeKeys.has(r.key)).toBe(true)
  })

  it('actually replaces everything on the happy path', async () => {
    await seed(sampleSnapshot())
    const replacement = sampleSnapshot()
    await replaceAll(replacement)
    const after = await loadSnapshot()
    expect(after.items.map((i) => i.id).sort()).toEqual(
      replacement.items.map((i) => i.id).sort(),
    )
    expect(after.records.length).toBe(replacement.records.length)
  })
})
