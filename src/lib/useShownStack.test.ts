// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { stackPackBinding } from './buildingPackBinding'
import type { IncidentPlanBinding } from './incidentPlanBindings'
import type { ShownBuilding } from './sheetHome'
import type { TacticalObject } from './tacticalObjects'
import type { TruppTrail } from './truppTrails'
import { useShownStack } from './useShownStack'
import type { BuildingDoc } from '../types'

const binding = (objectId: string, planId = 'modul6') => ({ id: `object:${objectId}:plan:${planId}`, objectId, planId, floors: [{ page: 0, index: 0, name: 'EG' }] }) as IncidentPlanBinding
const stack = (objectId: string, planId = 'modul6'): BuildingDoc => ({ ring: [], ringAspect: 1, floors: [0], pack: { aspect: 1, bindingId: `object:${objectId}:plan:${planId}` } })
const mark: TacticalObject = { id: 'g1', sheet: { planId: 'gebaeude', anno: { id: 'g1', kind: 'text', x: 0.5, y: 0.5 } } }

/** a device: what is saved, and what it shows */
const device = (init: BuildingDoc | null, bindings = [binding('castle'), binding('school')]) => {
  const h = renderHook(({ shownBuilding, objects, trails }: { shownBuilding: ShownBuilding; objects: TacticalObject[]; trails: TruppTrail[] }) => {
    const [stored, setStored] = useState(init)
    return { stored, setStored, ...useShownStack(stored, setStored, { objects, trails, planBindings: bindings, shownBuilding }) }
  }, { initialProps: { shownBuilding: undefined as ShownBuilding, objects: [] as TacticalObject[], trails: [] as TruppTrail[] } })
  return {
    now: () => h.result.current,
    show: (shownBuilding: ShownBuilding, objects: TacticalObject[] = [], trails: TruppTrail[] = []) => h.rerender({ shownBuilding, objects, trails }),
    /** what useGeorefFits does where nothing is shown yet */
    seed: (next: BuildingDoc) => act(() => h.result.current.seedStack(next)),
  }
}

describe('the Gebäude after a corrected address', () => {
  it('nobody drew on it: it follows the address, and nothing is saved', () => {
    const d = device(stack('castle'))
    d.show('castle')
    expect(d.now().building).toEqual(stack('castle'))
    d.show('school')
    expect(d.now().building).toBeNull()
    d.seed(stack('school'))
    expect(d.now().building).toEqual(stack('school'))
    expect(d.now().stored).toEqual(stack('castle'))
    d.show(null)
    expect(d.now().building).toBeNull()
    d.show('castle')
    expect(d.now().building).toEqual(stack('castle'))
  })

  it('the first mark saves the stack it is drawn on – also when the address changed under the open line', () => {
    const d = device(stack('castle'))
    d.show('school')
    d.seed(stack('school'))
    const drawing = d.now() // the render that had the line open
    d.show('castle')
    act(() => drawing.keepStack())
    d.show('castle', [mark])
    expect(d.now().stored).toEqual({ ...stack('school'), objectId: 'school' })
    expect(d.now().building).toBe(d.now().stored)
  })

  it('a line begun on the saved stack brings it back when it lands after the change', () => {
    const d = device(stack('castle'))
    d.show('castle')
    const drawing = d.now()
    d.show('school')
    act(() => drawing.keepStack())
    d.show('school', [mark])
    expect(d.now().building).toEqual({ ...stack('castle'), objectId: 'castle' })
  })

  it('stays after its last mark is removed: the ↶ brings that mark back into the same house', () => {
    const d = device(stack('castle'))
    d.show('castle')
    act(() => d.now().keepStack())
    d.show('school', [mark])
    d.show('school')
    expect(d.now().building).toEqual({ ...stack('castle'), objectId: 'castle' })
  })

  it('takes no drawing any more once another device drew on another building’s', () => {
    const d = device(stack('castle'))
    d.show('castle')
    const drawing = d.now()
    d.show('school')
    d.seed(stack('school'))
    expect(drawing.stackOpen()).toBe(true)
    act(() => d.now().setStored({ ...stack('school'), objectId: 'school' })) // the merge
    expect(drawing.stackOpen()).toBe(false)
    act(() => drawing.keepStack())
    expect(d.now().stored?.objectId).toBe('school')
    expect(d.now().stackOpen()).toBe(true)
  })

  it('…nor once another device picked another footprint by hand; the same one with a storey more still does', () => {
    const outline = (lng: number, floors = [0]): BuildingDoc => ({ src: [[[1, 0], [1, 1], [0, 1]]], geo: { origin: [lng, 47.5], spanM: 20 }, ring: [], ringAspect: 1, floors })
    const d = device(outline(7.5))
    const drawing = d.now()
    act(() => d.now().setStored(outline(7.5, [0, 1])))
    expect(drawing.stackOpen()).toBe(true)
    act(() => d.now().setStored(outline(7.6))) // the next house of the row, the same outline
    expect(drawing.stackOpen()).toBe(false)
  })

  it('an older build’s marks and Spuren keep it, and removing such a mark here says whose it is', () => {
    const d = device(stack('castle'))
    d.show('school', [], [{ id: 'ght-t1', planId: 'gebaeude' } as TruppTrail])
    expect(d.now().building).toEqual(stack('castle'))
    d.show('school', [mark])
    act(() => d.now().keepStack())
    d.show('school')
    expect(d.now().building).toEqual({ ...stack('castle'), objectId: 'castle' })
  })

  it('stays with a mark on it, when it was picked by hand, and while the building is not known', () => {
    const marked = device(stack('castle')), outline = device({ ring: [[0, 0]], ringAspect: 1, floors: [0] }), unknown = device(stack('castle'))
    marked.show('school', [mark])
    outline.show('school')
    expect([marked, outline, unknown].map((d) => d.now().follows)).toEqual([false, false, false])
    expect(marked.now().building).toEqual(stack('castle'))
  })

  it('Modul 1 is never the Gebäude, also where an older Einsatz has it saved – unless it is marked', () => {
    const d = device(stack('castle', 'modul1'), [binding('castle', 'modul1'), binding('castle')])
    d.show('castle')
    expect(d.now().building).toBeNull()
    expect(stackPackBinding(null, [binding('castle', 'modul1'), binding('castle')], 'castle')?.planId).toBe('modul6')
    expect(stackPackBinding(null, [binding('castle', 'modul1')], 'castle')).toBeNull()
    d.show('castle', [mark])
    expect(d.now().building).toEqual(stack('castle', 'modul1'))
  })

  it('an Einsatz without a stack saves the one that comes up', () => {
    const d = device(null)
    d.show('castle')
    d.seed(stack('castle'))
    expect(d.now().stored).toEqual(stack('castle'))
  })
})
