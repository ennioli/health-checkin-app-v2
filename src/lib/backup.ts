import type { BackupFile, DayRecord } from '../types'
import { BACKUP_SCHEMA_VERSION, DEFAULT_SETTINGS } from '../types'
import { daysBetween } from './dates'
import type { Snapshot } from './db'
import { groupVersionsByItem, versionInForce } from './versions'

export const APP_VERSION = '0.1.0'

/**
 * Leaves out what no page can show and the restore refuses, by the same rule as the server's `export`
 * (../server/checkin_server.py, restorable): one record whose item is gone would cost the whole file.
 */
export function buildBackup(snapshot: Snapshot, exportedAt: string): BackupFile {
  const byItem = groupVersionsByItem(snapshot.versions)
  const definitions = snapshot.items
    .map((item) => ({ item, versions: byItem.get(item.id) ?? [] }))
    .filter(({ versions }) => versions.length > 0)
  const itemIds = new Set(definitions.map(({ item }) => item.id))
  const versionIds = new Set(definitions.flatMap(({ versions }) => versions.map((v) => v.id)))

  const records: Record<string, Record<string, DayRecord>> = {}
  for (const r of snapshot.records) {
    const inForce = versionInForce(byItem.get(r.itemId) ?? [], r.date)
    if (!itemIds.has(r.itemId) || !inForce) continue
    const versionId = !r.versionId || versionIds.has(r.versionId) ? r.versionId : inForce.id
    ;(records[r.date] ??= {})[r.itemId] = { ...r, versionId }
  }

  return {
    schema_version: BACKUP_SCHEMA_VERSION,
    exported_at: exportedAt,
    app_version: APP_VERSION,
    definitions,
    settings: snapshot.settings,
    records,
  }
}

export function backupToSnapshot(backup: BackupFile): Snapshot {
  return {
    items: backup.definitions.map((d) => d.item),
    versions: backup.definitions.flatMap((d) => d.versions),
    records: Object.values(backup.records).flatMap((byItem) => Object.values(byItem)),
    settings: { ...DEFAULT_SETTINGS, ...backup.settings },
  }
}

export function backupFilename(dateKey: string, prefix = 'health-checkin-backup'): string {
  return `${prefix}-${dateKey}.json`
}

export function serializeBackup(backup: BackupFile): string {
  return JSON.stringify(backup, null, 2)
}

export interface BackupStats {
  dayCount: number
  recordCount: number
  itemCount: number
  firstDate: string | null
  lastDate: string | null
  exportedAt: string | null
}

export function statsFromBackup(backup: BackupFile): BackupStats {
  const dates = Object.keys(backup.records).sort()
  let recordCount = 0
  for (const day of Object.values(backup.records)) recordCount += Object.keys(day).length
  return {
    dayCount: dates.length,
    recordCount,
    itemCount: backup.definitions.length,
    firstDate: dates[0] ?? null,
    lastDate: dates.at(-1) ?? null,
    exportedAt: backup.exported_at,
  }
}

/** Counts what a backup of it would hold, so that the page and the file never say different numbers. */
export function statsFromSnapshot(snapshot: Snapshot): BackupStats {
  return { ...statsFromBackup(buildBackup(snapshot, '')), exportedAt: null }
}

/**
 * Whether to show the "you have not backed up in a while" nudge.
 *
 * With no backup ever taken, the clock runs from the oldest record rather than
 * from now — nagging someone on the day they start, before there is anything
 * worth losing, is exactly the kind of friction that gets an app deleted.
 */
export function backupReminderDue(
  lastBackupAt: string | null,
  recordDates: string[],
  todayKey: string,
  thresholdDays = 7,
): boolean {
  if (recordDates.length === 0) return false
  const since = lastBackupAt ? lastBackupAt.slice(0, 10) : [...recordDates].sort()[0]
  return daysBetween(since, todayKey) >= thresholdDays
}

/** Trigger a file download in the browser. Not used in tests. */
export function downloadJSON(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Give Safari a moment to start the download before the blob disappears.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
