// @vitest-environment jsdom
import { render, screen, cleanup, act, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The scalars and paste-a-value fields that had no browser form at all: the Hilfe intro, the
// short name and the two geocoder settings.
//
// Every one of them sits on a page that PUTs the WHOLE config document with a 700 ms autosave, so
// the rule they all follow is the one FleetVehiclesEditor and the map centre already follow: an
// incomplete or out-of-range value stays in LOCAL state with a German warning and never enters the
// draft. What these tests pin is that rule — a refused value must leave its siblings saveable.

const { apiGet, apiPut, ApiError } = vi.hoisted(() => {
  class ApiError extends Error {
    status: number
    detail: string
    constructor(status: number, detail: string) { super(detail); this.status = status; this.detail = detail }
  }
  return { apiGet: vi.fn(), apiPut: vi.fn(), ApiError }
})
vi.mock('../lib/api', () => ({ apiGet, apiPut, ApiError }))

import { ConfigProvider } from './ConfigContext'
import { IdentitySection, MapSection } from './ConfigSections'
import { appConfig } from './adminAppConfig'

const M = appConfig.copy.admin.map
const I = appConfig.copy.admin.identity

/** Let the 700 ms autosave debounce elapse. */
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(1200) })
/** The most recent PUT body. */
const sent = () => apiPut.mock.calls[apiPut.mock.calls.length - 1]?.[1] as Record<string, any> | undefined
const type = (el: Element, value: string) => act(async () => { fireEvent.change(el, { target: { value } }) })

/** A station as the API projects it: every default filled in, which is what makes an EMPTIED
 *  number field a 422 rather than a null (schemas.py · AlarmsConfig has no optional int). */
const STATION = {
  version: 'v1',
  identity: { appName: 'Feuerwehr Musterdorf', helpIntro: null },
  map: { defaultView: { center: [7.5547, 47.5072], zoom: 14 }, geocoder: { defaultLocality: null, bboxLv95: null } },
  report: { reversePrintOrder: true, links: [], partnerOrgs: [] },
  alarms: { autoArchiveDays: 7, staleIncidentDays: 30, captureWindowHours: 12, webhooks: [] },
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  apiGet.mockReset().mockResolvedValue(structuredClone(STATION))
  apiPut.mockReset().mockImplementation(async (_p: string, body: unknown) => body)
})
afterEach(() => { cleanup(); vi.useRealTimers() })

async function setup(node: React.ReactNode, ready: () => unknown) {
  await act(async () => { render(<ConfigProvider>{node}</ConfigProvider>) })
  await waitFor(() => expect(ready()).toBeTruthy())
}

describe('identity.helpIntro — the paragraph every new AdF reads', () => {
  it('stores what is typed, and clearing it goes back to the shipped text (null, not "")', async () => {
    await setup(<IdentitySection />, () => screen.getByPlaceholderText(appConfig.copy.help.introFallback))
    const box = screen.getByPlaceholderText(appConfig.copy.help.introFallback)
    await type(box, 'Die digitale Einsatzführung der Feuerwehr Musterdorf.')
    await settle()
    expect(sent()?.identity.helpIntro).toBe('Die digitale Einsatzführung der Feuerwehr Musterdorf.')
    await type(box, '')
    await settle()
    expect(sent()?.identity.helpIntro).toBeNull()
  })

  it('is labelled as its own field, not folded into the Kommandant row', async () => {
    await setup(<IdentitySection />, () => screen.getByText(I.helpIntro))
    expect(screen.getByText(I.helpIntro)).toBeTruthy()
  })
})

// review round 5
describe('identity.shortName — the Karte menu button', () => {
  it('stores the label, holds it to 8 characters, and clearing it is null (the menu symbol)', async () => {
    await setup(<IdentitySection />, () => screen.queryByRole('textbox', { name: new RegExp(I.shortName) }))
    const box = screen.getByRole('textbox', { name: new RegExp(I.shortName) }) as HTMLInputElement
    expect(box.maxLength).toBe(8)
    await type(box, 'FWM')
    await settle()
    expect(sent()?.identity.shortName).toBe('FWM')
    await type(box, '')
    await settle()
    expect(sent()?.identity.shortName).toBeNull()
  })
})

describe('map.geocoder — without these two, address search is national', () => {
  const open = () => setup(<MapSection />, () => screen.queryByPlaceholderText(M.localityPlaceholder))

  it('stores the home locality', async () => {
    await open()
    await type(screen.getByPlaceholderText(M.localityPlaceholder), '4104 Musterdorf BL')
    await settle()
    expect(sent()?.map.geocoder.defaultLocality).toBe('4104 Musterdorf BL')
  })

  it('stores a well-formed LV95 bbox', async () => {
    await open()
    await type(screen.getByPlaceholderText(M.bboxPlaceholder), '2606000,1253000,2616000,1263000')
    await settle()
    expect(sent()?.map.geocoder.bboxLv95).toBe('2606000,1253000,2616000,1263000')
  })

  it('holds back a malformed bbox — and the locality beside it still saves', async () => {
    await open()
    await type(screen.getByPlaceholderText(M.bboxPlaceholder), '2606000,1253000')
    await settle()
    expect(screen.getByText(M.bboxInvalid)).toBeTruthy()
    expect(apiPut).not.toHaveBeenCalled()
    // …the sibling is not taken down with it, which is the whole point of holding it locally
    await type(screen.getByPlaceholderText(M.localityPlaceholder), '4104 Musterdorf BL')
    await settle()
    expect(sent()?.map.geocoder.defaultLocality).toBe('4104 Musterdorf BL')
    expect(sent()?.map.geocoder.bboxLv95).toBeNull()
  })

  it('refuses a reversed box (min past max) rather than un-biasing every search silently', async () => {
    await open()
    await type(screen.getByPlaceholderText(M.bboxPlaceholder), '2616000,1263000,2606000,1253000')
    await settle()
    expect(screen.getByText(M.bboxInvalid)).toBeTruthy()
    expect(apiPut).not.toHaveBeenCalled()
  })

  it('derives a box from the configured centre, because nobody knows their own by heart', async () => {
    await open()
    await act(async () => { fireEvent.click(screen.getByText(M.bboxFromCenterShort)) })
    await settle()
    const box = String(sent()?.map.geocoder.bboxLv95).split(',').map(Number)
    expect(box).toHaveLength(4)
    expect(box[2] - box[0]).toBe(10_000)
    expect(box[3] - box[1]).toBe(10_000)
  })
})

