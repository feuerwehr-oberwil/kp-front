import { ShellLoader } from './ShellLoader'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { appConfig } from '../config/appConfig'
import { PdfFailDetail, PdfStand, usePdfLoad } from './PdfViewport'
import { loadDoc, loadDocTimed, pdfWorkerUrl } from '../lib/pdfRaster'
import { activeJump, pdfJumps, type PdfJump } from '../lib/pdfJumps'
import { sharePdf } from '../lib/pdfShare'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import { Button } from './Button'
import { Segmented } from './Segmented'
import { PhoneTabBar } from './PhoneTabBar'
import { useIsPhone } from '../lib/useIsPhone'
import { diagnosePdfFailure } from '../lib/pdfDiagnosis'
import { anchorScroll, canvasScale, clampZoom, pageAnchorAt, pageCanvasBudget, pinchZoom, scrollAfterZoom, stepZoom, toggleZoom, ZOOM_STEP, type Box, type PageAnchor } from '../lib/pdfZoom'
import { cachedPdfPage, pdfPageKey, snapshotPdfPage } from '../lib/pdfPageCache'
import { RetryButton } from './RetryButton'
import { createTapDragZoom, type TapSample, type TapZoomAction } from '../lib/tapDragZoom'
import s from './PdfScroller.module.css'

// A plain, scrollable multi-page PDF viewer for viewer-only plans (e.g. PV / documentation
// sheets). Unlike the board's PdfViewport — which stitches all pages into ONE pan/zoom bitmap
// for annotation — this renders each page top→bottom as its own canvas in a natively-scrolling
// column, the "normal PDF viewer" experience. Reuses PdfViewport's pdf.js loader + doc cache.
//
// Zoom (13.09.2026): a small drawing on a big screen, or any drawing on a phone, needs more than
// «fit the column». ctrl/⌘+wheel, a pinch, a double tap and a tap-then-drag zoom the column from
// 1× (fit) to 4×; the pages re-render crisp at the new width (a pinch previews with a CSS
// transform and commits on release) and the point under the fingers stays where it was.
//
// ⚠️ NO buttons (15.09.2026, Bastian): the ± cluster and its «Einpassen» were dropped on every
// viewport, desktop included — «people can just scroll». The gestures ARE the control here, and
// a double tap is the way back to the fit; a reader is not a surface with a tool rail.
//
// ONE section switcher (27.10.2026, sweep #15, owner: Evakuationspläne need a way to jump and a
// way out): the PDF's own bookmarks – else its page numbers – as the sections of the document,
// the one being read marked, a tap puts that page at the top (lib/pdfJumps); and at its end
// «Öffnen in …» another app – the share sheet with the file, a download where there is none
// (lib/pdfShare). The plan still opens HERE first. Not a zoom control – the «NO buttons» rule
// below is about zooming and stands.
// WHERE it stands is the app's rule for a page's sections (owner on staging, 27.10.2026: «show
// the sections for the pdf in the footer like all other sections (e.g. Einsatzrapport)»): on a
// phone the docked strip above the nav bar (PhoneTabBar); on a tablet at the bottom too (owner,
// staging r3: «move to the bottom too»), in the board's floating row (`.wb-botleft`) beside the
// object chips – where the Tafel's page strip stands, and in its piece (`.tps`). A `bare` reader
// (an object visit's plan, its own overlay without the nav bar) keeps it at its own foot.
//
// The fit (14.09.2026) is the column's CONTENT box – the scroller minus the lanes its padding
// reserves for the rails (PdfScroller.module.css · .pages) – not the scroller's whole width: a
// page as wide as the scroller was centred with half its overflow BEFORE the scroll origin,
// i.e. its left ~50px under the NavRail on an iPad, and no scroll reaches there.

const DPR = () => Math.min(window.devicePixelRatio || 1, 2)
const MAX_COL_W = 1100 // cap the page column so wide screens don't render huge canvases

/** The page boxes of the column, for the anchor maths in lib/pdfZoom. */
const pageBoxes = (host: HTMLElement | null): Box[] =>
  host ? Array.from(host.children).map((c) => c.getBoundingClientRect()) : []

/** `bare`: no rail lanes to keep clear — the reader fills a surface of its own (the plans on an
 *  object visit, components/objectVisits/PlansCard), so the pages get a plain margin. */
export function PdfScroller({ url, bare = false, fileName, onShareFailed, row }: {
  url: string
  bare?: boolean
  /** what the shared / downloaded file is called (without «.pdf»); «Plan» when absent */
  fileName?: string
  /** «Öffnen in …» did not get the file out. The surface says it: lib/ui in here would add a file
   *  to every start of the app */
  onShareFailed: () => void
  /** the board's floating row (Whiteboard: the object chips). The reader renders that row
   *  (`.wb-botleft`) so its section bar can stand IN it on a tablet; absent ⇒ no row */
  row?: ReactNode
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const pagesRef = useRef<HTMLDivElement>(null)
  /** how the render pass in flight hands its pixels back – set by that pass, called by its
   *  cleanup (a zoom supersedes the whole column, so there is always exactly one) */
  const release = useRef<(() => void) | null>(null)
  const [width, setWidth] = useState(0)
  const [zoom, setZoom] = useState(1)
  const [sharing, setSharing] = useState(false)
  const zoomRef = useRef(1)
  zoomRef.current = zoom
  /** zoom to `next`, keeping the point at `focal` (viewport px inside the scroller) in place.
   *
   *  ⚠️ Anchored to the PAGE under the focal point, not to the scroll origin (15.09.2026). The
   *  column's padding (the rail lanes, the top bar's lane), the 12px gaps and the fit's centring
   *  do not scale with the pages – so «scroll × ratio» landed somewhere else on a phone, most
   *  visibly on the tall stitched Modul 6. What the fingers hold is a spot ON A PAGE: remember
   *  which page and where on it (as fractions), and once the pages are laid out at the new size,
   *  put that spot back under the same viewport point (`anchorScroll`). */
  const zoomTo = (next: number, focal?: { x: number; y: number }) => {
    const el = wrapRef.current
    const from = zoomRef.current
    if (next === from) return
    if (el) {
      const f = focal ?? { x: el.clientWidth / 2, y: el.clientHeight / 2 }
      const r = el.getBoundingClientRect()
      const anchor = pageAnchorAt(pageBoxes(pagesRef.current), { x: r.left + f.x, y: r.top + f.y })
      pendingScroll.current = anchor
        ? { anchor, focal: f }
        : { fallback: scrollAfterZoom({ left: el.scrollLeft, top: el.scrollTop }, f, next / from) }
    }
    setZoom(next)
  }
  const pendingScroll = useRef<{ anchor: PageAnchor; focal: { x: number; y: number } } | { fallback: { left: number; top: number } } | null>(null)
  // status / «Erneut laden» / retry — the same machine the board's PdfViewport runs on
  const { status, setStatus, fail, setFail, attempt, slow, retry } = usePdfLoad(url)

  // ── the strip: where to jump, which stop is being read ──
  // null until the document is open: the strip (and its share button) only stands over a PDF
  // that is there. Not tied to `status`, which every zoom pass sets back to 'loading'.
  // Keyed by the document AND the load attempt, so a retry or another PDF reads as «not yet»
  // without an effect having to clear it first.
  const docKey = `${url}#${attempt}`
  const [loaded, setLoaded] = useState<{ key: string; jumps: PdfJump[] } | null>(null)
  const jumps = loaded?.key === docKey ? loaded.jumps : null
  const [page, setPage] = useState(0)
  /** the reader's root – the section track is looked up inside it, whichever bar holds it */
  const rootRef = useRef<HTMLDivElement>(null)
  const isPhone = useIsPhone()
  const place: 'dock' | 'row' | 'foot' = bare ? 'foot' : isPhone ? 'dock' : row !== undefined ? 'row' : 'foot'
  useEffect(() => {
    let live = true
    loadDoc(url).then(pdfJumps).then((j) => { if (live) setLoaded({ key: docKey, jumps: j }) }, () => {})
    return () => { live = false }
  }, [url, docKey])
  // the page being read: the last one whose top has passed the column's top lane (its padding)
  useEffect(() => {
    const el = wrapRef.current
    if (!el || !jumps?.length) return
    let frame = 0
    const read = () => {
      frame = 0
      const host = pagesRef.current
      if (!host) return
      const lane = el.getBoundingClientRect().top + parseFloat(getComputedStyle(host).paddingTop) + 1
      let at = 0
      Array.from(host.children).forEach((c, i) => { if (c.getBoundingClientRect().top <= lane) at = i })
      setPage(at)
    }
    const onScroll = () => { frame ||= requestAnimationFrame(read) }
    el.addEventListener('scroll', onScroll, { passive: true })
    read()
    return () => { el.removeEventListener('scroll', onScroll); cancelAnimationFrame(frame) }
  }, [jumps])
  const active = jumps ? activeJump(jumps, page) : -1
  // …and the marked section stays in view on a track longer than the screen (a 20-page PDF)
  useEffect(() => {
    const track = rootRef.current?.querySelector<HTMLElement>('.useg')
    const btn = track?.children[active] as HTMLElement | undefined
    if (!track || !btn) return
    const left = btn.offsetLeft - track.offsetLeft
    if (left < track.scrollLeft || left + btn.offsetWidth > track.scrollLeft + track.clientWidth) {
      track.scrollTo({ left: left - (track.clientWidth - btn.offsetWidth) / 2 })
    }
  }, [active, place])
  /** put page `index` at the top of the column, where page 1 sits unscrolled */
  const jumpTo = (index: number) => {
    const el = wrapRef.current
    const host = pagesRef.current
    const target = host?.children[index]
    if (!el || !host || !target) return
    const lane = parseFloat(getComputedStyle(host).paddingTop)
    el.scrollTo({ top: el.scrollTop + target.getBoundingClientRect().top - el.getBoundingClientRect().top - lane })
  }

  // track the fit width – the column's content box – so pages render crisp at the current size.
  // Observed on the column, not the scroller, so a rail that expands (its lane is the column's
  // padding, off --rail-w) re-fits the page too. ⚠️ Only while at the fit: a zoomed column is
  // `max-content`, as wide as its page – reading it back would feed the render its own output.
  useEffect(() => {
    const host = pagesRef.current
    if (!host) return
    const measure = () => {
      if (zoomRef.current !== 1) return
      const cs = getComputedStyle(host)
      setWidth(host.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight))
    }
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(host)
    return () => ro?.disconnect()
  }, [])

  useEffect(() => {
    const host = pagesRef.current
    if (!host || !width) return
    let cancelled = false
    setStatus('loading')
    setFail(null)
    const cssW = Math.round(Math.max(120, Math.min(width, MAX_COL_W)) * zoom)
    // ⚠️ Every canvas this pass allocates, so an abandoned pass can hand its pixels back at
    // once. A zoom is a full re-render of the column, and a superseded one used to leave its
    // finished pages (tens of MB apiece) to a garbage collection an iOS tab may never reach —
    // three quick zoom steps on an A4 were enough to lose the tab (15.09.2026).
    const made: HTMLCanvasElement[] = []
    let task: { cancel: () => void } | null = null
    const drop = () => { for (const c of made) { c.width = 0; c.height = 0 } made.length = 0 }
    release.current = () => { task?.cancel(); drop() }
    loadDocTimed(url)
      .then(async (pdf) => {
        const frag = document.createDocumentFragment()
        const budget = pageCanvasBudget(pdf.numPages)
        /** pages this pass rasterised, to be kept once they are safely on screen */
        const fresh: [string, HTMLCanvasElement][] = []
        for (let i = 1; i <= pdf.numPages; i++) {
          if (cancelled) { drop(); return }
          const page = await pdf.getPage(i)
          const base = page.getViewport({ scale: 1 })
          const cssH = cssW * (base.height / base.width)
          // the backing store is bounded by what a canvas may hold, the CSS size is the zoom's
          const k = canvasScale(cssW, cssH, DPR(), budget)
          const vp = page.getViewport({ scale: (cssW / base.width) * k })
          const canvas = document.createElement('canvas')
          made.push(canvas)
          canvas.width = Math.max(1, Math.floor(vp.width))
          canvas.height = Math.max(1, Math.floor(vp.height))
          canvas.className = s.page
          canvas.style.width = `${cssW}px`
          canvas.style.height = `${Math.round(cssH)}px`
          const ctx = canvas.getContext('2d')
          // ⚠️ The kept raster of THIS page at THIS width, if there is one (lib/pdfPageCache):
          // this column is thrown away on every tab switch and every document switch, and
          // re-rasterising a multi-page A4 costs seconds of white column — which reads as «the
          // document is loading again». A blit costs a frame. A bitmap closed between the
          // lookup and the draw means «render it», never a throw.
          const cacheKey = pdfPageKey(url, i, cssW)
          const kept = ctx ? await cachedPdfPage(cacheKey)?.catch(() => null) : null
          let painted = false
          if (ctx && kept) {
            try {
              canvas.width = kept.width
              canvas.height = kept.height
              ctx.drawImage(kept, 0, 0)
              painted = true
            } catch { painted = false }
          }
          if (ctx && !painted) {
            canvas.width = Math.max(1, Math.floor(vp.width))
            canvas.height = Math.max(1, Math.floor(vp.height))
            const t = page.render({ canvas, canvasContext: ctx, viewport: vp })
            task = t
            // a cancelled pass is dropped below; a page that failed is no blank page
            await t.promise.catch((e: unknown) => { if (!cancelled) throw e })
            task = null
            // …and the next mount of this reader draws that pass instead of repeating it.
            // ⚠️ Snapshotted only once the column is COMMITTED (below): an abandoned pass hands
            // its canvases back by zeroing them, and a snapshot racing that would cache a blank
            // page — the one failure this cache must never produce.
            fresh.push([cacheKey, canvas])
          }
          // the page's own render internals — the pdf.js document is shared across every sheet
          // of the same PDF (PdfViewport · docKey), so nothing else ever frees them
          page.cleanup()
          if (cancelled) { drop(); return }
          frag.appendChild(canvas)
        }
        if (cancelled) { drop(); return }
        // the column this replaces is ours too – zero it before it is detached, or a zoom
        // sequence keeps every level it passed through alive until the next collection
        for (const old of Array.from(host.children)) {
          if (old instanceof HTMLCanvasElement) { old.width = 0; old.height = 0 }
        }
        made.length = 0 // these are on screen now; the NEXT pass owns their release
        host.replaceChildren(frag) // swap in atomically (also clears a prior render)
        for (const [key, canvas] of fresh) snapshotPdfPage(key, canvas)
        host.style.transform = '' // a pinch preview, if one was up, is now the real thing
        const pending = pendingScroll.current
        if (pending && wrapRef.current) {
          pendingScroll.current = null
          const el = wrapRef.current
          let target: { left: number; top: number } | null = null
          if ('fallback' in pending) target = pending.fallback
          else {
            const page = host.children[pending.anchor.index]
            if (page) target = anchorScroll(el.getBoundingClientRect(), { left: el.scrollLeft, top: el.scrollTop }, page.getBoundingClientRect(), pending.anchor, pending.focal)
          }
          if (target) el.scrollTo(target)
        }
        setStatus('ready')
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setStatus('error')
        void diagnosePdfFailure(err, pdfWorkerUrl()).then((f) => { if (!cancelled) setFail(f) })
      })
    return () => { cancelled = true; release.current?.(); release.current = null }
    // setStatus/setFail are `useState` setters handed through usePdfLoad, so their identity is
    // stable and they never re-run this — they are listed only because the lint rule cannot see
    // through the hook's return object to know that.
  }, [url, width, zoom, attempt, setStatus, setFail])

  const doubleTapAt = (clientX: number, clientY: number) => {
    const r = wrapRef.current?.getBoundingClientRect()
    zoomTo(toggleZoom(zoomRef.current), r ? { x: clientX - r.left, y: clientY - r.top } : undefined)
  }
  // when the reader itself last answered a double TAP – a browser that does synthesise dblclick
  // from two touches must not toggle the zoom a second time
  const touchTapAt = useRef(0)
  const onDoubleClick = (e: React.MouseEvent) => {
    if (e.detail !== 0 && performance.now() - touchTapAt.current > 700) doubleTapAt(e.clientX, e.clientY)
  }

  // ctrl/⌘ + wheel zooms around the cursor (a plain wheel keeps scrolling); passive: false so the
  // browser's own page zoom stays out of it
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      zoomTo(stepZoom(zoomRef.current, e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP), { x: e.clientX - r.left, y: e.clientY - r.top })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // Pinch + double tap, on TOUCH events (14.09.2026; pointer events until then). ⚠️ The scroller
  // pans natively (touch-action: pan-x pan-y), and the moment the browser claims a two-finger
  // move as a pan it fires pointercancel and the pinch is gone – on an iPad none was ever
  // registered. Pointer events have no way to keep that pan from starting; a NON-passive
  // touchmove has: preventDefault while two fingers are down and neither the pan nor Safari's
  // page zoom get the gesture, while one finger keeps scrolling natively. The preview is a
  // transform on the page column; the release commits (re-renders crisp).
  //
  // The one-finger gestures (08.10.2026) are lib/tapDragZoom's – the same grammar, numbers and
  // all, as the Plan board and the Karte: a double tap toggles fit ↔ 2× as before, and a tap,
  // then press-and-drag zooms continuously about the FIRST tap (down = in, up = out), previewed
  // and committed like the pinch. Its second press is ours from touchstart on (preventDefault),
  // so the native scroll never starts under it. A phone does not reliably synthesise dblclick
  // from two touches, which is why the taps are counted here at all.
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    type Pt = { x: number; y: number }
    const pt = (t: Touch): Pt => ({ x: t.clientX, y: t.clientY })
    const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y)
    const local = (c: Pt): Pt => {
      const r = el.getBoundingClientRect()
      return { x: c.x - r.left, y: c.y - r.top }
    }
    const mid = (a: Pt, b: Pt): Pt => local({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
    /** a live preview of the column at `live` (rendered at `zoom`), about `focal` (scroller px) */
    const preview = (zoom: number, live: number, focal: Pt) => {
      const host = pagesRef.current
      if (!host) return
      host.style.transformOrigin = `${focal.x + el.scrollLeft}px ${focal.y + el.scrollTop}px`
      host.style.transform = `scale(${live / zoom})`
    }
    /** a preview ends: commit it (re-render crisp, the focal spot kept) or, unchanged, drop it */
    const settle = (zoom: number, live: number, focal: Pt) => {
      if (Math.abs(live - zoom) < 0.02) { if (pagesRef.current) pagesRef.current.style.transform = '' }
      else zoomTo(Math.round(live * 100) / 100, focal)
    }
    let pinch: { zoom: number; dist: number; mid: Pt; live: number } | null = null
    const taps = createTapDragZoom()
    let drag: { zoom: number; live: number; at: Pt } | null = null // the tap-and-drag's preview
    const sample = (t: Touch, e: TouchEvent): TapSample => ({ id: t.identifier, x: t.clientX, y: t.clientY, t: e.timeStamp, pointerType: 'touch' })
    const onTaps = (a: TapZoomAction | null) => {
      if (!a) return
      if (a.kind === 'zoomStep') { touchTapAt.current = performance.now(); doubleTapAt(a.at.x, a.at.y) }
      else if (a.kind === 'zoom') {
        drag ??= { zoom: zoomRef.current, live: zoomRef.current, at: local(a.at) }
        drag.live = clampZoom(drag.zoom * a.factor)
        preview(drag.zoom, drag.live, drag.at)
      } else if (a.kind === 'end' && drag) {
        const d = drag
        drag = null
        settle(d.zoom, d.live, d.at)
      }
    }
    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        // two fingers are the pinch's: a tap-drag in flight drops its preview, the pinch starts
        // from the zoom the column is rendered at
        taps.cancel()
        if (drag) { drag = null; if (pagesRef.current) pagesRef.current.style.transform = '' }
      }
      if (e.touches.length === 2) {
        e.preventDefault()
        const [a, b] = [pt(e.touches[0]), pt(e.touches[1])]
        pinch = { zoom: zoomRef.current, dist: dist(a, b), mid: mid(a, b), live: zoomRef.current }
      } else if (e.touches.length === 1 && e.changedTouches[0]) {
        const a = taps.down(sample(e.changedTouches[0], e))
        if (a) e.preventDefault() // the second press: no native scroll under the zoom
        onTaps(a)
      }
    }
    const onMove = (e: TouchEvent) => {
      if (pinch && e.touches.length >= 2) {
        e.preventDefault()
        pinch.live = pinchZoom(pinch.zoom, pinch.dist, dist(pt(e.touches[0]), pt(e.touches[1])))
        preview(pinch.zoom, pinch.live, pinch.mid)
        return
      }
      for (const t of Array.from(e.changedTouches)) {
        const a = taps.move(sample(t, e))
        if (a) { e.preventDefault(); onTaps(a) }
      }
    }
    const onEnd = (e: TouchEvent) => {
      if (pinch && e.touches.length < 2) {
        const g = pinch
        pinch = null
        settle(g.zoom, g.live, g.mid)
        return
      }
      if (e.type === 'touchcancel') { onTaps(taps.cancel()); return }
      for (const t of Array.from(e.changedTouches)) onTaps(taps.up(sample(t, e)))
    }
    const onGesture = (e: Event) => e.preventDefault() // Safari's own pinch/rotate of the page
    el.addEventListener('touchstart', onStart, { passive: false })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd)
    el.addEventListener('touchcancel', onEnd)
    el.addEventListener('gesturestart', onGesture)
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onEnd)
      el.removeEventListener('gesturestart', onGesture)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const P = appConfig.copy.pdf
  const strip = jumps != null && status !== 'error'
  const sections = jumps?.length ? jumps.map((j, i) => {
    const page = fillTemplate(P.page, { n: String(j.page + 1) })
    return { value: String(i), label: j.title ?? String(j.page + 1), title: j.title ? `${j.title} · ${page}` : page }
  }) : null
  const pick = (v: string) => { const j = jumps?.[Number(v)]; if (j) jumpTo(j.page) }
  const track = sections && <Segmented<string> tabs scroll ariaLabel={P.jumps} value={String(active)} onChange={pick} options={sections} />
  // the bytes are fetched before the share sheet opens: the loader stands in for the glyph meanwhile.
  // Worded, «Öffnen» (its name stays «Öffnen in …»; button sweep audit, owner pick 24, 17.11.2026):
  // a bare glyph at the end of a strip of worded section tabs
  const openIn = (
    <Button variant="quiet" className={s.openIn} disabled={sharing} aria-busy={sharing || undefined} aria-label={P.openIn} title={P.openIn}
      icon={sharing ? <ShellLoader /> : <Icon id="external" />}
      onClick={() => { setSharing(true); void sharePdf(url, fileName).catch(onShareFailed).finally(() => setSharing(false)) }}>
      {P.openInWord}
    </Button>
  )
  return (
    <div ref={rootRef} className={`${s.reader}${bare ? ` ${s.bare}` : ''}${strip && place === 'foot' ? ` ${s.withStrip}` : ''}`}>
      {status === 'ready' && <PdfStand url={url} />}
      <div ref={wrapRef} className={s.scroller} onDoubleClick={onDoubleClick}>
        {status !== 'ready' && (
          <div className={s.hint}>
            {status !== 'error' && <ShellLoader size="surface" />}
            <span>{status === 'error' ? P.failed : P.loading}</span>
            {fail && <PdfFailDetail fail={fail} reasonClass={s.reason} codeClass={s.code} />}
            {(status === 'error' || slow) && (
              <RetryButton label={P.retry} onClick={retry} />
            )}
          </div>
        )}
        <div ref={pagesRef} className={`${s.pages}${zoom > 1 ? ` ${s.zoomed}` : ''}`} />
      </div>
      {strip && place === 'dock' && (
        <PhoneTabBar<string> ariaLabel={P.jumps} value={String(active)} onChange={pick} options={sections ?? []} scroll end={openIn} />
      )}
      {row !== undefined && (
        <div className="wb-botleft">
          {row}
          {strip && place === 'row' && (
            <nav className="tps" aria-label={P.jumps}>{track}{openIn}</nav>
          )}
        </div>
      )}
      {strip && place === 'foot' && (
        <nav className={s.strip} aria-label={P.jumps}>
          <div className={s.bar}>{track}{openIn}</div>
        </nav>
      )}
    </div>
  )
}
