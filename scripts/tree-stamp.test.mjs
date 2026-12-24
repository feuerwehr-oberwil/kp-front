import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SCRIPT = fileURLToPath(new URL('./tree-stamp.sh', import.meta.url))
const PRE_PUSH = fileURLToPath(new URL('../.githooks/pre-push', import.meta.url))

// Every test works in a scratch repository. Its git reads no config and no GIT_* variable of the
// caller: a test that a git hook started must not write into the repository of that hook. The
// caller's TREE_STAMP and CI stay out too: with one of them, no gate is ever skipped.
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') && name !== 'TREE_STAMP' && name !== 'CI'),
  ),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@localhost',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@localhost',
}

const dirs = []
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'tree-stamp-'))
  dirs.push(dir)
  return dir
}
let repo
let log
const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' })
const write = (file, text) => writeFileSync(join(repo, file), text)

beforeEach(() => {
  repo = scratch()
  log = join(scratch(), 'runs')
  git('init', '-q', '-b', 'main')
  write('.gitignore', 'tmp/\nignored.txt\n')
  write('a.txt', 'a\n')
  git('add', '.')
  git('commit', '-qm', 'init')
})
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

/** `tree-stamp.sh gate sh -c <command>` in the scratch repository. */
const gate = (command = 'echo run >> "$LOG"', extra = {}) =>
  spawnSync(SCRIPT, ['gate', 'sh', '-c', command], { cwd: repo, env: { ...env, LOG: log, ...extra }, encoding: 'utf8' })
/** How often the command of the gate ran: it leaves one line per run, outside the repository. */
const runs = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').length - 1 : 0)

describe('tree-stamp', () => {
  it('runs a gate once per tree and says when it skips', () => {
    expect(gate().status).toBe(0)
    const again = gate()
    expect(again.status).toBe(0)
    expect(again.stdout).toContain('skipped')
    expect(runs()).toBe(1)
  })

  it('keeps the stamp over a commit and another branch name', () => {
    write('a.txt', 'edit\n')
    write('b.txt', 'a new file\n')
    gate()
    git('add', '.')
    git('commit', '-qm', 'the edit and the new file')
    gate()
    git('switch', '-qc', 'other')
    gate()
    expect(runs()).toBe(1)
  })

  it('runs again after an edit, a new file, a deleted file and a changed command', () => {
    gate()
    write('a.txt', 'edit\n')
    gate()
    write('new.txt', 'new\n')
    gate()
    rmSync(join(repo, 'a.txt'))
    gate()
    gate('echo run >> "$LOG"; true')
    expect(runs()).toBe(5)
    gate('echo run >> "$LOG"; true')
    expect(runs()).toBe(5) // a tree with a deleted file has a key too
  })

  it('reads the files as they are on disk, not as git stores them', () => {
    git('config', 'core.autocrlf', 'true')
    gate()
    write('a.txt', 'a\r\n') // the same content for git: it stores LF
    gate()
    git('update-index', '--assume-unchanged', 'a.txt')
    write('a.txt', 'an edit that git does not look at\n')
    gate()
    expect(runs()).toBe(3)
  })

  it('does not look at a file that git ignores', () => {
    gate()
    write('ignored.txt', 'an installed package\n')
    gate()
    expect(runs()).toBe(1)
  })

  it('leaves no stamp after a failed run, and returns its exit code', () => {
    const fails = 'echo run >> "$LOG"; exit 3'
    expect(gate(fails).status).toBe(3)
    expect(gate(fails).status).toBe(3)
    expect(runs()).toBe(2)
  })

  it('leaves no stamp when the tree changed during the run', () => {
    const edits = 'echo run >> "$LOG"; echo edit >> a.txt'
    expect(gate(edits).stdout).toContain('no stamp')
    write('a.txt', 'a\n') // the tree of the first run again
    gate(edits)
    expect(runs()).toBe(2)
  })

  it('runs always with TREE_STAMP=off, and with CI set', () => {
    gate()
    gate(undefined, { TREE_STAMP: 'off' })
    gate(undefined, { CI: 'true' })
    expect(runs()).toBe(3)
    gate()
    expect(runs()).toBe(3) // the tree still has its stamp
  })

  it('drops the stamp when a run with TREE_STAMP=off fails', () => {
    const noIgnoredFile = 'echo run >> "$LOG"; [ ! -e ignored.txt ]'
    gate(noIgnoredFile)
    write('ignored.txt', 'a change that the key does not hold\n')
    expect(gate(noIgnoredFile, { TREE_STAMP: 'off' }).status).toBe(1)
    expect(gate(noIgnoredFile).status).toBe(1)
    expect(runs()).toBe(3)
  })

  it('does not use a stamp that is 7 days old', () => {
    gate()
    const stamps = join(repo, 'tmp/stamps')
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000 - 60_000)
    for (const stamp of readdirSync(stamps)) utimesSync(join(stamps, stamp), sevenDaysAgo, sevenDaysAgo)
    gate()
    expect(runs()).toBe(2)
  })
})

describe('.githooks/pre-push', () => {
  /** What the hook passes to `just` for a push of HEAD: a `just` on the PATH prints its call and TREE_STAMP. */
  function prePush() {
    const bin = scratch()
    writeFileSync(join(bin, 'just'), '#!/bin/sh\necho "just $* TREE_STAMP=${TREE_STAMP:-on}"\n', { mode: 0o755 })
    const head = git('rev-parse', 'HEAD').trim()
    const push = `refs/heads/main ${head} refs/heads/main ${'0'.repeat(40)}\n`
    return spawnSync(PRE_PUSH, [], { cwd: repo, env: { ...env, PATH: `${bin}:${env.PATH}` }, input: push, encoding: 'utf8' }).stdout.trim()
  }

  it('lets the gates use a stamp only when nothing is uncommitted', () => {
    write('ignored.txt', 'an installed package\n')
    expect(prePush()).toBe('just ci-static TREE_STAMP=on')
    write('new.txt', 'a file git would track\n')
    expect(prePush()).toBe('just ci-static TREE_STAMP=off')
    git('add', 'new.txt')
    git('commit', '-qm', 'the new file')
    expect(prePush()).toBe('just ci-static TREE_STAMP=on')
    write('a.txt', 'a tracked change\n')
    expect(prePush()).toBe('just ci-static TREE_STAMP=off')
    git('update-index', '--assume-unchanged', 'a.txt') // git status no longer shows the change
    expect(prePush()).toBe('just ci-static TREE_STAMP=off')
  })
})
