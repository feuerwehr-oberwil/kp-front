// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import type { WorkspaceMode } from './types'
import type { ComponentProps } from 'react'
import { MapStage, type MapStageProps } from './MapStage'
import { useMapActions, type UseMapActionsInputs } from './useMapActions'
import type { MapView } from '../components/MapView'
import type { TacticalObject } from '../lib/tacticalObjects'
import type { Entity } from '../types'
import { clearLiveGeometry, liveGeometry } from '../lib/liveGeometry'

// MapView is the one child that matters here: the test reads the handlers MapStage hands it.
const seen = vi.hoisted(() => ({ props: null as Record<string, unknown> | null, renders: 0 }))
vi.mock('../components/MapView', () => ({ MapView: (p: Record<string, unknown>) => { seen.props = p; seen.renders++; return null } }))
vi.mock('../lib/ui', () => ({ toast: vi.fn(), confirmDialog: vi.fn(async () => true), undoToast: vi.fn() }))
import { toast, undoToast } from '../lib/ui'

/** Any input not named stands in as an inert, endlessly nestable stub. */
const inert = (): unknown => new Proxy(() => undefined, {
  get: (_, k) => (k === 'then' || typeof k === 'symbol' ? undefined : inert()),
  apply: () => undefined,
})
const withInert = <T,>(given: Partial<T>): T => new Proxy(given, {
  get: (t, k) => (k in t ? t[k as keyof typeof t] : inert()),
}) as T
/** …and one that hands out the SAME stub for a name every time it is read – a workspace whose
 *  inputs did not change between two commits */
const steadyInert = (): unknown => {
  const kids = new Map<PropertyKey, unknown>()
  return new Proxy(() => undefined, {
    get: (_, k) => {
      if (k === 'then' || typeof k === 'symbol') return undefined
      if (!kids.has(k)) kids.set(k, steadyInert())
      return kids.get(k)
    },
    apply: () => undefined,
  })
}
const withSteadyInert = <T,>(given: Partial<T>): T => {
  const stubs = steadyInert() as Record<PropertyKey, unknown>
  return new Proxy(given, { get: (t, k) => (k in t ? t[k as keyof typeof t] : stubs[k]) }) as T
}

const host: Entity = { id: 'v1', kind: 'vehicle', layer: 'l', coord: [7.5, 47.5], label: 'TLF' } as Entity
const marker: Entity = { id: 'm1', kind: 'team', layer: 'l', coord: [7.5, 47.5], label: 'Trupp 1', dockedTo: 'v1' }

// The pill's «Lösen» on a docked Trupp marker lets go the way the Trupp panel's «Lösen» does
// (useMapActions · undockTeam): one row, one Karte write (its ↶ step docks it back) – no toast,
// owner pick 28 (17.11.2026).
describe('MapStage — the marker pill\'s «Lösen»', () => {
  afterEach(() => { vi.clearAllMocks(); seen.props = null })

  it('lets go with one write and one row, and raises no toast', () => {
    const patchEntity = vi.fn()
    const log = vi.fn()
    const doc = { entities: [host, marker], drawings: [] }
    const objectsRef = { current: [{ entity: host }, { entity: marker }] as unknown as TacticalObject[] }
    function Stage() {
      const mapActions = useMapActions(withInert<UseMapActionsInputs>({
        doc: doc as unknown as UseMapActionsInputs['doc'], entities: doc.entities, drawings: [], patchEntity, log, objectsRef,
        tacticalLocked: false, liveIds: new Set(), planDocs: [], trupps: [], objects: [], mode: 'map', selectedDrawIds: [], selectedEntityIds: [],
      }))
      // called, not mounted: JSX would copy only the named props; its hooks run as Stage's
      return MapStage(withInert<MapStageProps>({
        sym: { ready: true } as MapStageProps['sym'], guarded: (_s, node) => <>{node}</>,
        tacticalLocked: false, store: { doc } as unknown as MapStageProps['store'], patchEntity, mapActions, trails: [],
      }))
    }
    render(<Stage />)
    const onTeamUndock = (seen.props as ComponentProps<typeof MapView> | null)?.onTeamUndock
    act(() => { onTeamUndock?.('m1') })
    expect(patchEntity).toHaveBeenCalledTimes(1)
    expect(patchEntity).toHaveBeenCalledWith('m1', { dockedTo: undefined })
    expect(log).toHaveBeenCalledTimes(1)
    expect(undoToast).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
  })
})

// The Karte renders only where its output is seen or used (FreezableMapView): its own surface, a
// georef split, a plan whose twins take its caption decisions. A frozen one renders no new props;
// the first commit that needs it again does.
describe('MapStage — the frozen map', () => {
  it('renders on the Karte and behind a plan with twins; sits out every other commit', () => {
    // the workspace's ref is one object for its life – a new ref would render a memo anyway
    const mapRef = { current: null }
    function Stage({ mode, planTwins }: { mode: WorkspaceMode; planTwins: boolean; n: number }) {
      return MapStage(withInert<MapStageProps>({
        sym: { ready: true } as MapStageProps['sym'], guarded: (_s, node) => <>{node}</>,
        store: { doc: { entities: [], drawings: [] } } as unknown as MapStageProps['store'], trails: [], mode, planTwins, mapRef,
      }))
    }
    seen.renders = 0
    const r = render(<Stage mode="map" planTwins={false} n={0} />)
    r.rerender(<Stage mode="map" planTwins={false} n={1} />)
    expect(seen.renders).toBe(2)
    // the commit that freezes it still renders: the map sees what the switch put down (an armed
    // tool, Messen) and ends a node hold on it (UX sweep 29.11.2026 #10, lib/nodeHold · scope)
    r.rerender(<Stage mode="atemschutz" planTwins={false} n={2} />)
    expect(seen.renders).toBe(3)
    expect(seen.props?.offScreen).toBe(true) // …and learns it is covered, armed tool or not
    r.rerender(<Stage mode="atemschutz" planTwins={false} n={3} />)
    r.rerender(<Stage mode="plans" planTwins={false} n={4} />)
    expect(seen.renders).toBe(3)
    r.rerender(<Stage mode="plans" planTwins n={5} />)
    // rendering for the twins, but hidden behind the plan: still off screen (a hold ends)
    expect(seen.props?.offScreen).toBe(true)
    r.rerender(<Stage mode="plans" planTwins n={6} />)
    expect(seen.renders).toBe(5)
    r.rerender(<Stage mode="map" planTwins={false} n={7} />)
    expect(seen.renders).toBe(6)
    expect(seen.props?.offScreen).toBe(false)
  })
})

// The visible Karte renders for what it shows, not for every workspace commit (FreezableMapView ·
// lib/steadyProps): the ~45 closures MapStage writes per render reach MapView as steady wrappers.
describe('MapStage — the live map', () => {
  const mapRef = { current: null }
  const stage = (tacticalLocked: boolean) => withSteadyInert<MapStageProps>({
    sym: { ready: true } as MapStageProps['sym'], guarded: (_s, node) => <>{node}</>,
    store: { doc: { entities: [], drawings: [] } } as unknown as MapStageProps['store'], trails: [], mode: 'map', planTwins: false, mapRef, tacticalLocked,
  })

  it('a commit that changes nothing on it renders nothing; a handler that comes or goes does', () => {
    const open = stage(false), locked = stage(true)
    function Stage({ props }: { props: MapStageProps; n: number }) { return MapStage(props) }
    seen.renders = 0
    const r = render(<Stage props={open} n={0} />)
    r.rerender(<Stage props={open} n={1} />)
    r.rerender(<Stage props={open} n={2} />)
    expect(seen.renders).toBe(1)
    // the lock takes the writers away (`onNoteEdit` and the rest turn undefined): the map must hear it
    r.rerender(<Stage props={locked} n={3} />)
    expect(seen.renders).toBe(2)
    expect((seen.props as ComponentProps<typeof MapView> | null)?.onNoteEdit).toBeUndefined()
  })

  it('a steady handler calls the latest one', () => {
    const setNotePanelId = vi.fn()
    const props = withSteadyInert<MapStageProps>({
      sym: { ready: true } as MapStageProps['sym'], guarded: (_s, node) => <>{node}</>,
      store: { doc: { entities: [], drawings: [] } } as unknown as MapStageProps['store'], trails: [], mode: 'map', planTwins: false, mapRef, tacticalLocked: false,
      setNotePanelId,
    })
    function Stage() { return MapStage(props) }
    render(<Stage />)
    act(() => { (seen.props as ComponentProps<typeof MapView> | null)?.onNotePanel?.('n1') })
    expect(setNotePanelId).toHaveBeenCalledWith('n1')
  })
})

// A Form's turn / size writes the store ONCE, on release (lib/liveGeometry, KP phone 29.11.2026):
// the moves are only shown, and the release – which carries no patch (MapMarkers · shapeUp) –
// writes the last one onto the document as it is then.
describe('MapStage — a Form transform writes once', () => {
  afterEach(() => { clearLiveGeometry() })

  it('40 moves are shown; ONE store write and ONE undo step on release', () => {
    const shape = { id: 's1', kind: 'shape', layer: 'l', coord: [7.5, 47.5], rotation: 0, label: 'Rechteck' } as Entity
    let doc = { entities: [shape, { ...host }], drawings: [] }
    const setDocRaw = vi.fn((u: (d: typeof doc) => typeof doc) => { doc = u(doc) })
    const beginDrag = vi.fn(), endDrag = vi.fn()
    function Stage() {
      return MapStage(withInert<MapStageProps>({
        sym: { ready: true } as MapStageProps['sym'], guarded: (_s, node) => <>{node}</>, tacticalLocked: false, trails: [],
        store: { doc, setDocRaw, beginDrag, endDrag } as unknown as MapStageProps['store'],
      }))
    }
    render(<Stage />)
    const onShapeTransform = (seen.props as ComponentProps<typeof MapView> | null)?.onShapeTransform
    act(() => { onShapeTransform?.('s1', {}, 'start') })
    for (let k = 1; k <= 40; k++) act(() => { onShapeTransform?.('s1', { rotation: k, sizeM: 10 + k }, 'move') })
    expect(setDocRaw).not.toHaveBeenCalled()
    expect(liveGeometry()?.entities?.s1).toEqual({ rotation: 40, sizeM: 50 })
    // another device renames the TLF meanwhile – the release must not take it back
    doc = { ...doc, entities: doc.entities.map((e) => (e.id === 'v1' ? { ...e, label: 'TLF 2' } : e)) }
    act(() => { onShapeTransform?.('s1', {}, 'end') })
    expect(setDocRaw).toHaveBeenCalledTimes(1)
    expect(beginDrag).toHaveBeenCalledTimes(1)
    expect(endDrag).toHaveBeenCalledTimes(1)
    expect(doc.entities.find((e) => e.id === 's1')).toMatchObject({ rotation: 40, sizeM: 50 })
    expect(doc.entities.find((e) => e.id === 'v1')?.label).toBe('TLF 2')
    expect(liveGeometry()).toBeNull()
  })
})
