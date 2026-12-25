import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test as base } from '@playwright/test'
import type { DayRecord, Item, ItemVersion, Settings } from '../src/types'

const SERVER_PY = resolve(import.meta.dirname, '../../server/checkin_server.py')

/** Why these tests cannot run here, or null when they can. */
export const cannotRun = existsSync(SERVER_PY)
  ? null
  : '../server/checkin_server.py is not here. It is not part of the public app repository, ' +
    'so the server build is tested only in the private workspace that holds both.'

/** The store file, in checkin_server.py's own shape. */
export interface StoreFile {
  rev: number
  items: Record<string, Item>
  itemVersions: Record<string, ItemVersion>
  records: Record<string, DayRecord>
  meta: { settings?: Settings }
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done))
  const { port } = probe.address() as AddressInfo
  await new Promise((done) => probe.close(done))
  return port
}

/**
 * One checkin_server.py on a made-up store of its own (never the real one: --store is always given), and in
 * front of it a door that passes requests on, as `tailscale serve` does, and can be slow or shut.
 */
export class CheckinServer {
  /** How long an answer to the page takes to get back, in ms. */
  answersAfter = 0
  /** How long the next writes take to get to the server, in ms, one entry each. */
  writesArriveAfter: number[] = []
  /** The status every write gets instead of being passed on. */
  refusesWith: number | null = null

  private readonly folder = mkdtempSync(join(tmpdir(), 'checkin-e2e-store-'))
  private readonly door = createServer((req, res) => {
    this.underWay++
    res.once('close', () => this.underWay--)
    this.pass(req, res).catch(() => res.destroy())
  })
  private underWay = 0
  private process: ChildProcess | null = null
  private port = 0

  get url() {
    return `http://127.0.0.1:${(this.door.address() as AddressInfo).port}/`
  }

  async open() {
    this.port = await freePort()
    await new Promise<void>((done) => this.door.listen(0, '127.0.0.1', done))
    await this.start()
  }

  async start() {
    const child = spawn(
      'python3',
      ['-I', SERVER_PY, 'serve']
        .concat('--port', String(this.port), '--origin', new URL(this.url).origin)
        .concat('--store', join(this.folder, 'checkin-store.json'))
        .concat('--static', process.env.CHECKIN_E2E_STATIC!),
      { stdio: ['ignore', 'ignore', 'pipe'] },
    )
    this.process = child
    let log = ''
    child.stderr.on('data', (chunk) => (log += chunk))
    for (let tries = 0; tries < 200 && child.exitCode === null; tries++) {
      const up = await fetch(`http://127.0.0.1:${this.port}/api/health`).then(
        (res) => res.ok,
        () => false,
      )
      if (up) return
      await pause(50)
    }
    throw new Error(`checkin_server.py did not start:\n${log}`)
  }

  async stop() {
    const child = this.process
    this.process = null
    if (!child || child.exitCode !== null) return
    const gone = new Promise((done) => child.once('exit', done))
    child.kill()
    await gone
  }

  private async pass(req: IncomingMessage, res: ServerResponse) {
    const body: Buffer[] = []
    for await (const chunk of req) body.push(chunk)
    const write = req.method === 'POST'
    if (write) await pause(this.writesArriveAfter.shift() ?? 0)
    const answer = async (status: number, headers: IncomingMessage['headers'], content: Buffer) => {
      if (req.url!.startsWith('/api/')) await pause(this.answersAfter)
      res.writeHead(status, headers).end(content)
    }
    if (write && this.refusesWith !== null) return answer(this.refusesWith, {}, Buffer.from('{}'))
    const { method, url, headers } = req
    const onward = request({ host: '127.0.0.1', port: this.port, method, path: url, headers })
    onward.on('error', () => res.destroy()) // nobody there: the page sees a broken connection
    onward.on('response', async (from) => {
      const content: Buffer[] = []
      for await (const chunk of from) content.push(chunk)
      await answer(from.statusCode!, from.headers, Buffer.concat(content))
    })
    onward.end(Buffer.concat(body))
  }

  /** Waits until the page has had every answer and asks for nothing more. */
  async quiet() {
    for (let calm = 0; calm < 6;) {
      await pause(50)
      calm = this.underWay === 0 ? calm + 1 : 0
    }
  }

  /** A write from another device: straight to the server, unseen by the page. */
  async writeElsewhere(...ops: object[]) {
    const res = await fetch(`http://127.0.0.1:${this.port}/api/ops`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Checkin': '1' },
      body: JSON.stringify({ ops }),
    })
    if (!res.ok) throw new Error(`the write from elsewhere was refused: ${res.status}`)
  }

  /** What is on disk now: the only copy of the data there is. */
  store(file = 'checkin-store.json'): StoreFile {
    return JSON.parse(readFileSync(join(this.folder, file), 'utf8'))
  }

  /** The stores as they were before each full replace. */
  copiesBeforeReplace(): StoreFile[] {
    const names = readdirSync(join(this.folder, '.store-safety')).filter((n) =>
      /^checkin-store-/.test(n),
    )
    return names.map((name) => this.store(join('.store-safety', name)))
  }

  async close() {
    await this.stop()
    this.door.closeAllConnections()
    await new Promise((done) => this.door.close(done))
    rmSync(this.folder, { recursive: true, force: true })
  }
}

/** Each test gets its own server with an empty store, and its pages open on it. */
export const test = base.extend<{ server: CheckinServer }>({
  server: async ({}, use) => {
    const server = new CheckinServer()
    try {
      await server.open()
      await use(server)
    } finally {
      await server.close()
    }
  },
  baseURL: async ({ server }, use) => use(server.url),
})
