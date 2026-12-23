import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

// The hook, and the top of the working tree: git runs a hook from there.
const HOOK = fileURLToPath(new URL('../.githooks/pre-commit', import.meta.url))
const ROOT = fileURLToPath(new URL('..', import.meta.url))

const dirs = []
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'githooks-'))
  dirs.push(dir)
  return dir
}

/**
 * Runs the hook against a made-up global git config: `hooksPath` is its `core.hooksPath` (none
 * when undefined). The user's real config is neither read nor changed. A hook that started itself
 * would never end; the timeout fails it.
 */
function preCommit(hooksPath, ...args) {
  const config = join(scratch(), 'gitconfig')
  writeFileSync(config, hooksPath === undefined ? '' : `[core]\n\thooksPath = ${hooksPath}\n`)
  const env = { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' }
  return spawnSync(HOOK, args, { cwd: ROOT, env, encoding: 'utf8', timeout: 10_000 }).status
}

/** A hook folder for all repositories whose `pre-commit` records its arguments and exits with `code`. */
function globalHooks(code) {
  const dir = scratch()
  writeFileSync(join(dir, 'pre-commit'), `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\nexit ${code}\n`, { mode: 0o755 })
  return dir
}

describe('.githooks/pre-commit', () => {
  it("runs the pre-commit of the user's global hook folder with the same arguments and returns its exit code", () => {
    const dir = globalHooks(7)
    expect(preCommit(dir, 'one', 'two words')).toBe(7)
    expect(readFileSync(join(dir, 'args'), 'utf8')).toBe('one\ntwo words\n')
  })

  it('passes the commit when there is no global hook folder, or none with a pre-commit', () => {
    expect(preCommit(undefined)).toBe(0)
    expect(preCommit(scratch())).toBe(0)
  })

  it('does not start itself when the global hook folder is .githooks', () => {
    expect(preCommit('.githooks')).toBe(0)
  })
})
