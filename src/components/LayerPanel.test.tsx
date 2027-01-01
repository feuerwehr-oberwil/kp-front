// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { LayerPanel, type WeatherLayerRow } from './LayerPanel'
import { liveValue } from '../lib/liveValue'
import type { LayerDef } from '../types'
import { appConfig } from '../config/appConfig'
import { isTwinLayerId, twinPlanImageLayerId, type TwinLayerRow } from '../lib/georefTwins'
import { __resetLayerData, loadLayerData } from '../lib/layerData'
import { fillTemplate, fmtFileSize } from '../lib/format'

afterEach(cleanup)

const noop = () => {}
const plan: LayerDef = { id: 'modul5', group: 'Pläne', label: 'Hydrantenplan', icon: 'layers', visible: true, opacity: 60 }
it('shows the cached Carto base and its credits in flight mode, then returns to the selected OSM base', () => {
  const bases: LayerDef[] = [
    { ...plan, base: true, id: 'base-carto', visible: false, tiles: ['https://a.basemaps.cartocdn.com/voyager/{z}/{x}/{y}.png'], label: 'Carto', attribution: '© Carto' },
    { ...plan, base: true, id: 'base-osm', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], label: 'OSM', attribution: '© OSM' },
  ]
  const onToggle = vi.fn()
  const link = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  try {
    render(<LayerPanel layers={bases} onToggle={onToggle} onOpacity={noop} />)
    expect(screen.getByRole('radio', { checked: true }).textContent).toContain('Carto')
    expect(screen.getByText(/© Carto/)).toBeTruthy()
    expect(screen.getByRole('radio', { checked: false }).textContent).toContain(appConfig.copy.offline.onlineOnly)
    link.mockReturnValue(true)
    fireEvent(window, new Event('online'))
    expect(screen.getByRole('radio', { checked: true }).textContent).toBe('OSM')
    expect(onToggle).not.toHaveBeenCalled()
  } finally { link.mockRestore() }
})

const twin: TwinLayerRow = {
  id: twinPlanImageLayerId('p1'), group: 'Pläne', label: 'Objektplan A – Blatt',
  icon: 'layers', visible: true, opacity: 55,
}

// The Deckkraft control is the app's own slider (components/Slider), not a native
// <input type="range"> — and the rows it serves are of two kinds that persist in different
// places: a real `LayerDef` in the workspace, and a Georeferenz twin in the device preferences
// (georefTwins · isTwinLayerId → twinLayerOpacity). One control, one `onOpacity(id, …)`, so the
// twin ids have to survive the row unchanged.
describe('LayerPanel · Deckkraft', () => {
  const sliders = () => screen.getAllByRole('slider')

  it('is the app\'s own control, and states the value it carries', () => {
    render(<LayerPanel layers={[plan]} onToggle={noop} onOpacity={noop} />)
    expect(document.querySelector('input[type="range"]')).toBeNull()
    const s = sliders()[0]
    expect(s.getAttribute('aria-valuenow')).toBe('60')
    expect(s.getAttribute('aria-valuetext')).toBe('60 %')
    // …and it says WHICH layer, so «Deckkraft» alone is never the whole announcement
    expect(s.getAttribute('aria-label')).toBe(`${plan.label} – ${appConfig.copy.layerPanel.opacity}`)
  })

  it('reports the twin row under its OWN id, not a LayerDef one', () => {
    const onOpacity = vi.fn()
    render(<LayerPanel layers={[plan]} twins={[twin]} onToggle={noop} onOpacity={onOpacity} />)
    const [planSlider, twinSlider] = sliders()
    fireEvent.keyDown(planSlider, { key: 'ArrowRight' })
    expect(onOpacity).toHaveBeenLastCalledWith(plan.id, 61)
    fireEvent.keyDown(twinSlider, { key: 'ArrowLeft' })
    const [id, v] = onOpacity.mock.calls[1]
    expect(isTwinLayerId(id)).toBe(true)
    expect([id, v]).toEqual([twin.id, 54])
  })

  // …and the read-out beside it is NOT a bare <span>. `.opacity span` matched every span inside
  // the slider too — and beat `.uslider-thumb` on specificity, so its 34px width painted the
  // 18px round thumb as an ellipse. The class is what keeps the row's styling off the control.
  it('names its read-out, so the row cannot style the slider', () => {
    const { container } = render(<LayerPanel layers={[plan]} onToggle={noop} onOpacity={noop} />)
    const row = container.querySelector('.opacity')!
    expect(row.querySelector('.opacity-v')?.textContent).toBe('60%')
    expect(Array.from(row.children).filter((c) => c.tagName === 'SPAN' && !c.className)).toHaveLength(0)
  })

  it('has no row where there is nothing to make transparent', () => {
    // a mirrored SYMBOL layer is shown or it is not — it carries no `opacity` (georefTwins)
    render(<LayerPanel layers={[{ ...plan, opacity: undefined }]} twins={[{ ...twin, opacity: undefined }]} onToggle={noop} onOpacity={noop} />)
    expect(screen.queryAllByRole('slider')).toHaveLength(0)
  })

  it('hides it again with the layer — a transparency you cannot see is not a question', () => {
    render(<LayerPanel layers={[{ ...plan, visible: false }]} onToggle={noop} onOpacity={noop} />)
    expect(screen.queryAllByRole('slider')).toHaveLength(0)
  })
})

// The quick-taps (field ask 07.09.): one gesture over the whole panel. All three or none —
// the Plan-surface panel passes none, so its lent-twin rows keep their own drawer.
describe('LayerPanel · quick-taps', () => {
  it('renders the three actions when wired, and fires each', () => {
    const onShowAll = vi.fn(); const onHideAll = vi.fn(); const onReset = vi.fn()
    render(<LayerPanel layers={[plan]} onToggle={noop} onOpacity={noop}
      onShowAll={onShowAll} onHideAll={onHideAll} onReset={onReset} />)
    const C = appConfig.copy.layerPanel
    fireEvent.click(screen.getByText(C.showAll))
    fireEvent.click(screen.getByText(C.hideAll))
    fireEvent.click(screen.getByText(C.reset))
    expect(onShowAll).toHaveBeenCalledTimes(1)
    expect(onHideAll).toHaveBeenCalledTimes(1)
    expect(onReset).toHaveBeenCalledTimes(1)
  })

  // 05.10.2026 (owner): «ebenen should have an indication when using standard or all on / off»
  it.each([['standard', 'reset'], ['all', 'showAll'], ['none', 'hideAll']] as const)('draws «%s» as the selected quick-tap', (preset, key) => {
    render(<LayerPanel layers={[plan]} onToggle={noop} onOpacity={noop}
      onShowAll={noop} onHideAll={noop} onReset={noop} preset={preset} />)
    const C = appConfig.copy.layerPanel
    for (const k of ['showAll', 'hideAll', 'reset'] as const) {
      expect(screen.getByText(C[k]).getAttribute('aria-pressed')).toBe(String(k === key))
    }
  })

  it('selects none of them for a hand-switched set', () => {
    const { container } = render(<LayerPanel layers={[plan]} onToggle={noop} onOpacity={noop}
      onShowAll={noop} onHideAll={noop} onReset={noop} preset="custom" />)
    expect(container.querySelectorAll('.lc-quick [aria-pressed="true"]')).toHaveLength(0)
  })

  it('renders no quick row when the surface offers none (the Plan panel)', () => {
    const { container } = render(<LayerPanel layers={[plan]} onToggle={noop} onOpacity={noop} />)
    expect(container.querySelector('.lc-quick')).toBeNull()
  })
})

// On a phone the map's own ⓘ is hidden (15-mobile.css · .app .maplibregl-ctrl-attrib), so the
// panel's foot is the one place the tile providers are credited – for what is actually ON the
// map, each provider once.
describe('LayerPanel · Kartenquellen', () => {
  const carto: LayerDef = { id: 'base-carto', group: 'Basis', label: 'Carto', icon: 'map', base: true, visible: true, opacity: 100, attribution: '© CARTO, © OpenStreetMap-Mitwirkende' }
  const osm: LayerDef = { id: 'base-osm', group: 'Basis', label: 'OpenStreetMap', icon: 'map', base: true, visible: false, opacity: 100, attribution: '© OpenStreetMap-Mitwirkende' }
  const topo: LayerDef = { id: 'hydr', group: 'Wasser', label: 'Hydranten', icon: 'layers', visible: true, attribution: '© OpenStreetMap-Mitwirkende, © swisstopo' }
  const credits = () => document.querySelector('.lc-credits')?.textContent

  it('names every visible layer\'s provider once', () => {
    render(<LayerPanel layers={[carto, osm, topo]} onToggle={noop} onOpacity={noop} />)
    // the © is glued to its name with a no-break space, so a line never ends on a bare «©»
    expect(credits()).toBe('©\u00a0CARTO, ©\u00a0OpenStreetMap-Mitwirkende, ©\u00a0swisstopo')
  })

  it('leaves out what is hidden, and the line itself when nothing is credited', () => {
    render(<LayerPanel layers={[{ ...carto, visible: false }, plan]} onToggle={noop} onOpacity={noop} />)
    expect(document.querySelector('.lc-credits')).toBeNull()
  })
})

// On a phone Ebenen is a slide-up bottom sheet (29.09.2026, owner: «ebenen, search, etc. should be
// a slide-up rather than a modal»): the grab bar, and a push down on its head closes it — the same
// measured gesture every phone sheet has (lib/overlays · swipeDismiss), so it never exists where
// the card is not on the bottom edge (the tablet's side card).
describe('LayerPanel · phone sheet', () => {
  const VH = window.visualViewport?.height ?? window.innerHeight
  const place = (el: HTMLElement, bottom: number) => {
    el.getBoundingClientRect = () => ({ top: 300, bottom, left: 0, right: 390, width: 390, height: bottom - 300, x: 0, y: 300, toJSON: () => ({}) }) as DOMRect
  }
  // jsdom has no PointerEvent: build the touch by hand (as swipeDismiss.test does)
  const touch = (el: Element, type: string, clientY: number) => {
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 100, clientY })
    Object.defineProperty(ev, 'pointerType', { value: 'touch' })
    Object.defineProperty(ev, 'pointerId', { value: 1 })
    fireEvent(el, ev)
  }
  const pull = (from: Element) => { touch(from, 'pointerdown', 400); touch(from, 'pointermove', 540); touch(from, 'pointerup', 540) }

  it('wears the grab bar and a head without the glyph — the title alone', () => {
    render(<LayerPanel layers={[plan]} onToggle={noop} onOpacity={noop} onClose={noop} />)
    expect(document.querySelector('.layers-card > .ui-sheet-grab')).toBeTruthy()
    const head = document.querySelector('.lc-title') as HTMLElement
    expect(head.querySelector('.i:not(.ip-x .i)')).toBeNull()
    expect(head.textContent).toBe(appConfig.copy.panels.layers)
  })

  it('closes on a push down its head while it stands on the bottom edge', () => {
    const onClose = vi.fn()
    render(<LayerPanel layers={[plan]} onToggle={noop} onOpacity={noop} onClose={onClose} />)
    vi.useFakeTimers()
    place(document.querySelector('.layers-card') as HTMLElement, VH)
    pull(document.querySelector('.lc-title') as HTMLElement)
    // it slides down off the edge first (swipeDismiss · slideOut), then closes
    vi.advanceTimersByTime(400)
    vi.useRealTimers()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('…and not as the tablet\'s side card, off the bottom edge', () => {
    const onClose = vi.fn()
    render(<LayerPanel layers={[plan]} onToggle={noop} onOpacity={noop} onClose={onClose} />)
    place(document.querySelector('.layers-card') as HTMLElement, VH - 200)
    pull(document.querySelector('.lc-title') as HTMLElement)
    expect(onClose).not.toHaveBeenCalled()
  })
})

// «Karte & Objekte» puts its «Station» group first after the base map (owner, review rounds 4 + 5):
// under the quick-taps and «Grundkarte», above every deployment group. Without `leadTwinGroups`
// the twins stay last.
describe('LayerPanel · leadTwinGroups', () => {
  const base: LayerDef = { id: 'base-osm', group: 'Grundkarte', label: 'OSM', icon: 'map', visible: true, base: true }
  const water: LayerDef = { id: 'hydranten', group: 'Wasser', label: 'Hydranten', icon: 'layers', visible: true }
  const station: TwinLayerRow = { id: 'karte:objekte', group: 'Station', label: 'Objekte', icon: 'footprint', visible: true }
  const plans: TwinLayerRow = { id: 'karte:objektplan', group: 'Pläne', label: 'Modul 1', icon: 'doc', visible: false }
  const heads = () => [...document.querySelectorAll('.lgroup')].map((el) => el.textContent)
  const all = { onShowAll: noop, onHideAll: noop, onReset: noop }

  it('draws the named group right under the base map, the other twins where they were', () => {
    render(<LayerPanel layers={[base, water]} twins={[station, plans]} leadTwinGroups={['Station']} onToggle={noop} onOpacity={noop} {...all} />)
    expect(heads()).toEqual([appConfig.copy.baseMap, 'Station', 'Wasser', 'Pläne'])
    // the quick-taps stay above everything
    const quick = document.querySelector('.lc-quick')!
    const first = document.querySelector('.lgroup')!
    expect(quick.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps the old order without it (the Einsatz)', () => {
    render(<LayerPanel layers={[base, water]} twins={[station, plans]} onToggle={noop} onOpacity={noop} />)
    expect(heads()).toEqual([appConfig.copy.baseMap, 'Wasser', 'Station', 'Pläne'])
  })
})

// The Einsatz sets its «Station» group («Unterirdische Bauten») right after the plans (owner,
// review round 6: «move unterirdische bauten below pläne in the emergency version»).
describe('LayerPanel · groupsAfterTwins', () => {
  const lage: LayerDef = { id: 'lage', group: 'Inhalte', label: 'Taktische Zeichen', icon: 'layers', visible: true }
  const water: LayerDef = { id: 'hydranten', group: 'Wasser', label: 'Hydranten', icon: 'layers', visible: true }
  const under: LayerDef = { id: 'unterirdisch', group: 'Station', label: 'Unterirdische Bauten', icon: 'footprint', visible: true }
  const plans: TwinLayerRow = { id: 'twin:p1', group: 'Pläne', label: 'Modul 1', icon: 'doc', visible: false }
  const heads = () => [...document.querySelectorAll('.lgroup')].map((el) => el.textContent)

  it('draws the named group right under the anchored plans', () => {
    render(<LayerPanel layers={[lage, water, under]} twins={[plans]} twinsAfterGroup="Inhalte" groupsAfterTwins={['Station']} onToggle={noop} onOpacity={noop} />)
    expect(heads()).toEqual(['Inhalte', 'Pläne', 'Station', 'Wasser'])
  })

  it('leaves it in place when there are no plans', () => {
    render(<LayerPanel layers={[lage, water, under]} twinsAfterGroup="Inhalte" groupsAfterTwins={['Station']} onToggle={noop} onOpacity={noop} />)
    expect(heads()).toEqual(['Inhalte', 'Wasser', 'Station'])
  })
})

/* A GeoJSON Ebene («Leitungen») downloads megabytes before it can draw anything. Its row says so
 * itself — the app's own loader in the icon slot, the figures and the bar inline in the row —
 * and stays a button while it loads (owner, review round 7, mock A). */
describe('LayerPanel · an Ebene that is still loading', () => {
  const pipes: LayerDef = { id: 'leitungen', group: 'Wasser', label: 'Leitungen', icon: 'layers', visible: true, geojson: '/data/leitungen.geojson' }
  const L = appConfig.copy.layerPanel

  let release: (() => void) | null = null
  afterEach(() => { release?.(); release = null; __resetLayerData(); vi.unstubAllGlobals() })

  /** a response that delivers one chunk and then hangs, so the row stands in «loading» */
  const hanging = (first: number, total: number) => {
    const body = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new Uint8Array(first)); release = () => c.close() },
    })
    return new Response(body, { status: 200, headers: { 'Content-Length': String(total) } })
  }

  it('shows the snail, the bytes so far and a determinate bar — and still toggles', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => hanging(512, 2048)))
    const onToggle = vi.fn()
    loadLayerData(pipes.id, pipes.geojson!)
    render(<LayerPanel layers={[pipes]} onToggle={onToggle} onOpacity={noop} />)
    const note = await screen.findByText(fillTemplate(L.loadingOf, { done: fmtFileSize(512), total: fmtFileSize(2048) }))
    expect(note.tagName).toBe('SMALL')
    // the app's own loader (components/ShellLoader), in the row's icon slot — not a generic
    // spinner beside it, and not the boot mascot, whose chunk cold start would have to preload
    expect(document.querySelector('.lrow .ic-loading svg')).toBeTruthy()
    // the bar is INSIDE the row's name column, and it is determinate
    const bar = document.querySelector<HTMLElement>('.lrow .name .lload-bar > i')
    expect(bar?.style.width).toBe('25%')
    // …and the row has not stopped being a switch while it loads
    fireEvent.click(screen.getByRole('button', { name: new RegExp(pipes.label) }))
    expect(onToggle).toHaveBeenCalledWith(pipes.id)
  })

  it('an empty file says so instead of looking like it is still loading', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ type: 'FeatureCollection', features: [] }), { status: 200 })))
    loadLayerData(pipes.id, pipes.geojson!)
    render(<LayerPanel layers={[pipes]} onToggle={noop} onOpacity={noop} />)
    expect(await screen.findByText(L.loadEmpty)).toBeTruthy()
    expect(document.querySelector('.lrow .ic-loading')).toBeNull()
  })
})

// «Standard» keeps a layer on when the Einsatz's category auto-activates it (the station config's
// `autoActivate`) – round 14.11.2026 #11: the owner saw the Abwasser layers survive «Standard» in
// an Elementarereignis and nothing said why. The row says it now; any other row stays one line.
describe('LayerPanel · why «Standard» switches a row on', () => {
  const abwasser: LayerDef = { id: 'lk-abwasser-regen', group: 'Leitungen', label: 'Abwasser Regen', icon: 'layers', visible: true, autoActivate: ['Elementarereignis'] }
  const hydrant: LayerDef = { id: 'lk-hydrant', group: 'Leitungen', label: 'Hydranten', icon: 'layers', visible: false, autoActivate: ['Brandbekämpfung'] }
  const why = fillTemplate(appConfig.copy.layerPanel.standardFor, { kategorie: 'Elementarereignis' })

  it('names the category on the rows it switches on, and only there', () => {
    render(<LayerPanel layers={[abwasser, hydrant]} onToggle={noop} onOpacity={noop} category="Elementarereignis" />)
    expect(screen.getAllByText(why)).toHaveLength(1)
    expect(screen.getByRole('button', { name: new RegExp(`^${abwasser.label} – .* – ${why}$`) })).toBeTruthy()
  })

  it('says nothing without a category (the Karte home)', () => {
    render(<LayerPanel layers={[abwasser]} onToggle={noop} onOpacity={noop} />)
    expect(screen.queryByText(why)).toBeNull()
  })
})

// review of #902: the radar's transparency is remembered at a gesture's end – Escape closing Ebenen
// under the finger, or the page left mid-drag, ended no gesture: the map showed the new value, the
// next Einsatz opened with the old one.
describe('LayerPanel · the radar transparency', () => {
  const radarRow = (saveOpacity: () => void): WeatherLayerRow => ({
    id: 'wx-radar', group: 'Wetter', label: 'Niederschlag (Radar)', icon: 'wx-rain', visible: true,
    attribution: '', legend: [], opacity: liveValue(75), saveOpacity,
  })

  it('is remembered when the panel goes mid-drag', () => {
    const save = vi.fn()
    const { unmount } = render(<LayerPanel layers={[]} onToggle={noop} onOpacity={noop} weather={radarRow(save)} />)
    expect(save).not.toHaveBeenCalled()
    unmount()
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('is remembered when the page is left mid-drag', () => {
    const save = vi.fn()
    render(<LayerPanel layers={[]} onToggle={noop} onOpacity={noop} weather={radarRow(save)} />)
    window.dispatchEvent(new Event('pagehide'))
    expect(save).toHaveBeenCalledTimes(1)
  })
})

it('says what the device has of a layer, and on a base tile only that it is missing', () => {
  const W = appConfig.copy.layerPanel.rowState
  const bases: LayerDef[] = ['base-a', 'base-b'].map((id) => ({ ...plan, id, label: id, base: true, visible: id === 'base-a' }))
  render(<LayerPanel layers={[...bases, plan]} onToggle={noop} onOpacity={noop} states={new Map([['base-a', 'held'], ['base-b', 'missing'], [plan.id, 'held']])} />)
  expect(screen.getAllByRole('radio').map((b) => b.textContent)).toEqual(['base-a', `base-b${W.missing}`])
  expect(screen.getByRole('button', { name: new RegExp(`^${plan.label}.*${W.held}$`) })).toBeTruthy()
})

it('still says «fehlt» beside the note of a load that failed', async () => {
  __resetLayerData()
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
  const layer: LayerDef = { ...plan, geojson: '/api/reference/geo:modul5' }
  render(<LayerPanel layers={[layer]} onToggle={noop} onOpacity={noop} states={new Map([[layer.id, 'missing']])} />)
  loadLayerData(layer.id, layer.geojson!)
  await screen.findByText(appConfig.copy.layerPanel.loadFailed)
  expect(screen.getByText(appConfig.copy.layerPanel.rowState.missing)).toBeTruthy()
  vi.unstubAllGlobals()
  __resetLayerData()
})
