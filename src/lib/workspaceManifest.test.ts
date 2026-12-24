import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { MERGE_POLICY } from './mergeWorkspace'
import { DRAW_KINDS, ENTITY_KINDS, WORKSPACE_SCHEMA_VERSION } from './workspace'

// A build rebuilds the blob from the keys and kinds it knows, and the server refuses only a save
// from an OLDER build. So a key or kind that joins without a version bump is deleted by every build
// in the field at the same version (`reportSignatures` joined v3 that way on 15.10.2026). The
// manifest pins each version's set; these tests fail when the set changes without a bump.

// The server reads the table too (app/workspace_kinds.py), so it lies there; read from disk, not
// imported, because the image's frontend stage holds `src/` alone (boardKinds.test.ts).
const read = (file: string) => JSON.parse(readFileSync(new URL(`../../backend/app/data/${file}`, import.meta.url), 'utf-8'))
const { on, keys, entityKinds: kinds, drawKinds, shipped, shippedDrawKinds, shippedBoardKinds }: {
  on: number; keys: Record<string, number>; entityKinds: Record<string, number>; drawKinds: Record<string, number>
  shipped: Record<string, string>; shippedDrawKinds: Record<string, string>; shippedBoardKinds: Record<string, string>
} = read('workspace_manifest.json')
const boardKinds: Record<string, number> = read('board_kinds.json').since

/** The entries of one section a build at version `v` knows, one line each. */
const known = (section: Record<string, number>, tag: string, v: number) =>
  Object.entries(section).filter(([, since]) => since <= v).map(([k]) => `${tag}:${k}`)
/** A set of lines as one short fingerprint. */
const fingerprint = (lines: string[]) => createHash('sha256').update(lines.sort().join('\n')).digest('hex').slice(0, 16)

describe('workspace manifest (backend/app/data/workspace_manifest.json)', () => {
  it('lists exactly the synced keys', () => {
    const synced = Object.entries(MERGE_POLICY).filter(([, p]) => p !== 'local').map(([k]) => k)
    expect(Object.keys(keys).sort()).toEqual(synced.sort())
  })

  it('lists exactly the entity kinds', () => {
    expect(Object.keys(kinds).sort()).toEqual([...ENTITY_KINDS].sort())
  })

  it('lists exactly the drawing kinds', () => {
    expect(Object.keys(drawKinds).sort()).toEqual([...DRAW_KINDS].sort())
  })

  it('names no version this build has not reached', () => {
    for (const since of [...Object.values(keys), ...Object.values(kinds), ...Object.values(drawKinds)]) {
      expect(Number.isInteger(since) && since >= 1 && since <= WORKSPACE_SCHEMA_VERSION).toBe(true)
    }
  })

  // The drawing kinds have their own line per version: they joined the manifest after versions
  // 1–3 shipped, and folding them into `shipped` would have rewritten those lines.
  it('changes no shipped version: a new key or kind needs the next version and a bump', () => {
    const versions = Array.from({ length: WORKSPACE_SCHEMA_VERSION }, (_, i) => i + 1)
    const hint = `builds in the field know this set, so a new key or kind needs "since": ${WORKSPACE_SCHEMA_VERSION + 1} `
      + `and WORKSPACE_SCHEMA_VERSION ${WORKSPACE_SCHEMA_VERSION + 1}. A new version adds its line to "shipped", `
      + `"shippedDrawKinds" and "shippedBoardKinds"; a shipped line is never edited.`
    for (const v of versions) {
      expect(fingerprint([...known(keys, 'key', v), ...known(kinds, 'kind', v)]), `version ${v}: ${hint}`).toBe(shipped[v])
      expect(fingerprint(known(drawKinds, 'draw', v)), `version ${v} (drawing kinds): ${hint}`).toBe(shippedDrawKinds[v])
      expect(fingerprint(known(boardKinds, 'board', v)), `version ${v} (kinds on the sheets): ${hint}`).toBe(shippedBoardKinds[v])
    }
    expect(Object.keys(shipped).map(Number)).toEqual(versions)
    expect(Object.keys(shippedDrawKinds).map(Number)).toEqual(versions)
    expect(Object.keys(shippedBoardKinds).map(Number)).toEqual(versions)
  })

  // The phone apps bring their own build: on an Einsatz with data they do not know they are
  // read-only until the person updates. So its function waits behind the switch (owner, 24.12.2026).
  it('hides what writes data that the apps in the stores do not know', () => {
    expect(on).toBeLessThanOrEqual(WORKSPACE_SCHEMA_VERSION)
    const versions = [keys, kinds, drawKinds, boardKinds].flatMap(Object.values<number>)
    const newer = [...new Set(versions)].filter((since) => since > on)
    const src = fileURLToPath(new URL('..', import.meta.url))
    const code = newer.length ? readdirSync(src, { recursive: true, encoding: 'utf-8' })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file)).map((file) => readFileSync(src + file, 'utf-8')).join('\n').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '') : ''
    expect(newer.filter((since) => !code.includes(`dataOn(${since})`)),
      `the phone apps know version ${on}: a function that writes newer data asks lib/dataVersion · dataOn(<version>) `
      + 'and stays hidden until "on" is raised (docs/native-release.md · «A new kind of data»)').toEqual([])
  })
})
