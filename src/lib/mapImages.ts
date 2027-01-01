/**
 * The Karte's runtime images — the ones no sprite carries, because we draw them ourselves: the
 * SDF arrowheads of annotated polylines (`draw-arrow`, `draw-arrow-stop`) and the tinted point
 * symbols of the Leitungskataster layers (`icon-<layerId>` and its `-night` and `-sat` variants).
 *
 * ⚠️ WHEN they are registered is the whole problem this module exists for (3am test on staging,
 * 25.09.2026: «Image "icon-lk-hydrant" / "icon-lk-pv" / "draw-arrow" could not be loaded» on
 * every Karte open). react-map-gl mounts the `<Layer>` children as soon as the map INSTANCE
 * exists, and a GeoJSON source is laid out in the worker straight away — so the first tile asks
 * for its icons before `onLoad` has run, i.e. before the effects that used to register them.
 * MapLibre then logs the warning and draws the symbol without its icon until something re-lays the
 * tile. The one hook that is always early enough is the missing-image resolver
 * (`setMissingStyleImageResolver`; before MapLibre 6, the `styleimagemissing` event): an image
 * added SYNCHRONOUSLY inside it is used for that very layout. So everything here can answer that request
 * on the spot:
 *   · an arrowhead is drawn on a canvas — synchronous, done;
 *   · a point symbol is an SVG that decodes ASYNCHRONOUSLY, so the event gets a transparent
 *     placeholder of the final size, and the decoded picture replaces it through `updateImage`
 *     (same dimensions — that is why the placeholder is exactly the icon's size) the moment it
 *     is there. The tile patches its atlas; nothing is re-laid, nothing flashes a warning.
 */

import { appConfig } from '../config/appConfig'

/** The slice of a MapLibre map this module uses — typed structurally so the tests need no GL. */
export interface MapImageHost {
  hasImage(id: string): boolean
  addImage(id: string, image: ImageDataLike | HTMLImageElement, options?: { pixelRatio?: number; sdf?: boolean }): void
  updateImage(id: string, image: ImageDataLike | HTMLImageElement): void
  triggerRepaint(): void
}

export interface ImageDataLike { width: number; height: number; data: Uint8Array | Uint8ClampedArray }

/** the direction arrow on the followed Leitung (components/FollowLineLayer) */
export const FOLLOW_ARROW_ID = 'follow-arrow'
export const ARROW_IDS = ['draw-arrow', 'draw-arrow-stop', FOLLOW_ARROW_ID] as const

/** The point icons are rasterised at this size, pixelRatio 2 (MapLayers' layout scales them). */
export const POINT_ICON_PX = 64
/** How far the sign reaches from its centre, as a share of the icon's box: the FKS hydrant's ring */
const SIGN_R = 25 / 64
/** MapLayers' `icon-size` of a point symbol, as [zoom, scale] stops: the hydrant's ring is ≈ 5 px
 *  wide at z15.5, 10 px at z16.5 and 14 px from z18 on. Small on purpose – a district's hydrants
 *  must not cover the streets. */
export const POINT_ICON_SIZE_STOPS = [14, 0.12, 15.5, 0.2, 16.5, 0.4, 18, 0.56] as const
/** The sign's radius on screen (CSS px) at `zoom` – where a line end on an Ebene's point stops
 *  and how far the magnet reaches for it (components/mapMagnetTargets, MapView · layerPoint).
 *  Linear between the stops and clamped outside them, as MapLibre interpolates; at size 1 the
 *  pixelRatio-2 picture is POINT_ICON_PX / 2 CSS px. */
export function pointSignRadiusPx(zoom: number): number {
  const stops = POINT_ICON_SIZE_STOPS
  let scale: number = stops[1]
  for (let i = 2; i < stops.length; i += 2) {
    const z0 = stops[i - 2], s0 = stops[i - 1], z1 = stops[i], s1 = stops[i + 1]
    if (zoom > z0) scale = s0 + (s1 - s0) * Math.min(1, (zoom - z0) / (z1 - z0))
  }
  return (POINT_ICON_PX / 2) * SIGN_R * scale
}

/** One registered variant of a Leitungskataster point symbol. */
export interface PointIconVariant { id: string; svg: string }

/** the line width of an outlined shape (a hydrant's ring), in a box of 64: the pack's own ≈ 2
 *  vanishes at ≈ 12 px on screen */
const SIGN_LINE = 6
/** the white border around every shape on the satellite, in the same box: ≈ 0.7 px on screen */
const SIGN_BORDER = 3.5
const SHAPE = /<(?:path|circle|ellipse|rect|line|polyline|polygon)\b[^>]*>/g

/**
 * The station's own symbol, bare in the layer's colour. Nothing stands behind it: a white plate
 * is louder than the Einsatz, above all at night. Outlined shapes get a heavier line so the sign
 * reads at map size. `bordered` puts a thin white border around every shape, for
 * the satellite, where blue on trees and roofs is lost.
 */
function mapSign(raw: string, color: string, bordered = false): string {
  const S = POINT_ICON_PX
  const box = raw.match(/viewBox="([^"]+)"/)?.[1].split(/[\s,]+/).map(Number)
  const unit = (box ? Math.max(box[2], box[3]) : S) / 64
  const attr = (el: string, name: string) => el.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]
  const set = (el: string, name: string, value: string | number) => attr(el, name) === undefined
    ? el.replace(/\s*\/?>$/, (end) => ` ${name}="${value}"${end.trim()}`)
    : el.replace(new RegExp(`(\\s${name}=)"[^"]*"`), `$1"${value}"`)
  const outlined = (el: string) => attr(el, 'fill') === 'none'
  const sign = raw.replace(/#000000/gi, color)
    .replace(SHAPE, (el) => outlined(el) ? set(el, 'stroke-width', SIGN_LINE * unit) : el)
  const border = bordered && sign.replace(SHAPE, (el) => {
    const own = attr(el, 'stroke') ? Number(attr(el, 'stroke-width') ?? 1) : 0
    const wide = set(set(el, 'stroke', '#fff'), 'stroke-width', own + 2 * SIGN_BORDER * unit)
    return outlined(el) ? wide : set(wide, 'fill', '#fff')
  })
  const nest = (svg: string) => svg.replace('<svg ', `<svg x="0" y="0" width="${S}" height="${S}" `)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">`
    + (border ? nest(border) : '') + nest(sign) + '</svg>'
}

/** The image id a point layer draws with: the bordered day colour over the satellite (which has
 *  no night version), else its night colour in night mode, else the day colour. */
export const pointIconId = (l: { id: string; nightColor?: string }, night: boolean, satellite: boolean) =>
  `icon-${l.id}${satellite ? '-sat' : night && l.nightColor ? '-night' : ''}`

/** Every point-symbol image the given layers will ask for, day, night and satellite — pure, so the list the
 *  pre-registration walks and the list the missing-image resolver answers from can never disagree. A
 *  layer whose symbol the pack does not (yet) know yields nothing: its image is answered with the
 *  placeholder until the pack arrives. */
export function pointIconVariants(
  layers: readonly { id: string; vectorKind?: string; symbol?: string; color?: string; nightColor?: string }[],
  byName: Readonly<Record<string, string>>,
): PointIconVariant[] {
  const out: PointIconVariant[] = []
  for (const l of layers) {
    if (l.vectorKind !== 'point' || !l.symbol) continue
    const raw = byName[l.symbol]
    if (!raw) continue
    const day = l.color ?? '#000'
    out.push({ id: pointIconId(l, false, false), svg: mapSign(raw, day) })
    if (l.nightColor) out.push({ id: pointIconId(l, true, false), svg: mapSign(raw, l.nightColor) })
    out.push({ id: pointIconId(l, false, true), svg: mapSign(raw, day, true) })
  }
  return out
}

/** Is this an image id the point-symbol layers (MapLayers) ask for? */
export const isPointIconId = (id: string) => id.startsWith('icon-')

/** The arrowhead's outline in its 48px box, tip up: tip · right barb · notch · left barb, and the
 *  «Stopp» bar as x, y, w, h. ONE geometry for the canvas icon below and the DOM copy the Karte
 *  paints above the edit nodes of the selected line (MapView · EditArrowMark), so the two can
 *  never draw different heads. */
export const ARROW_BOX = 48
export const arrowHeadPoints = (stop: boolean): [number, number][] =>
  [[ARROW_BOX / 2, stop ? 10 : 4], [ARROW_BOX - 6, ARROW_BOX - 8], [ARROW_BOX / 2, ARROW_BOX - 16], [6, ARROW_BOX - 8]]
export const ARROW_STOP_BAR = [8, 0, ARROW_BOX - 16, 5] as const

/** The Messpfeil / Rettungsachse arrowhead: white, pointing UP (bearing 0), recoloured through
 *  SDF by `icon-color`. The «Stopp» variant carries the Entwicklungsgrenze bar past its tip — the
 *  same statement the fire's bounded spread arrow makes, on a line. */
export function arrowImage(stop: boolean): ImageDataLike | null {
  const S = ARROW_BOX // rendered large so the head stays crisp when scaled up
  const cv = document.createElement('canvas'); cv.width = S; cv.height = S
  const ctx = cv.getContext('2d'); if (!ctx) return null
  ctx.fillStyle = '#fff'
  if (stop) ctx.fillRect(...ARROW_STOP_BAR)
  ctx.beginPath()
  arrowHeadPoints(stop).forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
  ctx.closePath()
  ctx.fill()
  const d = ctx.getImageData(0, 0, S, S)
  return { width: S, height: S, data: d.data }
}

/** The direction arrow on the followed Leitung: the same head in its own two colours (white with a
 *  dark rim), so it reads on any ink – hence no SDF. */
function followArrowImage(): ImageDataLike | null {
  const S = ARROW_BOX
  const cv = document.createElement('canvas'); cv.width = S; cv.height = S
  const ctx = cv.getContext('2d'); if (!ctx) return null
  ctx.beginPath()
  arrowHeadPoints(false).forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
  ctx.closePath()
  ctx.fillStyle = '#fff'; ctx.strokeStyle = appConfig.drawing.follow.edge; ctx.lineWidth = 5; ctx.lineJoin = 'round'
  ctx.fill(); ctx.stroke()
  const d = ctx.getImageData(0, 0, S, S)
  return { width: S, height: S, data: d.data }
}

/** Register whichever arrowhead is missing. Synchronous — safe inside the missing-image resolver. */
export function ensureArrowImages(map: MapImageHost): boolean {
  let added = false
  for (const id of ARROW_IDS) {
    if (map.hasImage(id)) continue
    const own = id === FOLLOW_ARROW_ID
    const data = own ? followArrowImage() : arrowImage(id === 'draw-arrow-stop')
    if (data) { map.addImage(id, data, { sdf: !own, pixelRatio: own ? 3 : 2 }); added = true }
  }
  return added
}

const placeholder = (): ImageDataLike => ({
  width: POINT_ICON_PX, height: POINT_ICON_PX, data: new Uint8Array(POINT_ICON_PX * POINT_ICON_PX * 4),
})

/**
 * Point icons for ONE map instance (images are per map). `sync(variants)` registers what it can
 * and swaps decoded pictures in for stand-ins; `answerMissing(id)` is the missing-image
 * resolver's half and never leaves an asked-for icon unanswered; `restore()` puts every known picture back
 * after a style reload dropped them.
 *
 * ⚠️ Decoded pictures are KEPT (keyed by their svg), and «what does the map hold for this id» is
 * read off the map itself (`hasImage`), never off a record of what was once registered: a style
 * reload empties the map, and a registry that remembered «decoded, done» answered the next
 * missing-image request with a transparent stand-in that nothing ever replaced (review of #232).
 */
export function pointIconRegistry(map: MapImageHost, decode: (svg: string) => Promise<HTMLImageElement | ImageDataLike> = decodeSvg) {
  /** decoded pictures by the svg they were drawn from — a changed tint is a different svg */
  const pictures = new Map<string, HTMLImageElement | ImageDataLike>()
  const decoding = new Set<string>()
  /** what the map currently holds under each id: the svg of its picture, or null = the stand-in.
   *  Only trusted while `hasImage(id)` agrees. */
  const shown = new Map<string, string | null>()
  let variants = new Map<string, string>()
  let disposed = false

  /** Make the map hold the best thing we have for `id`: its picture, else the stand-in. */
  const show = (id: string) => {
    const svg = variants.get(id)
    const pic = svg !== undefined ? pictures.get(svg) : undefined
    if (!map.hasImage(id)) {
      if (pic) { map.addImage(id, pic, { pixelRatio: 2 }); shown.set(id, svg!) } else { map.addImage(id, placeholder(), { pixelRatio: 2 }); shown.set(id, null) }
      return true
    }
    if (pic && shown.get(id) !== svg) {
      // same POINT_ICON_PX square as the stand-in / the old tint, so updateImage is allowed
      map.updateImage(id, pic); shown.set(id, svg!)
      return true
    }
    return false
  }

  const want = (svg: string) => {
    if (pictures.has(svg) || decoding.has(svg)) return
    decoding.add(svg)
    void decode(svg).then((img) => {
      decoding.delete(svg)
      if (disposed) return
      pictures.set(svg, img)
      let changed = false
      try {
        // every id wearing this svg: those the map already asked for (or sync registered) get
        // the picture now; the rest get it when they are asked for
        for (const [id, v] of variants) if (v === svg && map.hasImage(id)) changed = show(id) || changed
      } catch { /* map gone mid-decode */ }
      if (changed) map.triggerRepaint()
    }, () => { decoding.delete(svg) })
  }

  return {
    /** the layers changed (or the symbol pack arrived): register every variant that has a picture,
     *  decode the ones that have not */
    sync(next: readonly PointIconVariant[]) {
      variants = new Map(next.map((v) => [v.id, v.svg]))
      let changed = false
      for (const [id, svg] of variants) {
        if (pictures.has(svg)) changed = show(id) || changed
        else want(svg)
      }
      if (changed) map.triggerRepaint()
    },
    /** after a style reload: every id we have a picture for goes back in, as that picture */
    restore() {
      let changed = false
      for (const [id, svg] of variants) if (pictures.has(svg) && !map.hasImage(id)) changed = show(id) || changed
      if (changed) map.triggerRepaint()
    },
    /** the missing-image resolver: the picture when it is decoded, else a transparent stand-in NOW (that
     *  is what silences the warning and lets the tile lay out) and the picture as soon as it
     *  decodes. Returns false for ids that are not point icons, so the caller can try its other
     *  families. */
    answerMissing(id: string): boolean {
      if (!isPointIconId(id)) return false
      show(id)
      const svg = variants.get(id)
      if (svg !== undefined) want(svg)
      return true
    },
    dispose() { disposed = true },
  }
}

/** SVG markup → a decoded, drawable image of POINT_ICON_PX square. */
export function decodeSvg(svg: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image(POINT_ICON_PX, POINT_ICON_PX)
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('icon decode failed'))
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  })
}
