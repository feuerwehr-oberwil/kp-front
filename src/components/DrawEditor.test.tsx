// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { DrawEditor } from './DrawEditor'
import { appConfig } from '../config/appConfig'
import { HOSE_SIZES } from '../lib/hydraulics'
import { askLineMeasure } from '../lib/useRelay'
import { addStyles, appStylesheets } from '../test/dom.test-utils'

afterEach(cleanup)

const noop = () => {}
const base = {
  pointCount: 2,
  onColor: noop, onDashed: noop, onLabel: noop,
  onMarker: noop, onArrow: noop, onShowDistance: noop, onRadius: noop,
  onDelete: noop, onClose: noop,
}

describe('shared magnetic connection controls', () => {
  it('shows both parties, touch actions, routing state and detach', () => {
    const onRouting = vi.fn(), onDetach = vi.fn(), onFocusAttachment = vi.fn()
    render(<DrawEditor {...base}
      drawing={{ kind: 'line', startAttachment: { target: { kind: 'object', id: 'pump' }, routing: 'direct' }, endAttachment: { target: { kind: 'line', id: 'l2', endpoint: 'end' }, routing: 'trace', port: 2 } }}
      attachmentLabels={{ start: 'TLF 1', end: 'Leitung 2' }}
      onRouting={onRouting} onDetach={onDetach} onFocusAttachment={onFocusAttachment} />)
    // named twice: in the «Enden» row at the head (B2·49) and under «Verbindungen»
    expect(screen.getAllByText('TLF 1')).toHaveLength(2); expect(screen.getAllByText('Leitung 2')).toHaveLength(2)
    fireEvent.click(screen.getAllByRole('button', { name: 'Spur' })[0])
    fireEvent.click(screen.getAllByRole('button', { name: 'Verbindung lösen' })[1])
    fireEvent.click(screen.getByRole('button', { name: 'TLF 1' })) // tap the target chip to fly there
    expect(onRouting).toHaveBeenCalledWith('start', 'trace')
    expect(onDetach).toHaveBeenCalledWith('end')
    expect(onFocusAttachment).toHaveBeenCalledWith('start')
  })

  // D3 (24.09.2026): while an end follows a vehicle, the editor LEADS with it — how long, how far,
  // and the way back — and the same end shows no second set of controls under «Verbindungen».
  it('a following end: «Zurück auf Stand …», «Folgen stoppen», «Am Einsatzort lösen», «Hier lösen (Spur behalten)»', () => {
    const onRouting = vi.fn(), onDetach = vi.fn(), onRevertGps = vi.fn(), onDetachHere = vi.fn()
    const gps = { state: 'continuous' as const, confirmedAt: [8, 47] as [number, number], lastSafe: [8.01, 47.01] as [number, number],
      before: { coords: [[7.99, 46.99], [8, 47]] as [number, number][], routing: 'direct' as const, state: 'paused' as const, confirmedAt: [8, 47] as [number, number], lastSafe: [8, 47] as [number, number], at: '2026-09-23T20:31:00.000Z' } }
    render(<DrawEditor {...base}
      drawing={{ kind: 'line', endAttachment: { target: { kind: 'object', id: 'gps-3', live: true }, routing: 'trace', gps } }}
      attachmentLabels={{ end: 'TLF' }}
      gpsInfo={{ end: { line: 'Leitung 1', vehicle: 'TLF', since: '20:31', distance: '1.1 km', onSite: true } }}
      onRouting={onRouting} onDetach={onDetach} onRevertGps={onRevertGps} onDetachHere={onDetachHere} />)
    expect(screen.getByText('Leitung 1 · folgt TLF seit 20:31 Uhr')).toBeTruthy()
    expect(screen.getByText('jetzt 1.1 km entfernt')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Zurück auf Stand am Einsatzort (20:31 Uhr)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Folgen stoppen' }))
    fireEvent.click(screen.getByRole('button', { name: 'Am Einsatzort lösen' }))
    fireEvent.click(screen.getByRole('button', { name: 'Hier lösen (Spur behalten)' }))
    expect(onRevertGps).toHaveBeenCalledWith('end')
    expect(onRouting).toHaveBeenCalledWith('end', 'direct')
    expect(onDetach).toHaveBeenCalledWith('end')
    expect(onDetachHere).toHaveBeenCalledWith('end')
    // one place per question: no second detach or route row for this end
    expect(screen.getAllByRole('button', { name: /lösen/ })).toHaveLength(2)
    expect(screen.queryByText('GPS folgt aktiv')).toBeNull()
  })

  it('a STOPPED end reads «Folgen gestoppt» and offers «Weiter folgen» instead of «Folgen stoppen»', () => {
    const onRouting = vi.fn()
    render(<DrawEditor {...base}
      drawing={{ kind: 'line', endAttachment: { target: { kind: 'object', id: 'gps-3', live: true }, routing: 'direct', gps: { state: 'paused', confirmedAt: [8, 47], lastSafe: [8.01, 47.01] } } }}
      gpsInfo={{ end: { line: 'Leitung 1', vehicle: 'TLF', distance: '1.1 km', stopped: true, onSite: false } }}
      onRouting={onRouting} onDetach={noop} onDetachHere={noop} />)
    expect(screen.getByText('Leitung 1 · Folgen gestoppt · TLF')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Weiter folgen' }))
    expect(onRouting).toHaveBeenCalledWith('end', 'trace')
  })

  it('a trace WITHOUT a kept on-site line: no way back, and nothing says «Einsatzort»', () => {
    render(<DrawEditor {...base}
      drawing={{ kind: 'line', endAttachment: { target: { kind: 'object', id: 'gps-3', live: true }, routing: 'trace', gps: { state: 'continuous', confirmedAt: [8, 47], lastSafe: [8.01, 47.01] } } }}
      gpsInfo={{ end: { line: 'Linie', vehicle: 'TLF', distance: '1.1 km', onSite: false } }}
      onRouting={noop} onDetach={noop} onRevertGps={noop} onDetachHere={noop} />)
    expect(screen.getByText('Linie · folgt TLF')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Zurück auf Stand/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Einsatzort/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Hier lösen (Spur behalten)' })).toBeTruthy()
  })

  it('a paused GPS end that never traced (no block) lets go «Am Einsatzort»', () => {
    const onDetach = vi.fn()
    render(<DrawEditor {...base}
      drawing={{ kind: 'line', endAttachment: { target: { kind: 'object', id: 'gps-3', live: true }, routing: 'direct', gps: { state: 'paused', confirmedAt: [8, 47], lastSafe: [8, 47] } } }}
      onRouting={noop} onDetach={onDetach} />)
    expect(screen.queryByText('Hier lösen')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Am Einsatzort lösen' }))
    expect(onDetach).toHaveBeenCalledWith('end')
  })
})

// B2·49 (owner pick UX journeys, 25.11.2026): the line's ends in words at the head of the panel
describe('the «Enden» row', () => {
  it('reads «Hydrant 2 m → TLF», releases the one docked end, and a tap goes to «Verbindungen»', () => {
    const onDetach = vi.fn()
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    render(<DrawEditor {...base}
      drawing={{ kind: 'line', endAttachment: { target: { kind: 'object', id: 'tlf' }, routing: 'direct' } }}
      attachmentLabels={{ end: 'TLF' }} endHydrantM={{ start: 2.2 }} onDetach={onDetach} />)
    const row = screen.getByTitle('Zu den Verbindungen')
    expect(row.textContent).toBe('EndenHydrant2 m→TLF')
    fireEvent.click(row)
    expect(scroll).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Verbindung zu TLF lösen' }))
    expect(onDetach).toHaveBeenCalledWith('end')
  })

  it('reads «beim Hydrant», not «Hydrant 0 m», for an end drawn on the hydrant', () => {
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} endHydrantM={{ start: 0.3, end: 0.6 }} />)
    expect(screen.getByText('Enden').parentElement!.textContent).toBe('Endenbeim Hydrant→Hydrant1 m')
  })

  // Üben feedback (owner 27.11.2026, «the enden content should also be on the right»): the words
  // stood right after «Enden»; every other row starts its control at the label column's edge.
  it('puts its words in the control column, wrapping the two ends as units, a long name giving way first', () => {
    const sheets = addStyles(...appStylesheets())
    const { container } = render(<DrawEditor {...base}
      drawing={{ kind: 'line', startAttachment: { target: { kind: 'object', id: 'h' }, routing: 'direct' } }}
      attachmentLabels={{ start: 'Hydrant H-142 Schlossgasse Nord' }} onDetach={noop} onArrow={noop} />)
    // the label column of every .de-row (Linienende below it), and the same gap to the value
    // (jsdom keeps a var() declaration as written, so the rule text is what compares)
    const css = (sel: string, prop: string) => getComputedStyle(container.querySelector(sel)!).getPropertyValue(prop)
    expect(css('.de-ends-k', 'flex')).toBe(css('.de-row > :first-child', 'flex'))
    expect(css('.de-ends-go', 'gap')).toBe(css('.de-row', 'gap'))
    // two ends that cannot share the column beside «Lösen» stand on two lines, the → with the second
    expect(css('.de-ends-v', 'flex-wrap')).toBe('wrap')
    expect(container.querySelectorAll('.de-end')[1].textContent).toBe('→nichts')
    expect(screen.getByTitle('Hydrant H-142 Schlossgasse Nord')).toBeTruthy()
    expect(getComputedStyle(screen.getByText('nichts')).flexShrink).toBe('0')
    for (const s of sheets) s.ownerNode?.remove()
  })

  it('stays away when neither end holds anything, and offers no «Lösen» read-only', () => {
    const { container } = render(<DrawEditor {...base} drawing={{ kind: 'line' }} />)
    expect(container.querySelector('.de-ends')).toBeNull()
    cleanup()
    render(<DrawEditor {...base} readOnly
      drawing={{ kind: 'line', endAttachment: { target: { kind: 'object', id: 'tlf' }, routing: 'direct' } }}
      attachmentLabels={{ end: 'TLF' }} onDetach={noop} />)
    expect(screen.getByText('nichts')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Verbindung zu TLF/ })).toBeNull()
  })
})

// Measuring a line AFTER it was drawn: before this the length was only reachable by re-drawing
// the line with the Messen tool, and the Höhenprofil not at all.
describe('Messung on an already drawn line', () => {
  const D = appConfig.copy.drawingEditor

  // collapsed since 15.09.: the group is one row until opened, then length, hose count AND the
  // Höhenprofil come at once – no second toggle inside
  it('states length + hose count once the group is opened', () => {
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} lengthM={412} />)
    expect(screen.queryByText('412 m')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: D.measurement }))
    expect(screen.getByText('412 m')).toBeTruthy()
    // the configured reserve named apart; the hose length rides in the value, so the label stays one line
    expect(screen.getByText('21 + 2 Reserve × 20 m')).toBeTruthy()
  })

  // Manuel 09.11.2026: a tap on a Leitung's pump on the map is about the Wassertransport
  it('opens unfolded when the line was opened from one of its pumps; a tap folds it for good', () => {
    askLineMeasure('d1')
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} lengthM={412} waterRelay={{ lineId: 'd1' }} />)
    const toggle = screen.getByRole('button', { name: D.measurement })
    expect(toggle).toHaveProperty('ariaExpanded', 'true')
    fireEvent.click(toggle)
    expect(toggle).toHaveProperty('ariaExpanded', 'false')
  })

  // Manuel 30.11.2026: a pump tapped on the map whose warning stood under the chart, out of sight
  it('opened from a pump that warns, it brings the pump warnings into view rather than the group top', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))))
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    askLineMeasure('d1')
    // a pump pinned 1.9 km down a 2 km line gets no water (flat ground: no profile offline)
    render(<DrawEditor {...base} drawing={{ kind: 'line', hose: '75', relay: { pumps: [{ atM: 1900 }] } }} lengthM={2000}
      profileCoords={[[7.5, 47.5], [7.5265, 47.5]]} waterRelay={{ lineId: 'd1', onChange: noop }} />)
    const warning = await screen.findByText(/^Pumpe 1:/)
    await waitFor(() => expect(scroll.mock.contexts[scroll.mock.contexts.length - 1]).toBe(warning.closest('p')))
    expect(scroll).toHaveBeenLastCalledWith(expect.objectContaining({ block: 'nearest' }))
    vi.unstubAllGlobals()
  })

  it('a pump warning that clears leaves the scroll where it is', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))))
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    askLineMeasure('d1')
    const props = { ...base, lengthM: 2000, profileCoords: [[7.5, 47.5], [7.5265, 47.5]] as [number, number][],
      waterRelay: { lineId: 'd1', onChange: noop } }
    const { rerender } = render(<DrawEditor {...props} drawing={{ kind: 'line', hose: '75', relay: { pumps: [{ atM: 1900 }] } }} />)
    const warning = await screen.findByText(/^Pumpe 1:/)
    // the reveal scroll runs in a passive effect, a task AFTER the warning is drawn: count only once
    // it landed, or under load it lands after the count and reads as a scroll on the clear
    await waitFor(() => expect(scroll.mock.contexts[scroll.mock.contexts.length - 1]).toBe(warning.closest('p')))
    const calls = scroll.mock.calls.length
    // the pump dragged back towards the source: it gets water again
    rerender(<DrawEditor {...props} drawing={{ kind: 'line', hose: '75', relay: { pumps: [{ atM: 300 }] } }} />)
    await waitFor(() => expect(screen.queryByText(/^Pumpe 1:/)).toBeNull())
    expect(scroll).toHaveBeenCalledTimes(calls)
    vi.unstubAllGlobals()
  })

  it('fetches the Höhenprofil only when the group is opened (no swisstopo request on selection)', () => {
    const fetchMock = vi.fn(() => new Promise(() => {}))
    vi.stubGlobal('fetch', fetchMock)
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} lengthM={412} profileCoords={[[7.5, 47.5], [7.51, 47.51]]} />)
    expect(screen.getByRole('button', { name: D.measurement })).toHaveProperty('ariaExpanded', 'false')
    expect(fetchMock).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: D.measurement }))
    // the request is debounced (useLineProfile); the profile block is already up and loading
    expect(screen.getByText(appConfig.copy.measure.profile)).toBeTruthy()
    expect(screen.getByText(appConfig.copy.measure.profileLoading)).toBeTruthy()
    vi.unstubAllGlobals()
  })

  it('has no Messung section on an area or an uncalibrated plan line', () => {
    render(<DrawEditor {...base} drawing={{ kind: 'area' }} lengthM={412} />)
    expect(screen.queryByText(D.measurement)).toBeNull()
    cleanup()
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} lengthM={null} />)
    expect(screen.queryByText(D.measurement)).toBeNull()
  })

  // lead 05.11.2026: a Leitung with a Wassertransport reads as the relay Ø (lib/hydraulics ·
  // lineHose), so adding one writes that Ø out at once – the Schlauch row never jumps «–» → 75
  it('adding a Wassertransport stores the relay Ø on a Leitung without one, and keeps a picked one', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    const coords: [number, number][] = [[7.5, 47.5], [7.51, 47.51]]
    for (const [hose, written] of [[undefined, { hose: '75', relay: {} }], ['40', { relay: {} }]] as const) {
      const onChange = vi.fn()
      render(<DrawEditor {...base} drawing={{ kind: 'line', hose }} lengthM={412} profileCoords={coords} onHose={noop} waterRelay={{ onChange }} />)
      expect(screen.getByRole('button', { name: `${D.hose}: ${hose ? appConfig.copy.relay.hoseLabels[hose] : D.hoseNone}` })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: D.measurement }))
      fireEvent.click(screen.getByRole('button', { name: appConfig.copy.relay.add }))
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(onChange).toHaveBeenCalledWith(written)
      cleanup()
    }
    vi.unstubAllGlobals()
  })

  it('offers no Höhenprofil where there is no height data (the Plan)', () => {
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} lengthM={412} />)
    fireEvent.click(screen.getByRole('button', { name: D.measurement }))
    expect(screen.queryByText(appConfig.copy.measure.profile)).toBeNull()
  })
})

/* No preset row since 09.09. («das ganze Stil-Ding»): a line's decoration is assembled from the
 * raw controls — Abschluss, Stil (solid/dash/Ketten), the letter field. The Verlauf still names
 * the known combinations (lib/lineStyle · lineStyleName), which drawingEdit.test pins. */
describe('no preset row', () => {
  it('renders no preset chips on a line — the raw controls are the way in', () => {
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} />)
    // (.de-preset itself lives on — the content letters and routing chips wear it)
    for (const p of appConfig.drawing.linePresets) {
      expect(screen.queryByRole('button', { name: p.label })).toBeNull()
    }
  })
})

/* Owner, sweep 27.10.2026 #7: a line leads with its Abschluss (+ Richtung umkehren), then Linie,
 * Farbe, Text/Marker, then the rest — and no shape has a «Stärke» any more. */
describe('line editor order', () => {
  const D = appConfig.copy.drawingEditor
  // the row's own word – a picture-only row names its pick under it (`.de-pick`, audit A2/A3)
  const labels = (c: HTMLElement) => [...c.querySelectorAll('.de-row > span:first-child')].map((e) => e.firstChild?.textContent)

  it('reads Abschluss → Linie → Farbe → Text → Marker → Inhalt, without Stärke', () => {
    const { container } = render(<DrawEditor {...base} drawing={{ kind: 'line' }} onEnding={noop} onReverse={noop} onContent={noop} />)
    expect(labels(container).slice(0, 6)).toEqual([D.ending, D.lineStyle, D.color, D.label, D.marker, D.content])
    // the reverse action sits directly under the Abschluss, in its group
    expect(screen.getByRole('button', { name: D.reverse }).closest('.de-group')!.querySelector('.de-row > span')!.firstChild!.textContent).toBe(D.ending)
    expect(labels(container)).not.toContain(D.width)
  })

  // Üben feedback (owner 27.11.2026, «align this to the proper right side»): at its word's width
  // «Richtung umkehren» ran 6px past the sheet's content edge on the tablet. A body act fills the
  // control column like a field or a menu, so it ends where every row ends (08-toasts · .de-act).
  it('«Richtung umkehren» fills the control column, its word wrapping inside it if it must', () => {
    const sheets = addStyles(...appStylesheets())
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} onEnding={noop} onReverse={noop} />)
    const act = getComputedStyle(screen.getByRole('button', { name: D.reverse }))
    expect([act.flexGrow, act.minWidth, act.whiteSpace]).toEqual(['1', '0px', 'normal'])
    for (const s of sheets) s.ownerNode?.remove()
  })

  it('offers no Stärke on an area or a circle either', () => {
    for (const kind of ['area', 'circle'] as const) {
      const { container, unmount } = render(<DrawEditor {...base} drawing={{ kind, radiusM: 20 }} />)
      expect(labels(container)).not.toContain(D.width)
      unmount()
    }
  })
})

/* Owner, sweep 28.10.2026 #19 (pick 19A): the line «Typ» is ONE menu row – letter and word on the
 * button, all eight in the menu (WW Wasserwerfer added the same day), Leitungen and Haltelinien
 * split by a rule; Wasser stores nothing. */
describe('the line Typ menu', () => {
  const D = appConfig.copy.drawingEditor
  const L = appConfig.copy.lineDecor
  it('names the current Typ on its button and picks from the menu', async () => {
    const onContent = vi.fn()
    render(<DrawEditor {...base} drawing={{ kind: 'line', content: 'G' }} onContent={onContent} />)
    const trigger = screen.getByRole('button', { name: `${D.content}: ${L.G}` })
    expect(trigger.textContent).toContain('G')
    fireEvent.click(trigger)
    const items = await screen.findAllByRole('menuitem')
    // the current pick says so in words, after its label (MenuPick · duck sweep ELEM.7)
    expect(items.map((i) => i.textContent)).toEqual(['W' + L.W, 'WW' + L.WW, 'S' + L.S, 'H' + L.H, 'P' + L.P, 'N' + L.N, 'T' + L.T, 'G' + L.G + D.menuPicked])
    expect(document.querySelectorAll('.ui-menu-sep')).toHaveLength(1)
    fireEvent.click(items[0])
    expect(onContent).toHaveBeenCalledWith(undefined)
  })
  it('stores the Wasserwerfer as «WW», never as the W an older Wasser line carries', async () => {
    const onContent = vi.fn()
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} onContent={onContent} />)
    fireEvent.click(screen.getByRole('button', { name: `${appConfig.copy.drawingEditor.content}: ${L.W}` }))
    fireEvent.click((await screen.findAllByRole('menuitem'))[1])
    expect(onContent).toHaveBeenCalledWith('WW')
  })
  it('reads no letter as Wasser', () => {
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} onContent={noop} />)
    expect(screen.getByRole('button', { name: `${D.content}: ${L.W}` })).toBeTruthy()
    expect(screen.queryByRole('button', { name: L.S })).toBeNull() // no chip row any more
  })
})

// Owner 05.11.2026: five Ø chips wrapped on the iPhone («110» alone on a second row), and in the
// tablet's sheet too – the «Schlauch» row is the «Typ» row's menu, every Ø with its unit
describe('the Schlauch menu', () => {
  const D = appConfig.copy.drawingEditor
  const R = appConfig.copy.relay
  it('names the Ø on its button and picks another from the menu', async () => {
    const onHose = vi.fn()
    render(<DrawEditor {...base} drawing={{ kind: 'line', hose: '75' }} onHose={onHose} />)
    expect(screen.queryByRole('button', { name: '110' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: `${D.hose}: ${R.hoseLabels['75']}` }))
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((i) => i.textContent)).toEqual([D.hoseNone, ...HOSE_SIZES.map((h) => R.hoseLabels[h] + (h === '75' ? D.menuPicked : ''))])
    fireEvent.click(items[5])
    expect(onHose).toHaveBeenCalledWith('110')
  })

  // owner 14.11.2026: «schlauch should be empty by default and not 40mm»
  it('a Leitung nobody picked a Ø for shows none, and «Kein» clears a picked one', async () => {
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} onHose={noop} />)
    expect(screen.getByRole('button', { name: `${D.hose}: ${D.hoseNone}` }).textContent).toBe('–')
    cleanup()
    const onHose = vi.fn()
    render(<DrawEditor {...base} drawing={{ kind: 'line', hose: '55' }} onHose={onHose} />)
    fireEvent.click(screen.getByRole('button', { name: `${D.hose}: ${R.hoseLabels['55']}` }))
    fireEvent.click((await screen.findAllByRole('menuitem'))[0])
    expect(onHose).toHaveBeenCalledWith(undefined)
  })

  it('offers no «Kein» on a Wassertransport: its calculation needs a Ø', async () => {
    render(<DrawEditor {...base} drawing={{ kind: 'line', hose: '75', relay: {} }} onHose={noop} />)
    fireEvent.click(screen.getByRole('button', { name: `${D.hose}: ${R.hoseLabels['75']}` }))
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((i) => i.textContent)).toEqual(HOSE_SIZES.map((h) => R.hoseLabels[h] + (h === '75' ? D.menuPicked : '')))
  })
})

// The Einsatzleiter must be able to ask how long the Leitung is without being able to move it:
// read-only keeps every number and drops every control.
describe('read-only (viewer / Führungsansicht)', () => {
  const D = appConfig.copy.drawingEditor

  it('keeps the numbers a locked surface is opened FOR', () => {
    render(<DrawEditor {...base} readOnly drawing={{ kind: 'line' }} lengthM={412} profileCoords={[[7.5, 47.5], [7.51, 47.51]]} />)
    fireEvent.click(screen.getByRole('button', { name: D.measurement }))
    expect(screen.getByText('412 m')).toBeTruthy()
    expect(screen.getByText(appConfig.copy.measure.profile)).toBeTruthy()
  })

  it('drops every control that would change the shape', () => {
    render(<DrawEditor {...base} readOnly drawing={{ kind: 'line', label: 'Angriff Ost' }} lengthM={412}
      onToggleLock={noop} onEnding={noop} onContent={noop} />)
    expect(screen.queryByText(D.color)).toBeNull()
    expect(screen.queryByText(D.width)).toBeNull()
    expect(screen.queryByText(D.ending)).toBeNull()
    expect(screen.queryByText(D.showLengthOnMap)).toBeNull() // «Länge auf Karte» writes to the drawing
    expect(screen.queryByRole('button', { name: new RegExp(appConfig.copy.delete) })).toBeNull()
    expect(screen.queryByRole('button', { name: new RegExp(D.lock) })).toBeNull()
    expect(document.querySelector('input')).toBeNull() // Text/Marker are read, not typed
    expect(screen.getByText('Angriff Ost')).toBeTruthy() // …but the shape's own name still reads
  })

  // RBAC audit 22.10.2026: a viewer tapping a Leitung asks WHICH one, what it carries and who is on it
  it('states a Leitung’s Inhalt, Leitung-Nr. and Trupp, and keeps the jump to the Trupp', () => {
    const onShowTrupp = vi.fn()
    render(<DrawEditor {...base} readOnly drawing={{ kind: 'line', content: 'S', lineNo: 3 }}
      truppOnLine="Meier Anna" onShowTrupp={onShowTrupp} onLineNo={noop} onContent={noop} onTrupp={noop} trupps={[{ id: 't1', name: 'Meier Anna' }]} />)
    expect(screen.getByText(D.content)).toBeTruthy()
    expect(screen.getByText(appConfig.copy.lineDecor.S)).toBeTruthy()
    expect(screen.getByText(D.lineNo)).toBeTruthy()
    expect(screen.getByText('3')).toBeTruthy()
    expect(screen.getByText('Meier Anna')).toBeTruthy()
    expect(screen.queryByRole('button', { name: D.trupp })).toBeNull() // the picker is not drawn
    fireEvent.click(screen.getByRole('button', { name: D.truppShow }))
    expect(onShowTrupp).toHaveBeenCalledTimes(1)
  })

  it('states what an Absperrkreis covers, not just its radius', () => {
    render(<DrawEditor {...base} readOnly drawing={{ kind: 'circle', radiusM: 100 }} areaM2={31416} perimeterM={628} />)
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.drawingEditor.measurement }))
    expect(screen.getByText(appConfig.copy.measure.area)).toBeTruthy()
    expect(screen.getByText(appConfig.copy.measure.perimeter)).toBeTruthy()
    expect(screen.getByText('628 m')).toBeTruthy()
  })
})

// A Leitung goes into a Keller as often as up a Treppe — the storey stepper reads the same as
// the Geschoss rows in the symbol panel (ContextPanel · Stepper `seedOnDec`).
describe('Stockwerk on a Leitung', () => {
  const line = { kind: 'line' as const }

  it('seeds EG (0) on the first tap of −, then steps into the Untergeschosse', () => {
    const onFloorTag = vi.fn()
    const { rerender } = render(<DrawEditor {...base} drawing={line} onFloorTag={onFloorTag} />)
    fireEvent.pointerDown(screen.getByLabelText('weniger'))
    expect(onFloorTag).toHaveBeenCalledWith(0)
    rerender(<DrawEditor {...base} drawing={{ ...line, floorTag: 0 }} onFloorTag={onFloorTag} />)
    fireEvent.pointerDown(screen.getByLabelText('weniger'))
    expect(onFloorTag).toHaveBeenLastCalledWith(-1)
  })

  it('takes a typed Untergeschoss', () => {
    const onFloorTag = vi.fn()
    render(<DrawEditor {...base} drawing={line} onFloorTag={onFloorTag} />)
    fireEvent.click(screen.getByTitle(appConfig.copy.stepper.typeToEnter))
    const input = screen.getByRole('textbox', { name: appConfig.copy.drawingEditor.floorTag }) as HTMLInputElement
    fireEvent.change(input, { target: { value: '-1' } })
    fireEvent.blur(input)
    expect(onFloorTag).toHaveBeenCalledWith(-1)
  })
})



// «Abschluss» is four pictures. A hold used to answer with the NAME, which the picture already
// gives; the consequence — Entwicklungsgrenze, and a deleted Teilstück letting its lines go — is
// what a name cannot carry. Delivered through the app's own bubble (data-holdexplain), the same
// way the Typ letters in this sheet are explained.
describe('the Abschluss options explain themselves', () => {
  it('carries the consequence on each option, in the bubble and not as a native title', () => {
    const C = appConfig.copy.drawingEditor
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} onEnding={noop} onMarker={noop} />)
    const teil = screen.getByRole('button', { name: C.endingTeilstueckWhat })
    expect(teil.getAttribute('data-holdexplain')).not.toBeNull()
    // ⚠️ no `title`, or the native tooltip arrives a second later and says it twice
    expect(teil.getAttribute('title')).toBeNull()
    // …and it says what the thing MEANS, its name first (audit B2); the lines a Teilstück lets go
    // show it on the picture (no toast since owner pick 28, 17.11.2026 – ↶ takes it back)
    expect(C.endingTeilstueckWhat).toMatch(/^Teilstück – .*teilt sich/)
    expect(C.endingArrowStopWhat).toMatch(/Entwicklungsgrenze/)

    // the Strichart pictures answer the same way — «welche Seite zeigen die Zähne»
    const teeth = screen.getByRole('button', { name: C.lineHalteliniUp })
    expect(teeth.getAttribute('data-holdexplain')).not.toBeNull()
    expect(teeth.getAttribute('title')).toBeNull()
  })
})

// The Fläche IS the Abschnitt (FKS Einsatzführung 3.5.2): Leiter + Auftrag live on the shape.
// Offered only where the caller passes the handlers — the Lage; a Plan sketch passes none.
describe('Abschnitt on a Fläche', () => {
  const D = appConfig.copy.drawingEditor

  it('offers Leiter + Auftrag on an area, and commits the Auftrag once on blur', () => {
    const onLeiter = vi.fn(), onAuftrag = vi.fn()
    render(<DrawEditor {...base} drawing={{ kind: 'area' }}
      onAbschnittLeiter={onLeiter} onAbschnittAuftrag={onAuftrag} people={['Oblt Steiner']} />)
    expect(screen.getByText(D.abschnittLeiter)).toBeTruthy()
    const input = screen.getByPlaceholderText(D.abschnittAuftragPlaceholder)
    fireEvent.change(input, { target: { value: 'Brandbekämpfung Trakt B' } })
    expect(onAuftrag).not.toHaveBeenCalled() // one undo step, one record row — never per keystroke
    fireEvent.blur(input)
    expect(onAuftrag).toHaveBeenCalledWith('Brandbekämpfung Trakt B')
  })

  it('clears via an emptied field, as undefined', () => {
    const onAuftrag = vi.fn()
    render(<DrawEditor {...base} drawing={{ kind: 'area', abschnittAuftrag: 'alt' }} onAbschnittAuftrag={onAuftrag} />)
    const input = screen.getByPlaceholderText(D.abschnittAuftragPlaceholder)
    fireEvent.change(input, { target: { value: '  ' } })
    fireEvent.blur(input)
    expect(onAuftrag).toHaveBeenCalledWith(undefined)
  })

  it('stays hidden on a line, and on an area without handlers (the Plan)', () => {
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} onAbschnittLeiter={vi.fn()} />)
    expect(screen.queryByText(D.abschnittLeiter)).toBeNull()
    cleanup()
    render(<DrawEditor {...base} drawing={{ kind: 'area' }} />)
    expect(screen.queryByText(D.abschnittLeiter)).toBeNull()
  })

  it('shows the FKS Richtwert above four Abschnitte — a hint, never a gate', () => {
    render(<DrawEditor {...base} drawing={{ kind: 'area' }} onAbschnittLeiter={vi.fn()} abschnittCount={5} />)
    expect(screen.getByText(D.abschnittMaxHint)).toBeTruthy()
  })

  it('states Leiter + Auftrag read-only for the Führungsansicht', () => {
    render(<DrawEditor {...base} drawing={{ kind: 'area', abschnittLeiter: 'Oblt Steiner', abschnittAuftrag: 'Wasserversorgung' }} readOnly />)
    expect(screen.getByText('Oblt Steiner')).toBeTruthy()
    expect(screen.getByText('Wasserversorgung')).toBeTruthy()
  })
})

// 16.11.2026: a plain person on a Leitung, without a Trupp («just add a normal person»).
describe('Person on a Leitung', () => {
  const D = appConfig.copy.drawingEditor

  it('is offered on a line with no Trupp registered at all, and stated read-only', () => {
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} onPerson={vi.fn()} people={['Frei Nico']} />)
    expect(screen.getByText(D.person)).toBeTruthy()
    expect(screen.queryByText(D.trupp)).toBeNull() // the Trupp picker still needs a Trupp
    cleanup()
    render(<DrawEditor {...base} drawing={{ kind: 'line', person: 'Frei Nico' }} readOnly />)
    expect(screen.getByText('Frei Nico')).toBeTruthy()
  })

  it('stays hidden without the handler (a Wand)', () => {
    render(<DrawEditor {...base} drawing={{ kind: 'line', role: 'wand' }} />)
    expect(screen.queryByText(D.person)).toBeNull()
  })
})

// M5 (13.11.2026): the Linie row is a real Segmented – the picked stroke wears the choice fill
// like the «Abschluss» above it, and a chain and a dash stay one choice.
describe('Linie row', () => {
  const C = appConfig.copy.drawingEditor
  it('marks the picked stroke as the Segmented choice, and a chain clears the dash', () => {
    const onDashed = vi.fn(), onMarker = vi.fn()
    render(<DrawEditor {...base} drawing={{ kind: 'line', dashed: true }} onDashed={onDashed} onMarker={onMarker} />)
    const dashed = screen.getByRole('button', { name: C.lineDashed })
    expect(dashed.classList.contains('useg-btn')).toBe(true)
    expect(dashed.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: C.lineHalteliniUp }))
    expect(onMarker).toHaveBeenCalledWith('▲')
    expect(onDashed).toHaveBeenCalledWith(false)
  })

  // button sweep audit A2/A3 (17.11.2026): pictures alone, and the hold that names them is
  // taught nowhere – the row label says what is picked
  it('names the picked Linienende and Linienart under the row word', () => {
    const pick = (word: string) => [...document.querySelectorAll('.de-row > span:first-child')]
      .find((e) => e.firstChild?.textContent === word)?.querySelector('.de-pick')?.textContent
    const { rerender } = render(<DrawEditor {...base} drawing={{ kind: 'line', arrow: true, arrowStop: true, marker: '▼' }} onEnding={noop} onMarker={noop} />)
    expect(pick(C.ending)).toBe(C.endingArrowStop)
    expect(pick(C.lineStyle)).toBe(C.lineHalteliniDownShort)
    rerender(<DrawEditor {...base} drawing={{ kind: 'line', dashed: true }} onEnding={noop} onMarker={noop} />)
    expect(pick(C.ending)).toBe(C.endingNone)
    expect(pick(C.lineStyle)).toBe(C.lineDashed)
  })
})

// button sweep SHEETS.9 + SHEETS.2 (17.11.2026): every map card's foot is [Zentrieren · toggle · delete]
describe('the foot', () => {
  const foot = () => [...document.querySelectorAll('.ctx > .ctx-actions button')].map((b) => b.textContent)
  it('reads Zentrieren · Sperren · Entfernen, THE button, and «Zentrieren» centres', () => {
    const onCenter = vi.fn()
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} onToggleLock={noop} onCenter={onCenter} />)
    expect(foot()).toEqual([appConfig.copy.contextPanel.center, appConfig.copy.drawingEditor.lock, appConfig.copy.remove])
    expect([...document.querySelectorAll('.ctx > .ctx-actions button')].every((b) => b.classList.contains('ip-btn'))).toBe(true)
    fireEvent.click(screen.getAllByRole('button', { name: appConfig.copy.contextPanel.center })[0])
    expect(onCenter).toHaveBeenCalledTimes(1)
  })

  it('keeps only «Zentrieren» on a locked panel', () => {
    render(<DrawEditor {...base} readOnly drawing={{ kind: 'area' }} onToggleLock={noop} onCenter={noop} />)
    expect(foot()).toEqual([appConfig.copy.contextPanel.center])
  })
})

// UX pattern sweep 29.11.2026: every one-line typed field and every pick that can go back to none
// wears THE field ✕ while it holds a value (ClearableInput · Combo) – the Lage and the Plan alike
describe('the field ✕', () => {
  const D = appConfig.copy.drawingEditor
  const R = appConfig.copy.relay
  const xIn = (row: HTMLElement) => within(row).queryByRole('button', { name: appConfig.copy.clear })
  const rowOf = (el: HTMLElement) => el.closest('.de-row') as HTMLElement

  it('«Text» and «Marker» show it while they hold text; it empties «Text» as one commit', () => {
    const onLabel = vi.fn(), onLabelCommit = vi.fn(), onMarker = vi.fn()
    render(<DrawEditor {...base} drawing={{ kind: 'line', label: 'Zuleitung', marker: 'A' }} onLabel={onLabel} onLabelCommit={onLabelCommit} onMarker={onMarker} />)
    fireEvent.click(xIn(rowOf(screen.getByDisplayValue('Zuleitung')))!)
    expect(onLabel).toHaveBeenCalledWith('')
    expect(onLabelCommit).toHaveBeenCalledExactlyOnceWith('')
    fireEvent.click(xIn(rowOf(screen.getByDisplayValue('A')))!)
    expect(onMarker).toHaveBeenCalledWith('')
    cleanup()
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} />)
    expect(screen.queryByRole('button', { name: appConfig.copy.clear })).toBeNull()
  })

  it('«Auftrag» shows it and the ✕ clears the Abschnitt\'s Auftrag', () => {
    const onAuftrag = vi.fn()
    render(<DrawEditor {...base} drawing={{ kind: 'area', abschnittAuftrag: 'Halten' }} onAbschnittAuftrag={onAuftrag} />)
    fireEvent.click(xIn(rowOf(screen.getByPlaceholderText(D.abschnittAuftragPlaceholder)))!)
    expect(onAuftrag).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it('«Schlauch» once a Ø is picked: the ✕ in place of the ▾ takes it back to none', () => {
    const onHose = vi.fn()
    render(<DrawEditor {...base} drawing={{ kind: 'line', hose: '75' }} onHose={onHose} />)
    const row = rowOf(screen.getByRole('button', { name: `${D.hose}: ${R.hoseLabels['75']}` }))
    expect(row.querySelector('.combo-chev')).toBeNull()
    fireEvent.click(xIn(row)!)
    expect(onHose).toHaveBeenCalledExactlyOnceWith(undefined)
    cleanup()
    // none picked, or a Wassertransport (its calculation needs a Ø): the ▾ and no ✕
    for (const drawing of [{ kind: 'line' as const }, { kind: 'line' as const, hose: '75' as const, relay: {} }]) {
      render(<DrawEditor {...base} drawing={drawing} onHose={noop} />)
      const r = rowOf(screen.getByRole('button', { name: new RegExp(`^${D.hose}:`) }))
      expect(xIn(r)).toBeNull()
      expect(r.querySelector('.combo-chev')).toBeTruthy()
      cleanup()
    }
  })

  it('«Gehört zu Trupp» once a Trupp is set: the ✕ unlinks it', () => {
    const onTrupp = vi.fn()
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} onTrupp={onTrupp} trupps={[{ id: 't1', name: 'Meier Anna' }]} truppOnLine="Meier Anna" />)
    fireEvent.click(xIn(rowOf(screen.getByRole('button', { name: D.trupp })))!)
    expect(onTrupp).toHaveBeenCalledExactlyOnceWith(undefined)
    cleanup()
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} onTrupp={noop} trupps={[{ id: 't1', name: 'Meier Anna' }]} />)
    expect(xIn(rowOf(screen.getByRole('button', { name: D.trupp })))).toBeNull()
    cleanup()
    // the linked Trupp is out and no active one is left to pick: the row and its ✕ stay
    const unlink = vi.fn()
    render(<DrawEditor {...base} drawing={{ kind: 'line' }} onTrupp={unlink} trupps={[]} truppOnLine="Meier Anna" truppOnLineOut />)
    fireEvent.click(xIn(rowOf(screen.getByRole('button', { name: D.trupp })))!)
    expect(unlink).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it('a ✕ tapped while ANOTHER field has the focus does not keep it there – that field leaves (and commits) as on any tap', () => {
    render(<DrawEditor {...base} drawing={{ kind: 'line', label: 'Zuleitung', marker: 'A' }} onLabel={noop} onLabelCommit={noop} onMarker={noop} />)
    const label = screen.getByDisplayValue('Zuleitung')
    const markerX = xIn(rowOf(screen.getByDisplayValue('A')))!
    label.focus()
    expect(fireEvent.mouseDown(markerX)).toBe(true) // not prevented: the browser blurs «Text»
    // …while its own field keeps the focus through its own ✕
    const marker = screen.getByDisplayValue('A')
    marker.focus()
    expect(fireEvent.mouseDown(markerX)).toBe(false)
  })
})
