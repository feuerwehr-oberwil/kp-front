import { afterEach, describe, expect, it } from 'vitest'
import { resolveHotkey } from './hotkeys'
import { routeHotkey } from './hotkeyRoute'
import { dragSplit, keyMode, keysFor, setKeySide, splitLayout, splitPx, stepSplit } from './splitView'

afterEach(() => setKeySide(null))

describe('split view – which layout', () => {
  const at = { wide: true, mode: 'atemschutz', alone: false, width: 'narrow', planWidth: 'half' } as const
  it('a page takes the device’s width, a plan its own', () => {
    expect(splitLayout(at)).toBe('narrow')
    expect(splitLayout({ ...at, mode: 'plans' })).toBe('half')
  })
  it('no edge on a smaller screen, on the Karte alone, or where the page needs the whole screen', () => {
    expect(splitLayout({ ...at, wide: false })).toBeNull()
    expect(splitLayout({ ...at, mode: 'map' })).toBeNull()
    expect(splitLayout({ ...at, alone: true })).toBeNull()
  })
})

describe('split view – the edge', () => {
  it('steps one at a time: closed, narrow, half, full', () => {
    expect(stepSplit('narrow', -1)).toBe('closed')
    expect(stepSplit('narrow', 1)).toBe('half')
    expect(stepSplit('half', 1)).toBe('full')
    expect(stepSplit('full', 1)).toBe('full')
    expect(stepSplit('full', -1)).toBe('half')
  })
  it('a drag ends at the next step however far it went, a slip moves nothing', () => {
    expect(dragSplit('narrow', 1900)).toBe('half')
    expect(dragSplit('half', -300)).toBe('narrow')
    expect(dragSplit('half', 20)).toBe('half')
  })
  it('the width a page counts on', () => {
    expect([splitPx('narrow', 3440), splitPx('half', 3440), splitPx('full', 3440)]).toEqual([1040, 1720, 3412])
  })
})

describe('split view – whose keys', () => {
  const press = (key: string, side: 'page' | 'map', mode: 'plans' | 'atemschutz' = 'plans') => routeHotkey(
    resolveHotkey({ key, code: `Key${key.toUpperCase()}`, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false } as KeyboardEvent),
    { modalOpen: false, mode: keyMode(mode, 'half', side), georefPlanId: null, moduleTargetId: () => undefined, tacticalLocked: false, replayActive: false, readOnly: false, linkScoped: false },
  ).action
  it('a tool letter arms the tool of the side tapped last, and none while a page without tools has it', () => {
    expect(press('l', 'page').type).toBe('toolPlan')
    expect(press('l', 'map').type).toBe('toolMap')
    expect(press('l', 'page', 'atemschutz').type).toBe('none')
  })
  it('a page letter works from both sides', () => {
    expect(press('a', 'map')).toMatchObject({ type: 'surface', surface: 'atemschutz' })
    expect(press('k', 'page')).toMatchObject({ type: 'surface', surface: 'map' })
  })
  it('a covered Karte has no side', () => {
    expect(keyMode('plans', 'full', 'map')).toBe('plans')
  })
  it('the surfaces’ own listeners: one side at a time, both without a split', () => {
    expect(keysFor('page') && keysFor('map')).toBe(true)
    setKeySide('map')
    expect([keysFor('page'), keysFor('map')]).toEqual([false, true])
  })
})
