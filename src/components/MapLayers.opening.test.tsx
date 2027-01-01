// @vitest-environment jsdom
/**
 * The base map: its tiles stand at once, and under the opening cover the map is born with the raster
 * MapLayers draws – the same one, or react-map-gl would leave a wrong base standing.
 */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import type { RasterLayerSpecification, StyleSpecification } from 'maplibre-gl'
import type { LayerDef } from '../types'

const drawn = vi.hoisted(() => ({ sources: new Map<string, Record<string, unknown>>(), layers: new Map<string, Record<string, unknown>>() }))
/** a map whose style has not loaded yet, unless `styled` */
const fake = vi.hoisted(() => {
  const listeners = new Map<string, Set<() => void>>()
  const at = (type: string) => listeners.get(type) ?? listeners.set(type, new Set()).get(type)!
  const map = {
    styled: false,
    /** what was set on a layer after the map had it: `<layer> <property>` → value */
    set: {} as Record<string, unknown>,
    getStyle: () => (map.styled ? {} : undefined),
    setLayoutProperty: (id: string, key: string, value: unknown) => { map.set[`${id} ${key}`] = value },
    setPaintProperty: (id: string, key: string, value: unknown) => { map.set[`${id} ${key}`] = value },
    once: (type: string, fn: () => void) => { at(type).add(fn) },
    off: (type: string, fn: () => void) => { at(type).delete(fn) },
    fire: (type: string) => { for (const fn of [...at(type)]) { at(type).delete(fn); fn() } },
    reset: () => { listeners.clear(); map.styled = false; map.set = {} },
  }
  return map
})
vi.mock('react-map-gl/maplibre', () => ({
  Source: ({ id, children, ...props }: { id: string; children?: ReactNode }) => { drawn.sources.set(id, props); return <>{children}</> },
  Layer: ({ id, ...props }: { id: string }) => { drawn.layers.set(id, props); return null },
  useMap: () => ({ current: { getMap: () => fake } }),
}))

import { MapLayers } from './MapLayers'
import { baseRasters, firstMapStyle } from '../lib/baseRasters'

const base = (over: Partial<LayerDef>): LayerDef => ({ id: 'base-x', group: 'Basiskarte', label: 'Karte', icon: 'map', base: true, visible: true, tiles: ['https://tiles.test/{z}/{x}/{y}.png'], ...over })
const OVERLAY: LayerDef = { id: 'wms', group: 'Leitungen', label: 'Kataster', icon: 'layers', visible: true, tiles: ['https://tiles.test/o/{z}/{x}/{y}.png'] }
const show = (layers: LayerDef[], props: { bornStyle?: StyleSpecification } = {}) =>
  render(<MapLayers layers={layers} preparedOverlays={[]} isVisible={() => true} mapReady {...props} />)
const fade = (id: string) => (drawn.layers.get(id)?.paint as Record<string, unknown> | undefined)?.['raster-fade-duration']
const goNight = () => { document.documentElement.dataset.theme = 'night' }
const goOffline = () => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)

beforeEach(() => { drawn.sources.clear(); drawn.layers.clear(); fake.reset(); delete document.documentElement.dataset.theme })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

describe('the tile fade', () => {
  // a fade makes MapLibre keep and draw the tiles of the zooms beside the current one, with every move
  it('is off for the base, and never set on an overlay (setting it would switch it on)', () => {
    show([base({}), OVERLAY])
    expect(fade('l-base-x')).toBe(0)
    expect(drawn.layers.get('l-wms')?.paint).not.toHaveProperty('raster-fade-duration')
  })
})

describe('the style a covered map is born with', () => {
  const look = (over: { night?: boolean; online?: boolean } = {}) => ({ isVisible: () => true, online: true, night: false, ...over })
  it.each<[string, LayerDef, { night?: boolean; online?: boolean }, string]>([
    ['by day', base({ maxzoom: 19, attribution: '© Test' }), {}, 'base-x'],
    ['at night, dimmed', base({ opacity: 80 }), { night: true }, 'base-x'],
    ['at night, the dark variant', base({ nightTiles: ['https://tiles.test/n/{z}/{x}/{y}.png'] }), { night: true }, 'base-x-night'],
    ['a dark base', base({ dark: true }), {}, 'base-x'],
    ['offline', base({ id: 'base-carto', tiles: ['https://basemaps.cartocdn.com/{z}/{x}/{y}.png'] }), { online: false }, 'base-carto-offline'],
  ])('is the raster MapLayers draws – %s', (_, layer, over, id) => {
    if (over.night) goNight()
    if (over.online === false) goOffline()
    const style = firstMapStyle([layer], look(over))
    show([layer], { bornStyle: style })

    expect(Object.keys(style.sources)).toEqual([`s-${id}`])
    const { id: layerId, source, ...rest } = style.layers[0] as RasterLayerSpecification
    expect([layerId, source]).toEqual([`l-${id}`, `s-${id}`])
    expect(drawn.layers.get(`l-${id}`)).toEqual(rest)
    // toEqual: an absent key and one that is `undefined` are the same to MapLibre
    expect(drawn.sources.get(`s-${id}`)).toEqual(style.sources[`s-${id}`])
    // …and it stays that: nothing changed before the style stood
    fake.styled = true; fake.fire('style.load')
    expect(fake.set).toEqual({ [`${layerId} visibility`]: 'visible', ...Object.fromEntries(Object.entries(rest.paint ?? {}).map(([key, value]) => [`${layerId} ${key}`, value])) })
  })

  // never taken out of the map: added again it would lie over the overlays
  it('is hidden before its first tile when the theme flipped meanwhile to the dark variant', () => {
    const layer = base({ nightTiles: ['https://tiles.test/n/{z}/{x}/{y}.png'] })
    const style = firstMapStyle([layer], look())
    goNight()
    show([layer], { bornStyle: style })
    fake.styled = true; fake.fire('style.load')
    expect(fake.set['l-base-x visibility']).toBe('none')
  })

  it.each([['night', false], ['day', true]])('is painted for the %s that came meanwhile, also on a map styled before its children', (_, bornAtNight) => {
    const style = firstMapStyle([base({})], look({ night: bornAtNight }))
    if (!bornAtNight) goNight()
    fake.styled = true
    show([base({})], { bornStyle: style })
    expect(fake.set).toMatchObject({ 'l-base-x visibility': 'visible', 'l-base-x raster-opacity': 1, 'l-base-x raster-brightness-max': bornAtNight ? undefined : 0.6 })
    expect(Object.keys(fake.set)).toContain('l-base-x raster-brightness-max')
  })

  it('is hidden when the link goes between its style and the first render of the layers', () => {
    const layer = base({ id: 'base-carto', tiles: ['https://basemaps.cartocdn.com/{z}/{x}/{y}.png'] })
    const style = firstMapStyle([layer], look())
    show([layer], { bornStyle: style })
    fake.styled = true; fake.fire('style.load')
    expect(fake.set['l-base-carto visibility']).toBe('visible')
    goOffline(); act(() => { window.dispatchEvent(new Event('offline')) })
    expect(fake.set['l-base-carto visibility']).toBe('none')
  })

  it('is the empty one for a vector base and with no base on screen', () => {
    expect(firstMapStyle([base({ vector: true })], look()).layers).toEqual([])
    expect(firstMapStyle([base({})], { ...look(), isVisible: () => false }).layers).toEqual([])
  })
})

describe('the night Karte', () => {
  const carto = base({ id: 'base-carto', labels: true, nightTiles: ['https://tiles.test/n/{z}/{x}/{y}.png'] })
  const shown = (id: string) => (drawn.layers.get(id)?.layout as { visibility?: string } | undefined)?.visibility
  it('draws the dark roofs and their edge, and none by day', () => {
    show([carto])
    expect(shown('l-base-carto-labels-roof-edge')).toBe('none')
    cleanup(); goNight(); show([carto])
    expect(shown('l-base-carto-labels-roof-edge')).toBe('visible')
  })
  it('a base that is dark of its own is dimmed at night only', () => {
    const dimmed = (night: boolean) => 'raster-brightness-max' in baseRasters(base({ dark: true }), true, { online: true, night })[0].paint
    expect([dimmed(false), dimmed(true)]).toEqual([false, true])
  })
  it('the dark raster keeps the order of its tones, all of them dark', () => {
    goNight(); show([carto])
    const p = drawn.layers.get('l-base-carto-night')?.paint as Record<string, number>
    const tone = (v: number) => 255 * (p['raster-brightness-min'] + (v / 255) * (p['raster-brightness-max'] - p['raster-brightness-min']))
    const [ground, roof, road] = [14, 57, 71].map(tone)
    expect(ground).toBeLessThan(roof); expect(roof).toBeLessThan(road)
    expect(road).toBeLessThan(60)
  })
})

