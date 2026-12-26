import { afterEach, describe, expect, it } from 'vitest'
import { resolveHotkey } from './hotkeys'
import { routeHotkey } from './hotkeyRoute'
import { dragSplit, keyMode, keysFor, readSplit, setKeySide, splitLayout, splitMax, splitPx } from './splitView'

afterEach(() => setKeySide(null))

describe('split view – which layout', () => {
  const at = { wide: true, mode: 'atemschutz', alone: false, full: true, planFull: false } as const
  it('a page covers the Karte as the device last had it, a plan has its own', () => {
    expect(splitLayout(at)).toBe('full')
    expect(splitLayout({ ...at, mode: 'plans' })).toBe('beside')
  })
  it('no edge on a smaller screen, on the Karte alone, or where the page needs the whole screen', () => {
    expect(splitLayout({ ...at, wide: false })).toBeNull()
    expect(splitLayout({ ...at, mode: 'map' })).toBeNull()
    expect(splitLayout({ ...at, alone: true })).toBeNull()
  })
})

describe('split view – the edge', () => {
  const max = splitMax(3440, false, true)
  const at = (x: number) => dragSplit(x, 3440, max)
  it('stays where it is let go, between the narrowest page and what the Karte needs', () => {
    expect(at(1500)).toEqual({ px: 1500, to: 1500 })
    expect(at(900)).toEqual({ px: 1040, to: 1040 })
    expect(at(2950)).toEqual({ px: 2800, to: 2800 })
  })
  it('holds at half, and says half: that is half of any screen', () => {
    expect(at(1720 - 25)).toEqual({ px: 1720, to: 'half' })
    expect(at(1720 + 27)).toEqual({ px: 1747, to: 1747 })
    expect([splitPx('half', 3440, max), splitPx('half', 2560, 1920)]).toEqual([1720, 1280])
  })
  it('closes far past the narrowest page, covers the Karte near the screen’s right', () => {
    expect([at(760).to, at(759).to]).toEqual([1040, 'closed'])
    expect([at(3020).to, at(3021).to]).toEqual([2800, 'full'])
  })
  it('the open Verlauf takes its room from the page, and a smaller window moves the edge in', () => {
    expect(splitMax(3440, true, true)).toBe(2156)
    expect(splitPx(2880, 3440, splitMax(3440, true, true))).toBe(2156)
    expect(splitPx(2880, 2200, splitMax(2200, false, false))).toBe(1560)
  })
  it('reads what an older build kept', () => {
    expect(readSplit({ splitWidth: 'narrow' })).toEqual({ width: 1040, full: false })
    expect(readSplit({ splitWidth: 'half' })).toEqual({ width: 'half', full: false })
    expect(readSplit({ splitWidth: 'full' })).toEqual({ width: 1040, full: true })
    expect(readSplit({ splitWidth: 1500, splitFull: true })).toEqual({ width: 1500, full: true })
    expect(readSplit({})).toEqual({ width: 1040, full: false })
  })
})

describe('split view – whose keys', () => {
  const press = (key: string, side: 'page' | 'map', mode: 'plans' | 'atemschutz' = 'plans') => routeHotkey(
    resolveHotkey({ key, code: `Key${key.toUpperCase()}`, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false } as KeyboardEvent),
    { modalOpen: false, mode: keyMode(mode, 'beside', side), georefPlanId: null, moduleTargetId: () => undefined, tacticalLocked: false, replayActive: false, readOnly: false, linkScoped: false },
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
