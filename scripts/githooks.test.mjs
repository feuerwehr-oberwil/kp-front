import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

// The hook, and the top of the working tree: git runs a hook from there.
const HOOK = fileURLToPath(new URL('../.githooks/pre-commit', import.meta.url))
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const JUSTFILE = fileURLToPath(new URL('../justfile', import.meta.url))

const dirs = []
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))
function scratch() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'githooks-')))
  dirs.push(dir)
  return dir
}

/**
 * The environment with a made-up global git config: `hooksPath` is its `core.hooksPath` (none
 * when undefined). The user's real config is neither read nor changed, and no GIT_* variable of
 * the caller reaches a scratch repository.
 */
function gitEnv(hooksPath) {
  const config = join(scratch(), 'gitconfig')
  writeFileSync(config, hooksPath === undefined ? '' : `[core]\n\thooksPath = ${hooksPath}\n`)
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  return { ...own, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' }
}

/** Runs the hook from the top of the working tree. A hook that started itself would never end; the timeout fails it. */
function preCommit(hooksPath, ...args) {
  return spawnSync(HOOK, args, { cwd: ROOT, env: gitEnv(hooksPath), encoding: 'utf8', timeout: 10_000 }).status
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

describe('just hooks', () => {
  it('stops while a worktree has no pre-commit hook that passes a commit on', () => {
    // One core.hooksPath serves every worktree of a clone, and each runs the hooks of its own
    // branch. In a worktree from before .githooks/pre-commit, a commit would skip the user's hook.
    const env = gitEnv(globalHooks(0))
    const repo = scratch()
    const older = join(scratch(), 'older')
    const run = (command, ...args) => spawnSync(command, args, { cwd: repo, env, encoding: 'utf8', timeout: 30_000 })
    const hooks = () => run('just', '--justfile', JUSTFILE, '--working-directory', repo, 'hooks')
    const localValue = () => run('git', 'config', '--local', 'core.hooksPath').stdout
    for (const args of [
      ['init', '--quiet'],
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '--allow-empty', '-m', 'first'],
      ['worktree', 'add', '--quiet', '--detach', older],
    ]) {
      expect(run('git', ...args).status).toBe(0)
    }
    cpSync(join(ROOT, '.githooks'), join(repo, '.githooks'), { recursive: true })

    const stopped = hooks()
    expect(stopped.status).toBe(1)
    expect(stopped.stderr).toContain(older)
    expect(localValue()).toBe('')

    cpSync(join(ROOT, '.githooks'), join(older, '.githooks'), { recursive: true })
    expect(hooks().status).toBe(0)
    expect(localValue()).toBe('.githooks\n')
  })
})
