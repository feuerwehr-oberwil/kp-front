// @vitest-environment jsdom
// Back = Esc (owner 17.11.2026; UX pattern sweep 29.11.2026, blocks 3 + 12): the hand-rolled work
// sheets and transients that close on Esc by themselves join the back stack (lib/overlays/layer ·
// useBackLayer), so Android's back / the iOS edge swipe closes them – the top one alone – instead
// of leaving the app, or taking the sheet under a time wheel with it. (The Karte's sheets and the
// admin's drawer, tips and select are not in it yet: their surfaces change the address while they
// are open, which the one shared entry does not survive – #905, cut.)

import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetLayers } from './layer'
import { resetPopoverGuard } from './popoverGuard'
import { Sheet } from './Sheet'
import { CtxShell } from '../../components/SheetGrip'
import { GeorefDock } from '../../components/GeorefMode'
import { WheelPopover } from '../../components/WheelPicker'
import { DockInfo } from '../../components/DockInfo'
import { stubMatchMedia } from '../../test/dom.test-utils'
import { whenSettled } from '../../objectVisits/route'

beforeEach(() => { stubMatchMedia(() => false) })
// an open layer unmounted by cleanup walks its entry off – that lands before the next test
afterEach(async () => { cleanup(); await act(() => new Promise<void>((r) => whenSettled(r))); resetLayers(); resetPopoverGuard() })

/** the entry goes up a task after the layer opens (one for all of them) */
const tick = () => act(() => new Promise((r) => setTimeout(r, 0)))
/** Android's back: one press, landed */
const back = async () => {
  await tick()
  await act(async () => {
    const landed = new Promise((r) => window.addEventListener('popstate', r, { once: true }))
    window.history.back()
    await landed
  })
}

describe('the native back closes each hand-rolled layer like its Esc', () => {
  it('the .ctx editor sheet (every editor wears CtxShell)', async () => {
    const onClose = vi.fn()
    render(<CtxShell onClose={onClose}><p>Rauch</p></CtxShell>)
    await back()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('the Passung dock', async () => {
    const onClose = vi.fn()
    render(<GeorefDock label="Plan" onClose={onClose}><p>Passung</p></GeorefDock>)
    await back()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a tapped-open ⓘ tip of a tool dock', async () => {
    render(<DockInfo text="Tippen zum Setzen" />)
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByRole('tooltip')).toBeTruthy()
    await back()
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

})

describe('one back peels one layer', () => {
  const anchor = { left: 100, top: 100, bottom: 140, right: 300, width: 200, height: 40, x: 100, y: 100, toJSON: () => ({}) } as DOMRect

  // dismiss.3: back closed the wheel AND the sheet – a Schichtband edit then saved the old time
  it('the time wheel in a sheet goes alone; the next back closes the sheet', async () => {
    const closeSheet = vi.fn()
    function Form() {
      const [wheel, setWheel] = useState(true)
      return (
        <Sheet open onClose={closeSheet} title="Schichtband">
          {wheel && <WheelPopover anchor={anchor} initial={new Date(2026, 10, 29, 18, 0)} onCommit={() => setWheel(false)} onClose={() => setWheel(false)} />}
        </Sheet>
      )
    }
    render(<Form />)
    expect(document.querySelector('.wheelpop')).toBeTruthy()
    await back()
    expect(document.querySelector('.wheelpop')).toBeNull()
    expect(closeSheet).not.toHaveBeenCalled()
    await back()
    expect(closeSheet).toHaveBeenCalledTimes(1)
  })
})
