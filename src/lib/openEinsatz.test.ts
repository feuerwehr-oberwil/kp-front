// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { IncidentMeta, Workspace } from './incidents'
import { useOpenEinsatz } from './openEinsatz'

const meta = (id: string, title = id) => ({ id, title }) as IncidentMeta
const ws = (n: number) => ({ schemaVersion: n }) as unknown as Workspace

function setup() {
  const { result, rerender: listed } = renderHook((list?: IncidentMeta[]) => useOpenEinsatz(list ?? null))
  const now = () => result.current.open
  const show = (id: string, readOnly = false) => act(() => result.current.show({ meta: meta(id), workspace: ws(1), readOnly }))
  return { now, show, listed, run: (f: (e: typeof result.current) => void) => act(() => f(result.current)) }
}

describe('useOpenEinsatz', () => {
  it('an answer about the Einsatz just left changes nothing of the one open now', () => {
    const { now, show, run } = setup()
    show('a'); show('b')
    const b = now()
    run((e) => e.reflect(meta('a', 'Rauch'))) // «Rückgängig» of A's alarm update, tapped in B
    run((e) => e.replaceWorkspace('a', ws(2)))
    run((e) => e.closedElsewhere(meta('a')))
    run((e) => e.reopened(meta('a')))
    expect(now()).toBe(b)
    run((e) => e.leave())
    run((e) => e.reflect(meta('b')))
    expect(now()).toBeNull()
  })

  // 23.12.2026: the bounded list dropped the row, and the old address stood there again
  it('keeps a correction the list brought when a later list lacks the row, and is steady without news', () => {
    const { now, show, listed } = setup()
    show('a')
    const row = { ...meta('a', 'Rauch'), updated_at: '2026-12-23T10:00:00Z' }
    listed([meta('b'), row])
    const corrected = now()
    expect(corrected?.meta.title).toBe('Rauch')
    listed([meta('b')])
    listed([{ ...row, updated_at: '2026-12-23T10:01:00Z' }]) // a save of the workspace
    listed([meta('a')]) // the device's older copy
    expect(now()).toBe(corrected)
  })

  it('one read-only view after another keeps the way back to the Einsatz that was being worked', () => {
    const { now, show, run } = setup()
    show('a'); show('old-1', true); show('old-2', true)
    expect(now()).toMatchObject({ readOnly: true, returnTo: 'a' })
    show('a')
    expect(now()).toMatchObject({ readOnly: false, returnTo: null })
    // nothing was open before: the list
    run((e) => e.leave())
    show('old-1', true)
    expect(now()?.returnTo).toBeNull()
  })

  it('goes live in place when it is reopened: the same mount, no way back', () => {
    const { now, show, run } = setup()
    show('a'); show('old-1', true)
    const before = now()
    run((e) => e.reopened(meta('old-1', 'wieder offen')))
    expect(now()).toEqual({ ...before, meta: meta('old-1', 'wieder offen'), readOnly: false, returnTo: null })
  })

  it('covers a genuine open only, and mounts afresh for every open and server copy', () => {
    const { now, show, run } = setup()
    const mounts = new Set<number>()
    const seen = () => { mounts.add(now()!.mount); return now()!.cover }
    show('a')
    expect(seen()).toBe(true)
    run((e) => e.liftCover())
    run((e) => e.replaceWorkspace('a', ws(2)))
    expect(seen()).toBe(false)
    show('a') // «Abschliessen» re-shows the Einsatz on screen
    expect(seen()).toBe(false)
    run((e) => e.leave()); show('a')
    expect(seen()).toBe(true)
    expect(mounts.size).toBe(4)
  })
})
