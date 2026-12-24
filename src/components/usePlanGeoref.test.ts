// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { PlanDocument } from '../types'
import { georefSnapshot, resetGeorefMode, startGeorefMode } from '../lib/georefMode'
import { usePlanGeoref } from './usePlanGeoref'

// Review of #893: an object switch (or its ↶) keeps «Modul 2» on the rail and puts another
// building's sheet under it. A pairing mode armed for the sheet just left must end – its «Punkt
// entfernen» would write the OLD sheet's georeference – while a re-mount on the same sheet keeps it.
afterEach(() => resetGeorefMode())

const sheet = (georefKey: string): PlanDocument => ({
  id: 'modul2', code: 'Modul 2', title: '', subtitle: '', imageUrl: '/p.pdf', orientation: 'landscape', georefKey,
})
const render = (georefKey: string) => renderHook(({ key }) => usePlanGeoref({
  plans: [sheet(key)], active: sheet(key), activeId: 'modul2', activeGeorefKey: key,
  georef: georefSnapshot(), georefArmed: true, georefPairs: [], georefFit: null, canGeoref: true, readOnly: false,
  linkViewer: false, measureAR: 1.4, replay: false, boardRef: { current: null },
}), { initialProps: { key: georefKey } })

describe('usePlanGeoref · the sheet under the Modul slot', () => {
  it('ends the pairing mode when another object\'s sheet takes the same Modul slot', () => {
    startGeorefMode('modul2', 1.4, { storageKey: 'object:a:plan:modul2' })
    const hook = render('object:a:plan:modul2')
    expect(georefSnapshot().planId).toBe('modul2') // mounting on its own sheet keeps it
    hook.rerender({ key: 'object:b:plan:modul2' })
    expect(georefSnapshot().planId).toBeNull()
  })

  it('keeps a mode armed for another key it never showed (a phone mounting mid-pairing)', () => {
    startGeorefMode('modul2', 1.4, { storageKey: 'object:a:plan:modul2' })
    const hook = render('modul2') // the sheet docs still resolving: the slot id stands in
    hook.rerender({ key: 'object:a:plan:modul2' })
    expect(georefSnapshot().planId).toBe('modul2')
  })
})
