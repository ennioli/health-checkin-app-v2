import type { Snapshot } from './db'

/** One change: the data with it made, and the storage call that stores it: false when it gave way to something newer. */
export interface Change {
  lay: (data: Snapshot) => Snapshot
  save: () => Promise<boolean | void>
}

/** A change on its way. */
interface Entry extends Change {
  /** Its storage call. There is never a second one: another device may have written something newer by then. */
  sent?: Promise<boolean | void>
  /** An older change to the same thing that was sent ahead of its turn. This one has to land on top of it. */
  after?: Entry
  /** Whoever waits to hear how it ended. */
  makers: Array<{ resolve: (stored: boolean) => void; reject: (reason: unknown) => void }>
}

/**
 * The data the screen shows: what is stored, with the changes made here laid over it.
 *
 * A change shows at once, and the next one starts from it. Changes are stored one at a time, in the order they
 * were made, so an older one never lands on top of a newer one. One that cannot be stored costs only itself. A
 * download replaces only what is stored; the changes still on their way stay on top of it.
 *
 * It is handed its storage calls: `lib/db` is another file in the server build (vite.config.ts), and only an
 * import from outside `lib` gets the right one.
 */
export class WorkingCopy {
  /** Start every change from this. What a render holds can be a tap or a key behind. */
  latest: Snapshot
  /** Not stored yet, by what they change. A newer change to the same thing replaces one that still waits. */
  private unsaved = new Map<string, Entry>()
  private underWay: Entry | null = null
  private saving: Promise<void> | null = null
  private downloads = 0

  constructor(
    private stored: Snapshot,
    private load: () => Promise<Snapshot>,
    private show: (latest: Snapshot) => void,
    /** A change was refused for that reason, but a newer one holds it as well, and tells how that ended. */
    private handedOn: (reason: unknown) => void,
  ) {
    this.latest = stored
  }

  /**
   * Resolves once it is stored, or with false when it gave way. Rejects when it could not be stored. The screen is
   * back to what is stored by then.
   */
  change(what: string, change: Change): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const entry: Entry = { ...change, makers: [{ resolve, reject }] }
      const older = this.unsaved.get(what)
      if (older && older !== this.underWay) {
        entry.makers.unshift(...older.makers)
        entry.after = older.sent ? older : older.after
      }
      this.unsaved.delete(what) // so that it goes to the end of the line
      this.unsaved.set(what, entry)
      this.refresh()
      this.saving ??= this.saveAll()
    })
  }

  /** Resolves when no change is on its way any more. */
  async saved(): Promise<void> {
    await this.saving
  }

  /** For a page that may be gone before their turn comes: sends the waiting changes at once. */
  sendNow(): void {
    for (const entry of this.unsaved.values()) {
      entry.sent ??= entry.save()
      entry.sent.catch(() => {}) // if the page stays, its turn comes, and tells
    }
  }

  /** Hands over what was downloaded. The screen shows it only when nothing was stored or asked for since. */
  async reload(): Promise<Snapshot> {
    const download = ++this.downloads
    const next = await this.load()
    if (download === this.downloads) this.adopt(next)
    return next
  }

  /** For a change that was stored first: shows it, and asks for what other devices wrote. */
  landed(lay: Change['lay']): void {
    this.adopt(lay(this.stored))
    this.reload().catch(() => {}) // the storage layer reports a failure itself
  }

  /** `next` is what is stored now. */
  adopt(next: Snapshot): void {
    this.downloads++
    this.stored = next
    this.refresh()
  }

  private refresh(): void {
    this.latest = [...this.unsaved.values()].reduce((data, change) => change.lay(data), this.stored)
    this.show(this.latest)
  }

  private land({ lay }: Entry): void {
    this.downloads++ // one that was asked for before this may lack it
    this.stored = lay(this.stored)
  }

  private async saveAll(): Promise<void> {
    let allWell = true
    while (this.unsaved.size > 0) {
      const [what, entry] = this.unsaved.entries().next().value!
      this.underWay = entry
      let tell: (maker: Entry['makers'][number]) => void
      let failed = false
      let reason: unknown
      try {
        const { after } = entry
        if (after)
          await after.sent!.then(
            (stored) => stored !== false && this.land(after),
            (err) => this.handedOn(err),
          )
        const stored = (await (entry.sent ??= entry.save())) !== false
        if (stored) this.land(entry)
        tell = ({ resolve }) => resolve(stored)
      } catch (err) {
        failed = true
        reason = err
        tell = ({ reject }) => reject(err)
      }
      const newest = this.unsaved.get(what)!
      if (newest !== entry && failed) {
        newest.makers.unshift(...entry.makers)
        this.handedOn(reason)
        continue
      }
      if (newest === entry) this.unsaved.delete(what)
      if (failed) allWell = false
      this.refresh()
      entry.makers.forEach(tell)
    }
    this.underWay = null
    this.saving = null
    // For what other devices wrote; the storage layer reports a failure itself. After a change that was not stored
    // its message asks him to reload the page.
    if (allWell) this.reload().catch(() => {})
  }
}
