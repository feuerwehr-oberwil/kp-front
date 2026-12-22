// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { appConfig } from '../config/appConfig'
import type { Follow, PresentationState } from '../lib/presentation'
import type { Presentation } from '../workspace/usePresentation'
import { useIsPhone } from '../lib/useIsPhone'
import { PresentationPill } from './Presentation'
import { DockInfo } from './DockInfo'
import { resetLayers } from '../lib/overlays/layer'

vi.mock('../lib/useIsPhone', () => ({ useIsPhone: vi.fn(() => false) }))

const state: PresentationState = {
  active: true, id: 'p1', seq: 3, started_at: '2026-11-05T20:00:00Z',
  presenter: { client: 'pc1', name: 'Bastian', link: false },
  participants: [], view: null, messages: [],
}

function pill(kind: Follow['kind'], over: Partial<Presentation> = {}) {
  const p = {
    available: true, canStart: false, follow: { kind, id: 'p1' }, state, zeigen: false, mapRings: [], mapStrokes: [], marks: 0, board: undefined,
    isLink: false, start: vi.fn(), end: vi.fn(), followNow: vi.fn(), leave: vi.fn(), toggleZeigen: vi.fn(), unmark: vi.fn(), ...over,
  } satisfies Presentation
  render(<PresentationPill p={p} />)
  return p
}

describe('the presentation pill', () => {
  afterEach(() => { cleanup(); resetLayers(); localStorage.clear(); vi.mocked(useIsPhone).mockReturnValue(false) })
  const C = () => appConfig.copy.presentation

  it('asks a link holder for a name once, then follows under it', () => {
    const p = pill('invited', { isLink: true })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(C().follow) }))
    expect(p.followNow).not.toHaveBeenCalled()
    fireEvent.change(screen.getByPlaceholderText(C().namePlaceholder), { target: { value: 'Sandra Meier' } })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(C().follow) }))
    expect(p.followNow).toHaveBeenCalledWith('Sandra Meier')
  })

  it('a logged-in follower is not asked', () => {
    const p = pill('invited')
    fireEvent.click(screen.getByRole('button', { name: new RegExp(C().follow) }))
    expect(p.followNow).toHaveBeenCalledWith()
  })

  it('a detached follower gets one chip back to the presenter, nothing else', () => {
    const p = pill('detached')
    const back = screen.getByRole('button', { name: new RegExp(C().followAgain) })
    expect(screen.getAllByRole('button')).toHaveLength(1)
    fireEvent.click(back)
    expect(p.followNow).toHaveBeenCalled()
  })

  it('marks a link holder on the presenter row, whatever name it chose', () => {
    pill('presenting', { state: { ...state, participants: [
      { client: 'pc2', name: 'Führungsunterstützung', link: true },
      { client: 'pc3', name: 'Hans Muster', link: false },
    ] } })
    const marked = [...document.querySelectorAll('.present-avs .present-av')].map((el) => el.hasAttribute('data-link'))
    expect(marked).toEqual([true, false])
  })

  // button sweep audit, owner pick 24 (17.11.2026): a tile, the ■ over its word – never a bare ■
  it('on a phone the presenter sees no avatar of itself and «Beenden» as a worded tile', () => {
    vi.mocked(useIsPhone).mockReturnValue(true)
    const p = pill('presenting')
    expect(document.querySelector('.present-pill > .present-av')).toBeNull()
    const end = screen.getByRole('button', { name: C().end })
    expect(end.textContent).toBe(C().end)
    expect(end.classList.contains('present-tile')).toBe(true)
    expect(screen.getByRole('button', { name: new RegExp(C().zeigen) }).textContent).toContain(C().zeigen)
    fireEvent.click(end)
    expect(p.end).toHaveBeenCalled()
  })

  // UX pattern sweep 29.11.2026 (modes.8): Esc switches «Zeigen» off as its chip does; off, the key
  // is the surface's
  it('Esc switches «Zeigen» off – and only while it is on', () => {
    const on = pill('presenting', { zeigen: true })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(on.toggleZeigen).toHaveBeenCalledTimes(1)
    cleanup()
    const off = pill('presenting')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(off.toggleZeigen).not.toHaveBeenCalled()
  })

  it('a focused control with an Esc of its own goes first – the Messen ⓘ folds its tip, «Zeigen» stays', () => {
    const p = pill('presenting', { zeigen: true })
    cleanup()
    render(<><PresentationPill p={p} /><DockInfo text="Tippen zum Messen" /></>)
    const info = screen.getByRole('button', { name: 'Tippen zum Messen' })
    fireEvent.click(info)
    expect(screen.getByRole('tooltip')).toBeTruthy()
    fireEvent.keyDown(info, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(p.toggleZeigen).not.toHaveBeenCalled()
  })

  it('offline or nothing running: no pill at all', () => {
    pill('invited', { available: false })
    expect(screen.queryByRole('region')).toBeNull()
  })
})
