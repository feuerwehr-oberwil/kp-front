/**
 * The Karte's runtime images — the ones no sprite carries, because we draw them ourselves: the
 * SDF arrowheads of annotated polylines (`draw-arrow`, `draw-arrow-stop`) and the tinted point
 * symbols of the Leitungskataster layers (`icon-<layerId>` and its `-night` variant).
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

/** The slice of a MapLibre map this module uses — typed structurally so the tests need no GL. */
export interface MapImageHost {
  hasImage(id: string): boolean
  addImage(id: string, image: ImageDataLike | HTMLImageElement, options?: { pixelRatio?: number; sdf?: boolean }): void
  updateImage(id: string, image: ImageDataLike | HTMLImageElement): void
  triggerRepaint(): void
}

export interface ImageDataLike { width: number; height: number; data: Uint8Array | Uint8ClampedArray }

export const ARROW_IDS = ['draw-arrow', 'draw-arrow-stop'] as const

/** The point icons are rasterised at this size, pixelRatio 2 (MapLayers' layout scales them). */
export const POINT_ICON_PX = 64
/** the white plate's radius, as a share of the icon's box (the rest is the outline's room) */
const PLATE_R = 0.47
/** The plate's diameter on screen (CSS px) as [zoom, px] stops: ≈ 14 px from z16 on, ≈ 9 px at
 *  z15 and below. Owner, 30.11.2026 (pick B): at ≈ 24 px the hydrants covered the streets at z16;
 *  the plate itself stays (UX journeys, 25.11.2026 · B2·52). */
const PLATE_PX_STOPS = [15, 9, 16, 14] as const
/** `icon-size` that draws the plate `px` wide: at size 1 the pixelRatio-2 picture is
 *  POINT_ICON_PX / 2 CSS px, and the plate 2 · PLATE_R of that */
const sizeFor = (px: number) => px / (POINT_ICON_PX * PLATE_R)
/** MapLayers' `icon-size` of a point symbol, as [zoom, scale] stops – PLATE_PX_STOPS in scale. */
export const POINT_ICON_SIZE_STOPS = [
  PLATE_PX_STOPS[0], sizeFor(PLATE_PX_STOPS[1]), PLATE_PX_STOPS[2], sizeFor(PLATE_PX_STOPS[3]),
] as const
/** The plate's radius on screen (CSS px) at `zoom` – where a line end on an Ebene's point stops
 *  and how far the magnet reaches for it (components/mapMagnetTargets, MapView · layerPoint).
 *  Linear between the stops and clamped outside them, as MapLibre interpolates. */
export function pointPlateRadiusPx(zoom: number): number {
  const [z0, px0, z1, px1] = PLATE_PX_STOPS
  return (px0 + (px1 - px0) * Math.min(1, Math.max(0, (zoom - z0) / (z1 - z0)))) / 2
}

/** One registered variant of a Leitungskataster point symbol. */
export interface PointIconVariant { id: string; svg: string }

/**
 * The point symbol ON A WHITE PLATE, so it reads as a hydrant and not as a dot (owner pick UX
 * journeys, 25.11.2026 · B2·52: «hydrants are tiny blue dots» – four walks did not read them as
 * hydrants). The station's own symbol in the layer's colour fills 3/4 of a white disc. A thin dark
 * outline (≈ 0.6 px on screen from z16 on) keeps the disc off a light street in day mode; there is
 * no drop shadow since the plate shrank to ≈ 14 px (owner, 30.11.2026: the hydrants dominated the
 * map). Day and night alike – the pack's art keeps its white ground at night, like every placed
 * symbol. MapLayers sizes the picture through POINT_ICON_SIZE_STOPS. `tinted` is the symbol's own
 * <svg>, already in its colour.
 */
function onPlate(tinted: string): string {
  const S = POINT_ICON_PX
  const r = S * PLATE_R        // the plate: ~94 % of the box, the rest is the outline's room
  const inner = r * 1.5        // the symbol's own box inside it (its ring fills ~2/3 of that)
  const at = (S - inner) / 2
  // the outline: 2.5 of the 64 box ≈ 0.6 CSS px at the z16 size, and thinner zoomed out
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">`
    + `<circle cx="${S / 2}" cy="${S / 2}" r="${r}" fill="#fff" stroke="rgba(0,0,0,.25)" stroke-width="2.5"/>`
    + tinted.replace('<svg ', `<svg x="${at}" y="${at}" width="${inner}" height="${inner}" `)
    + '</svg>'
}

/** Every point-symbol image the given layers will ask for, day and night — pure, so the list the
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
    const tint = (color: string) => onPlate(raw.replace(/#000000/gi, color))
    out.push({ id: `icon-${l.id}`, svg: tint(l.color ?? '#000') })
    if (l.nightColor) out.push({ id: `icon-${l.id}-night`, svg: tint(l.nightColor) })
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

/** Register whichever arrowhead is missing. Synchronous — safe inside the missing-image resolver. */
export function ensureArrowImages(map: MapImageHost): boolean {
  let added = false
  for (const id of ARROW_IDS) {
    if (map.hasImage(id)) continue
    const data = arrowImage(id === 'draw-arrow-stop')
    if (data) { map.addImage(id, data, { sdf: true, pixelRatio: 2 }); added = true }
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
