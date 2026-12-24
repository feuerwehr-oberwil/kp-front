// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { POINT_ICON_PX, POINT_ICON_SIZE_STOPS, pointIconRegistry, pointPlateRadiusPx, pointIconVariants, type ImageDataLike, type MapImageHost } from './mapImages'

/** A map that records what happened to its images — enough of MapLibre for the registry. */
function fakeMap() {
  const images = new Map<string, unknown>()
  const log: string[] = []
  const host: MapImageHost = {
    hasImage: (id) => images.has(id),
    addImage: (id, img) => { images.set(id, img); log.push(`add ${id}`) },
    updateImage: (id, img) => { images.set(id, img); log.push(`update ${id}`) },
    triggerRepaint: () => {},
  }
  return { host, images, log }
}

const decoded = (tag: string): ImageDataLike & { tag: string } =>
  ({ tag, width: POINT_ICON_PX, height: POINT_ICON_PX, data: new Uint8Array(POINT_ICON_PX * POINT_ICON_PX * 4) })

const SVG = '<svg viewBox="0 0 10 10"><circle fill="#000000" r="4"/></svg>'
const LAYERS = [
  { id: 'lk-hydrant', vectorKind: 'point', symbol: 'Hydrant', color: '#0055ff', nightColor: '#66aaff' },
  { id: 'lk-line', vectorKind: 'line', color: '#ff0000' },
  { id: 'lk-plain', vectorKind: 'point' }, // no symbol: drawn as a circle, asks for no image
]

describe('pointIconVariants — the images the Leitungskataster layers will ask for', () => {
  it('one tinted variant per point layer with a known symbol, plus its night twin', () => {
    const v = pointIconVariants(LAYERS, { Hydrant: SVG })
    expect(v.map((x) => x.id)).toEqual(['icon-lk-hydrant', 'icon-lk-hydrant-night'])
    expect(v[0].svg).toContain('#0055ff')
    expect(v[1].svg).toContain('#66aaff')
    expect(v[0].svg).toContain(`width="${POINT_ICON_PX}"`)
  })

  // owner pick B2·52 (25.11.2026): the symbol stands on a white plate, inside the same
  // POINT_ICON_PX square (updateImage needs the stand-in's size). Since 30.11.2026 the plate has a
  // thin outline and no shadow (owner: the hydrants dominated the map).
  it('puts the symbol on an outlined white plate, the symbol nested inside the square', () => {
    const [day] = pointIconVariants(LAYERS, { Hydrant: SVG })
    const doc = new DOMParser().parseFromString(day.svg, 'image/svg+xml')
    expect(doc.querySelector('parsererror')).toBeNull()
    const outer = doc.documentElement
    expect([outer.getAttribute('width'), outer.getAttribute('height')]).toEqual([`${POINT_ICON_PX}`, `${POINT_ICON_PX}`])
    const plate = outer.querySelector(':scope > circle')!
    expect(plate.getAttribute('fill')).toBe('#fff')
    expect(plate.getAttribute('stroke')).toBeTruthy()
    expect(outer.querySelector('feDropShadow')).toBeNull()
    const symbol = outer.querySelector(':scope > svg')!
    expect(Number(symbol.getAttribute('width'))).toBeLessThan(POINT_ICON_PX)
    expect(symbol.querySelector('circle')?.getAttribute('fill')).toBe('#0055ff')
  })

  it('nothing for a symbol the pack does not know yet', () => {
    expect(pointIconVariants(LAYERS, {})).toEqual([])
  })
})

// owner pick B (30.11.2026): ≈ 14 px from z16 on, ≈ 9 px at z15 – at ≈ 24 px they covered the
// streets. The line magnet's plate (pointPlateRadiusPx) must be the plate MapLibre draws.
describe('the plate on screen', () => {
  const [day] = pointIconVariants(LAYERS, { Hydrant: SVG })
  const plate = new DOMParser().parseFromString(day.svg, 'image/svg+xml').querySelector('svg > circle')!
  // pixelRatio 2: the picture's 2r image px are r CSS px wide at icon-size 1
  const drawnPx = (zoom: number) => {
    const [z0, s0, z1, s1] = POINT_ICON_SIZE_STOPS
    return Number(plate.getAttribute('r')) * (s0 + (s1 - s0) * Math.min(1, Math.max(0, (zoom - z0) / (z1 - z0))))
  }

  it.each([[14, 9], [15, 9], [16, 14], [17, 14]])('z%i: the plate is ≈ %i px, and the magnet uses that plate', (zoom, px) => {
    expect(drawnPx(zoom)).toBeCloseTo(px, 1)
    expect(pointPlateRadiusPx(zoom) * 2).toBeCloseTo(drawnPx(zoom), 1)
  })
})

describe('pointIconRegistry — no icon is ever asked for in vain', () => {
  it('answers a missing image synchronously with a same-size stand-in, then swaps the picture in', async () => {
    const { host, images, log } = fakeMap()
    let resolve!: (img: ImageDataLike) => void
    const reg = pointIconRegistry(host, () => new Promise((r) => { resolve = r }))
    reg.sync(pointIconVariants(LAYERS, { Hydrant: SVG }).slice(0, 1))
    // the tile asks before the decode is done (the race that logged «could not be loaded»)
    expect(reg.answerMissing('icon-lk-hydrant')).toBe(true)
    const stand = images.get('icon-lk-hydrant') as ImageDataLike
    expect([stand.width, stand.height]).toEqual([POINT_ICON_PX, POINT_ICON_PX])
    resolve(decoded('hydrant'))
    await Promise.resolve(); await Promise.resolve()
    expect((images.get('icon-lk-hydrant') as { tag: string }).tag).toBe('hydrant')
    // updateImage (same dimensions), never a second addImage for the same id
    expect(log).toEqual(['add icon-lk-hydrant', 'update icon-lk-hydrant'])
  })

  it('answers an icon it has no picture for yet (the symbol pack still loading) and fills it later', async () => {
    const { host, images } = fakeMap()
    const reg = pointIconRegistry(host, async () => decoded('late'))
    expect(reg.answerMissing('icon-lk-hydrant')).toBe(true)
    expect(images.has('icon-lk-hydrant')).toBe(true)
    reg.sync(pointIconVariants(LAYERS, { Hydrant: SVG }))
    await new Promise((r) => setTimeout(r, 0))
    expect((images.get('icon-lk-hydrant') as { tag: string }).tag).toBe('late')
    // the night variant was never asked for; when it is, the decoded picture answers at once
    expect(images.has('icon-lk-hydrant-night')).toBe(false)
    reg.answerMissing('icon-lk-hydrant-night')
    expect((images.get('icon-lk-hydrant-night') as { tag: string }).tag).toBe('late')
  })

  it('⚠️ after a style reload the real picture comes back, never the stand-in for good', async () => {
    // review of #232: a registry that remembered «decoded, done» answered the reloaded style with
    // a transparent stand-in that nothing ever replaced — the hydrants were gone for good
    const { host, images } = fakeMap()
    const reg = pointIconRegistry(host, async () => decoded('pic'))
    reg.sync(pointIconVariants(LAYERS, { Hydrant: SVG }))
    reg.answerMissing('icon-lk-hydrant')
    await new Promise((r) => setTimeout(r, 0))
    expect((images.get('icon-lk-hydrant') as { tag: string }).tag).toBe('pic')
    images.clear() // setStyle / day-night swap drops every image
    reg.answerMissing('icon-lk-hydrant')
    expect((images.get('icon-lk-hydrant') as { tag: string }).tag).toBe('pic')
    images.clear()
    reg.restore() // …and `styledata` puts back what it has, asked or not
    expect((images.get('icon-lk-hydrant') as { tag: string }).tag).toBe('pic')
    expect((images.get('icon-lk-hydrant-night') as { tag: string }).tag).toBe('pic')
  })

  it('a changed tint replaces the picture in place', async () => {
    const { host, images, log } = fakeMap()
    const reg = pointIconRegistry(host, async (svg) => decoded(svg.includes('#0055ff') ? 'blue' : 'red'))
    reg.sync(pointIconVariants(LAYERS, { Hydrant: SVG }).slice(0, 1))
    await new Promise((r) => setTimeout(r, 0))
    reg.answerMissing('icon-lk-hydrant')
    expect((images.get('icon-lk-hydrant') as { tag: string }).tag).toBe('blue')
    reg.sync(pointIconVariants([{ ...LAYERS[0], color: '#ff0000' }], { Hydrant: SVG }).slice(0, 1))
    await new Promise((r) => setTimeout(r, 0))
    expect((images.get('icon-lk-hydrant') as { tag: string }).tag).toBe('red')
    expect(log.filter((l) => l.startsWith('add'))).toEqual(['add icon-lk-hydrant'])
  })

  it('leaves other image families to their own handlers', () => {
    const { host } = fakeMap()
    const reg = pointIconRegistry(host, async () => decoded('x'))
    expect(reg.answerMissing('draw-arrow')).toBe(false)
    expect(reg.answerMissing('hatch-ff0000')).toBe(false)
  })

  it('a registered picture is not decoded again on every layer change', async () => {
    const { host } = fakeMap()
    let decodes = 0
    const reg = pointIconRegistry(host, async () => { decodes++; return decoded('d') })
    const v = pointIconVariants(LAYERS, { Hydrant: SVG })
    reg.sync(v)
    await new Promise((r) => setTimeout(r, 0))
    reg.sync(v)
    reg.sync([...v])
    await new Promise((r) => setTimeout(r, 0))
    expect(decodes).toBe(2) // day + night, once each
  })

  it('does nothing after dispose — the map may be gone when a decode lands', async () => {
    const { host, log } = fakeMap()
    let resolve!: (img: ImageDataLike) => void
    const reg = pointIconRegistry(host, () => new Promise((r) => { resolve = r }))
    reg.sync(pointIconVariants(LAYERS, { Hydrant: SVG }).slice(0, 1))
    reg.dispose()
    resolve(decoded('late'))
    await new Promise((r) => setTimeout(r, 0))
    expect(log).toEqual([])
  })
})
