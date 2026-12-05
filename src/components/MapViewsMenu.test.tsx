// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stubMatchMedia } from '../test/dom.test-utils'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MapViewsButton, type ViewsApi } from './MapViewsMenu'
import { appConfig } from '../config/appConfig'
import { PHONE_QUERY } from '../lib/useIsPhone'
import { setLiveBearing } from '../lib/liveBearing'
import { liveValue } from '../lib/liveValue'

afterEach(cleanup)

// The dock asks whether it is on a phone (useIsPhone). Pinned per test, because the phone is the
// case with the different behaviour.
const pinViewport = (phone: boolean) => {
  stubMatchMedia((q) => phone && q === PHONE_QUERY)
}

const api = (): ViewsApi => ({
  list: [], camera: liveValue({ bearing: 0, center: [7.5, 47.5], zoom: 16 }),
  onGo: vi.fn(), onSave: vi.fn(), onRename: vi.fn(), onDelete: vi.fn(),
  onResetNorth: vi.fn(), onFit: vi.fn(), onLocate: vi.fn(),
})

const openMenu = (onOpenChange: (o: boolean) => void, onToggleCoords: () => void) => {
  const { rerender } = render(<MapViewsButton api={api()} readOnly={false} variant="util"
    btnClassName="tu" open={false} onOpenChange={onOpenChange} glyphClassName="g"
    coordsOn={false} onToggleCoords={onToggleCoords} />)
  rerender(<MapViewsButton api={api()} readOnly={false} variant="util"
    btnClassName="tu" open onOpenChange={onOpenChange} glyphClassName="g"
    coordsOn={false} onToggleCoords={onToggleCoords} />)
}

// «Koordinaten abgreifen» switches on a read-out at the map's bottom-left. On a tablet the dock
// is a narrow column beside the rail and the flip can be read in place; on a phone the dock is
// most of the screen and lands ON the read-out it just asked for.
describe('the views dock · Koordinaten', () => {
  beforeEach(() => pinViewport(false))

  it('stays open on a tablet, so the state flip is visible where it was tapped', () => {
    const onOpenChange = vi.fn(), onToggleCoords = vi.fn()
    openMenu(onOpenChange, onToggleCoords)
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.nav.coords }))
    expect(onToggleCoords).toHaveBeenCalledTimes(1)
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('closes on a phone — the read-out needs the space the dock is standing in', () => {
    pinViewport(true)
    const onOpenChange = vi.fn(), onToggleCoords = vi.fn()
    openMenu(onOpenChange, onToggleCoords)
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.nav.coords }))
    expect(onToggleCoords).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

// A stored view can lack its camera: the load gate keeps such a row, because a dropped row is
// deleted by the next save. The menu compared every row's centre with the live camera and threw.
describe('the views dock · a stored view without a camera', () => {
  beforeEach(() => pinViewport(false))

  it('lists the views it can fly to and leaves the broken ones out', () => {
    const good = { id: 'v1', name: 'Übersicht', center: [7.5, 47.5] as [number, number], zoom: 16, bearing: 0 }
    // no centre; a latitude the map refuses; a centre that is no pair; no zoom
    const broken = [null, [7.5, 95], [7.5, 47.5, 0, 0]].map((center, i) => ({ id: `b${i}`, name: `Kaputt ${i}`, center, zoom: 16, bearing: 0 }))
    const noZoom = { id: 'b3', name: 'Kaputt 3', center: [7.5, 47.5], bearing: 0 }
    const list = [good, ...broken, noZoom] as unknown as ViewsApi['list']
    render(<MapViewsButton api={{ ...api(), list }} readOnly={false} variant="util"
      btnClassName="tu" open onOpenChange={() => {}} glyphClassName="g" />)
    expect(screen.getByText('Übersicht')).toBeTruthy()
    expect(screen.queryByText(/Kaputt/)).toBeNull()
  })
})

// A tap on the map closes the dock around a focused rename field with no blur: the typed name was
// gone (UX pattern sweep 29.11.2026, block 5). It writes when the field goes, once.
describe('the views dock · renaming', () => {
  beforeEach(() => pinViewport(false))

  it('writes the typed name when the dock closes around the field', () => {
    const a = { ...api(), list: [{ id: 'v1', name: 'Übersicht', center: [7.5, 47.5] as [number, number], zoom: 16, bearing: 0 }] }
    const dock = (open: boolean) => <MapViewsButton api={a} readOnly={false} variant="util"
      btnClassName="tu" open={open} onOpenChange={() => {}} glyphClassName="g" />
    const { rerender } = render(dock(true))
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.mapViews.rename }))
    fireEvent.change(screen.getByRole('textbox', { name: appConfig.copy.mapViews.rename }), { target: { value: 'Ost-Seite' } })
    rerender(dock(false))
    expect(a.onRename).toHaveBeenCalledExactlyOnceWith('v1', 'Ost-Seite')
  })
})

// The needle used to wait for the END of a two-finger rotate (App's view state only moves on
// moveend) while the wind arrow beside it already turned with the finger. Both read the Karte's
// per-frame store now (lib/liveBearing), without a new `bearing` prop per frame.
describe('the compass needle · live bearing', () => {
  beforeEach(() => pinViewport(false))
  afterEach(() => { act(() => setLiveBearing(null)) })

  const needle = () => document.querySelector<HTMLElement>('.g')!
  // the settled bearing is the host's camera as of the last move end (ViewsApi.camera)
  const renderCompass = (bearing: number) => render(<MapViewsButton api={{ ...api(), camera: liveValue({ bearing, center: [7.5, 47.5], zoom: 16 }) }} readOnly={false} variant="util"
    btnClassName="tu" open={false} onOpenChange={vi.fn()} glyphClassName="g" />)

  it('shows the settled bearing while no Karte reports a live one', () => {
    renderCompass(40)
    expect(needle().style.transform).toBe('rotate(-40deg)')
  })

  it('turns on every rotate frame, before the gesture ends', () => {
    renderCompass(0)
    act(() => setLiveBearing(12.5))
    expect(needle().style.transform).toBe('rotate(-12.5deg)')
    act(() => setLiveBearing(-170))
    expect(needle().style.transform).toBe('rotate(170deg)')
  })

  it('falls back to the settled bearing once the Karte unmounts', () => {
    renderCompass(25)
    act(() => setLiveBearing(90))
    act(() => setLiveBearing(null))
    expect(needle().style.transform).toBe('rotate(-25deg)')
  })
})

// S8 (20.10.2026): the Karte's Ansichten never closed on Escape, and the Einsatz map's only after
// a pending placement. One Escape closes the popover and goes no further.
describe('the views dock · Escape', () => {
  beforeEach(() => pinViewport(false))

  it('closes the popover and keeps the key from the surface behind it', () => {
    const onOpenChange = vi.fn()
    const behind = vi.fn()
    window.addEventListener('keydown', behind)
    try {
      openMenu(onOpenChange, () => {})
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(onOpenChange).toHaveBeenCalledWith(false)
      expect(behind).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', behind)
    }
  })
})

// «Nach Norden» on a north-up map did nothing (owner's iPhone, 24.11.2026): the row stands only
// while the map is turned.
describe('the views dock · Nach Norden', () => {
  beforeEach(() => pinViewport(false))
  const openAt = (bearing: number) => render(<MapViewsButton api={{ ...api(), camera: liveValue({ bearing, center: [7.5, 47.5], zoom: 16 }) }}
    readOnly={false} variant="util" btnClassName="tu" open onOpenChange={() => {}} glyphClassName="g" />)
  const north = () => screen.queryByRole('button', { name: appConfig.copy.mapViews.north })

  it.each([0, 0.3, -0.3, 360])('is gone at %s°', (b) => { openAt(b); expect(north()).toBeNull() })
  it.each([12, -40, 179])('stands at %s°', (b) => { openAt(b); expect(north()).toBeTruthy() })
})
