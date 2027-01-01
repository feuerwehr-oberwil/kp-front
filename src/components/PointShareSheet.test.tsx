// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MapControls, type MapControlsProps } from '../workspace/MapControls'
import { appConfig } from '../config/appConfig'
import { liveValue } from '../lib/liveValue'
import type { LngLat, MapCamera } from '../types'

vi.mock('./MiniKarte', () => ({ default: () => null }))

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const C = appConfig.copy.nav
const at: LngLat = [7.57042, 47.50756]
const camera = liveValue<MapCamera>({ bearing: 0, center: at, zoom: 17 })
const draw = (mode: 'aim' | 'set') => render(<MapControls {...({
  mapUI: true, mapUtility: false, isPhone: false, displayWeather: null, replayActive: false, panel: null, camera, layers: [],
  coord: { mode, picked: at, aim: liveValue<LngLat | null>(null), setMode: () => {} },
  georefMode: { planId: null }, buildingInfo: null, buildingFirst: { autoOpen: false, markRead: () => {} },
  weather: { on: false }, readings: null, persons: null, magazin: [],
} as unknown as MapControlsProps)} />)
const POINT = "LV95 2'609'929 / 1'261'876\nhttps://map.geo.admin.ch/#/map?center=2609929,1261876&z=10&crosshair=marker"

describe('«Punkt teilen»', () => {
  it('waits for a locked point', () => {
    draw('aim')
    expect(screen.queryByText(C.pointShare)).toBeNull()
  })

  it('hands the device the name, the coordinates and the map link, and nothing else', async () => {
    const share = vi.fn(async () => {})
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { share }))
    draw('set')
    fireEvent.click(screen.getByText(C.pointShare))
    fireEvent.change(await screen.findByLabelText(C.pointShareName), { target: { value: ' Treffpunkt ' } })
    expect(share).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(appConfig.copy.preflight.shareSend))
    await waitFor(() => expect(share).toHaveBeenCalledWith({ text: `Treffpunkt\n${POINT}` }))
  })

  it('copies the same text without a name, where the browser has no share sheet', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }))
    draw('set')
    fireEvent.click(screen.getByText(C.pointShare))
    expect(screen.queryByText(appConfig.copy.preflight.shareSend)).toBeNull()
    fireEvent.click(await screen.findByText(C.pointShareCopy))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(POINT))
    await screen.findByText(appConfig.copy.preflight.shareCopied)
  })

  it('marks the message for a copy by hand where the clipboard is closed', async () => {
    const mark = vi.spyOn(Selection.prototype, 'selectAllChildren')
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText: async () => { throw new Error('closed') } } }))
    draw('set')
    fireEvent.click(screen.getByText(C.pointShare))
    fireEvent.click(await screen.findByText(C.pointShareCopy))
    await screen.findByText(C.pointShareCopyFailed)
    expect((mark.mock.calls[0][0] as Element).textContent).toBe(POINT)
    mark.mockRestore()
  })

  it('does not call a name «Kopiert» that came while the clipboard was still writing', async () => {
    let written = () => {}
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText: () => new Promise<void>((done) => { written = done }) } }))
    draw('set')
    fireEvent.click(screen.getByText(C.pointShare))
    fireEvent.click(await screen.findByText(C.pointShareCopy))
    fireEvent.change(screen.getByLabelText(C.pointShareName), { target: { value: 'Treffpunkt' } })
    await act(async () => written())
    expect(screen.queryByText(appConfig.copy.preflight.shareCopied)).toBeNull()
  })
})
