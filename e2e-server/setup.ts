import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { cannotRun } from './server'

/**
 * Builds the server bundle on every run, so the tests never see a stale one, and into a temporary folder:
 * dist-server/ is what the live server hands out on the Mac Studio, and a test run must not replace that.
 */
export default function setup() {
  if (cannotRun) {
    console.log(`Skipping the server build's browser tests: ${cannotRun}`)
    return
  }
  const folder = mkdtempSync(join(tmpdir(), 'checkin-e2e-build-'))
  const cwd = resolve(import.meta.dirname, '..')
  const cleanUp = () => rmSync(folder, { recursive: true, force: true })
  try {
    execFileSync('npm', ['run', 'build:server', '--', '--outDir', folder], {
      cwd,
      stdio: 'inherit',
    })
  } catch (err) {
    cleanUp() // Playwright runs the clean-up below only when this function returned
    throw err
  }
  process.env.CHECKIN_E2E_STATIC = folder
  return cleanUp
}
