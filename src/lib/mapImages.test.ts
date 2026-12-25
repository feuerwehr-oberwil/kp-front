// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { POINT_ICON_PX, pointIconId, pointIconRegistry, pointSignRadiusPx, pointIconVariants, type ImageDataLike, type MapImageHost } from './mapImages'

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
  it('one tinted variant per point layer with a known symbol, plus its night and satellite twins', () => {
    const v = pointIconVariants(LAYERS, { Hydrant: SVG })
    expect(v.map((x) => x.id)).toEqual(['icon-lk-hydrant', 'icon-lk-hydrant-night', 'icon-lk-hydrant-sat'])
    expect(v[0].svg).toContain('#0055ff')
    expect(v[1].svg).toContain('#66aaff')
    expect(v[0].svg).toContain(`width="${POINT_ICON_PX}"`)
  })

  const parse = (svg: string) => new DOMParser().parseFromString(svg, 'image/svg+xml')
  // the FKS Überflurhydrant as the pack draws it: an outlined ring and a filled dot
  const FKS = '<svg viewBox="-0.9 -0.9 1.8 1.8" xmlns="http://www.w3.org/2000/svg"><circle r="0.6" fill="none" stroke="#000000" stroke-width="0.06"/><circle r="0.2" fill="#000000" stroke="#000000" stroke-width="0.06"/></svg>'

  it('draws the sign bare, its ring heavier than the pack\'s, inside the stand-in\'s square', () => {
    const outer = parse(pointIconVariants(LAYERS, { Hydrant: FKS })[0].svg).documentElement
    expect([outer.getAttribute('width'), outer.getAttribute('height')]).toEqual([`${POINT_ICON_PX}`, `${POINT_ICON_PX}`])
    expect(outer.innerHTML).not.toMatch(/#fff/i)
    const [ring, dot] = outer.querySelectorAll('circle')
    expect(Number(ring.getAttribute('stroke-width'))).toBeCloseTo((6 / 64) * 1.8)
    expect(dot.getAttribute('stroke-width')).toBe('0.06')
  })

  it('over the satellite every shape gets a white border under the day colour', () => {
    const outer = parse(pointIconVariants(LAYERS, { Hydrant: FKS })[2].svg).documentElement
    const [border, sign] = outer.children
    expect([...border.querySelectorAll('circle')].map((c) => [c.getAttribute('fill'), c.getAttribute('stroke')])).toEqual([['none', '#fff'], ['#fff', '#fff']])
    expect(sign.querySelector('circle')!.getAttribute('stroke')).toBe('#0055ff')
    for (const [i, c] of [...border.querySelectorAll('circle')].entries()) {
      expect(Number(c.getAttribute('stroke-width'))).toBeGreaterThan(Number(sign.querySelectorAll('circle')[i].getAttribute('stroke-width')))
    }
  })

  it('MapLayers asks for exactly the ids that are registered', () => {
    const l = LAYERS[0]
    expect([pointIconId(l, false, false), pointIconId(l, true, false), pointIconId(l, true, true)]).toEqual(pointIconVariants(LAYERS, { Hydrant: SVG }).map((v) => v.id))
    expect(pointIconId({ id: 'x' }, true, false)).toBe('icon-x')
  })

  it('nothing for a symbol the pack does not know yet', () => {
    expect(pointIconVariants(LAYERS, {})).toEqual([])
  })
})

describe('the sign on screen', () => {
  it.each([[12, 3], [15.5, 5], [16.5, 10], [17.25, 12], [18, 14], [20, 14]])('z%d: the magnet uses the ring as it is drawn, ≈ %d px wide', (zoom, px) => {
    expect(pointSignRadiusPx(zoom) * 2).toBeCloseTo(px, 1)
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
    expect(decodes).toBe(3) // day, night, satellite, once each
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
