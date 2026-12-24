import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { appConfig } from '../config/appConfig'
import { timeoutSignal } from './api'
import { TAFEL_ID, findForms, pageTitles, type BoardFormData, type FormAnno } from './boardForm'
import { isTemplatePage } from './boardTemplate'
import { isOnline, onReachable, subscribeOnline } from './connectivity'
import { jsonEqual } from './jsonEqual'
import { rowPhotos } from './verlauf'
import type { BoardAnno, BoardDoc, PlanDocument, TafelPhotoRef, TimelineEvent } from '../types'

/**
 * A PHOTO becomes a Tafel page (sweep 03.12.2026, finding 16, docs/board-templates.md ·
 * «Foto-Seiten»): the escape plan in the stairwell, photographed and drawn on like the Skizze.
 *
 * ⚠️ No new board kind and no schema bump. The page is an ordinary `form` anno on `board['tafel']`
 * (lib/boardForm) whose snapshot has ONE section of type `photo`, which names the picture by its
 * Verlauf row (and its media id when known) and never carries a URL. An older build keeps such a
 * page like any page with a section it does not know: listed by its title, synced, never dropped
 * (lib/boardTemplate · isUsableSection). The ink lives on a sheet of its own,
 * `board['tafel:foto:<pageId>']`, which an older build keeps without drawing it, so it never
 * lands on that build's Skizze or Rapport.
 *
 * The section is parsed HERE only: the TemplateSection union and the station template schema stay
 * as they are, so a station file can never contain a photo section.
 */

/** The built-in template a photo page comes from — the key of its print kind (lib/tafelPicks). */
export const PHOTO_TPL = { id: 'kp-foto', version: 1 } as const
const PHOTO_PAGE_ID = 'foto'
const PHOTO_SECTION_ID = 'foto'
/** The sheet a photo page's ink lives on. A Präsentationsmodus id must match
 *  `^[A-Za-z0-9_:.\-]{1,120}$` (backend/app/api/presentation.py), which lib/ids · newId fits. */
const SHEET_PREFIX = `${TAFEL_ID}:foto:`

export const photoSheetId = (pageId: string): string => `${SHEET_PREFIX}${pageId}`
export const isPhotoSheet = (planId: string): boolean => planId.startsWith(SHEET_PREFIX)

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The picture a photo page names, or null when the page is not a photo page. */
export function photoOf(form: BoardFormData): TafelPhotoRef | null {
  const [s]: readonly unknown[] = form.page.sections
  if (form.page.sections.length !== 1 || !isObj(s) || s.type !== 'photo' || typeof s.row !== 'string') return null
  if (s.media !== undefined && typeof s.media !== 'string') return null
  return { row: s.row, ...(typeof s.media === 'string' ? { media: s.media } : {}) }
}

export const isPhotoPage = (a: FormAnno): boolean => photoOf(a.form) !== null

/**
 * A fresh photo page. `photo.row` is the Verlauf row the picture is on; `photo.media` the media id,
 * when known at the add («aus dem Verlauf») – a camera page has none yet, its row holds exactly one
 * picture. `repeatable` gives «Foto», «Foto 2» … from lib/boardForm · pageTitles.
 */
export function newPhotoPage(photo: TafelPhotoRef, at: string): BoardFormData {
  const page: unknown = {
    id: PHOTO_PAGE_ID,
    title: appConfig.copy.tafel.photoTitle,
    repeatable: true,
    sections: [{ id: PHOTO_SECTION_ID, type: 'photo', row: photo.row, ...(photo.media ? { media: photo.media } : {}) }],
  }
  // the structural gate every synced snapshot passes (lib/boardForm · isFormData) – a photo page
  // passes it by construction, and this says so without a cast
  if (!isTemplatePage(page)) throw new Error('a photo page must pass the page gate')
  return { v: 1, tpl: { id: PHOTO_TPL.id, version: PHOTO_TPL.version, title: appConfig.copy.tafel.photoTitle }, page, at, values: {} }
}

/** The media id of one of this app's own media URLs («/api/media/<id>»), else null. */
export function mediaIdOf(url: string): string | null {
  return /^\/api\/media\/([0-9a-f-]+)$/i.exec(url)?.[1] ?? null
}

/** The rendition every device shows and caches, and the Rapport prints (backend · api/media ·
 *  GET /media/{id}/page): upright, at most 2200 px, never the original. */
export const photoPageUrl = (media: string): string => `/api/media/${media}/page`

/** The media id a page shows: its own, else its row's ONE uploaded picture. Null while the picture
 *  is not on the server (or the row is not here yet, or holds no single picture). */
export function photoMedia(photo: TafelPhotoRef, rows: readonly TimelineEvent[]): string | null {
  if (photo.media) return photo.media
  const row = rows.find((r) => r.id === photo.row)
  const pics = row ? rowPhotos(row) : []
  return pics.length === 1 ? mediaIdOf(pics[0]) : null
}

/** What a photo page shows: the rendition, the queued capture (`failed`: the server refused it, which
 *  the page says when this device cannot show it), or why neither is available – «wird hochgeladen» (the upload has not
 *  landed, or the row has not reached this device yet), «konnte nicht hochgeladen werden» (the
 *  media queue gave up, as the Verlauf row says), «fehlt» (the row holds no picture). */
export type PhotoBackground = { src: string } | { blob: Blob; failed?: true } | { state: 'pending' | 'failed' | 'missing' }

export function photoPageSrc(
  photo: TafelPhotoRef,
  rows: readonly TimelineEvent[],
  /** the media queue's state of a row (lib/useMediaQueue · statusOf) */
  statusOf: (rowId: string) => 'pending' | 'failed' | undefined,
  photoBlob?: (rowId: string) => Blob | undefined,
): PhotoBackground {
  const media = photoMedia(photo, rows)
  if (media) return { src: photoPageUrl(media) }
  const blob = photoBlob?.(photo.row)
  const failed = statusOf(photo.row) === 'failed'
  if (blob) return failed ? { blob, failed } : { blob }
  if (failed) return { state: 'failed' }
  const row = rows.find((r) => r.id === photo.row)
  return !row || rowPhotos(row).length ? { state: 'pending' } : { state: 'missing' }
}

/**
 * One synthetic plan document per LIVE photo page of the Tafel (`tafel` = `board['tafel']`): the
 * sheet its ink is drawn on. It joins the plan catalog so everything that looks a plan up by id
 * (navigation, Verlauf rows, the board, the scale) works; the consumers that list plans skip it
 * (`photo` set – the rail, the Rapport's «Pläne»). `code` names the page beside the Tafel
 * («Tafel · Foto 2»), so a place target or a placed Trupp never reads as a second «Tafel».
 * `code` is the Tafel's own (its catalog entry, data/demoIncident).
 */
export function photoPlanDocs(tafel: readonly BoardAnno[], code: string): PlanDocument[] {
  const titles = pageTitles(tafel)
  return findForms(tafel).flatMap((a) => {
    const photo = photoOf(a.form)
    if (!photo) return []
    const title = titles.get(a.id) ?? appConfig.copy.tafel.photoTitle
    return [{
      id: photoSheetId(a.id), code: `${code} · ${title}`, title, subtitle: '',
      // no imageUrl: that would send the picture into PdfViewport, the prewarm and the tile prefetch
      imageUrl: '', orientation: 'portrait' as const, icon: 'easel', photo, tafelPage: a.id,
    }]
  })
}

/** `photoPlanDocs`, one identity while the docs stay the same: the catalog it joins feeds memos
 *  and effects all over the workspace, and the Tafel's sheet changes with every Skizze stroke.
 *  `code` absent: no Tafel pages here (an Einsatz-Link session), so no photo sheets either. */
export function usePhotoPlanDocs(tafel: readonly BoardAnno[] | undefined, code: string | undefined): PlanDocument[] {
  const next = useMemo(() => (code && tafel ? photoPlanDocs(tafel, code) : []), [code, tafel])
  const [held, setHeld] = useState(next)
  if (held === next || jsonEqual(held, next)) return held
  setHeld(next)
  return next
}

/**
 * This device's Tafel page and the open sheet, kept together (Whiteboard). A photo page is drawn on
 * its OWN sheet, so going to a page may switch sheets: the returned `goPage` puts this device on
 * the page (`setPicked`, lib/tafelPages) and opens the page's sheet – a photo page's, every other
 * one on the Tafel's. And two picks made where the sheet could not be known:
 *  · a photo page picked while the Tafel's own sheet is open – ↶ bringing it back, the
 *    Präsentationsmodus following a presenter onto it (lib/tafelPages · setTafelPage), the rail's
 *    «Tafel» tile – opens its sheet; a layout effect, so the Skizze never paints in between;
 *  · a photo sheet opened from elsewhere (a Verlauf row, the keyboard) becomes this device's page.
 * `open` absent: no photo pages here (an Einsatz-Link session) – nothing switches.
 */
export function useTafelPhotoSheet({ activeId, photoPage, picked, setPicked, photoPageIds, open }: {
  /** the open sheet */
  activeId: string
  /** the photo page whose sheet is open (PlanDocument.tafelPage), if one is */
  photoPage: string | undefined
  /** the page this device picked (lib/tafelPages · useTafelPage), and the way to pick another */
  picked: string
  setPicked: (page: string) => void
  /** the Tafel's live photo pages */
  photoPageIds: ReadonlySet<string>
  open?: (planId: string) => void
}): (page: string) => void {
  const goPage = useCallback((page: string) => {
    setPicked(page)
    const sheet = photoPageIds.has(page) ? photoSheetId(page) : TAFEL_ID
    if (open && sheet !== activeId) open(sheet)
  }, [setPicked, photoPageIds, open, activeId])
  useLayoutEffect(() => {
    if (activeId === TAFEL_ID && open && photoPageIds.has(picked)) open(photoSheetId(picked))
  }, [activeId, open, photoPageIds, picked])
  useEffect(() => {
    if (photoPage && picked !== photoPage) setPicked(photoPage)
  }, [photoPage, picked, setPicked])
  return goPage
}

/** The Verlauf's uploaded pictures, newest first – what «Foto aus dem Verlauf» offers. Only server
 *  pictures: a page names a picture every device can fetch. */
export function uploadedPhotos(rows: readonly TimelineEvent[]): { row: string; media: string; url: string }[] {
  const out: { row: string; media: string; url: string; at: string }[] = []
  for (const r of rows) {
    for (const url of rowPhotos(r)) {
      const media = mediaIdOf(url)
      if (media) out.push({ row: r.id, media, url, at: r.at ?? '' })
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at)).map(({ at: _at, ...p }) => p)
}

/** the pauses before each new try of a rendition load that failed online */
export const PHOTO_RETRY_MS = [2_000, 5_000, 15_000] as const
/** the pauses before each quiet re-ask of a rendition that failed for good online – the last one
 *  repeats for as long as the page stays open */
export const PHOTO_PROBE_MS = [30_000, 60_000, 120_000] as const
/** how long one quiet re-ask may take before it counts as failed */
const PHOTO_PROBE_TIMEOUT_MS = 30_000

/** a photo page's load: its src, the tries it has had, how it failed for good, and its recoveries */
type PhotoLoad = { src: string | null; n: number; failed: 'offline' | 'online' | null; round: number }

/**
 * A photo page's rendition load and its retries (PhotoViewport). Online, a failed load is tried
 * again after a pause (`PHOTO_RETRY_MS`) – the rendition answers 503 while the server still renders
 * it – and only after the last try is it `broken`. Offline it is broken at once, until the network
 * comes back (the <img> was gone meanwhile, so that is a fresh load). A picture broken ONLINE gets
 * a fresh set of tries when the network or the server comes back (lib/connectivity · `online`,
 * `onReachable`), and when a quiet re-ask of the rendition answers (`PHOTO_PROBE_MS`): neither the
 * <img> nor the worker's fetch passes the API wrapper that notes the server unreachable, so a
 * rendition that answered 503 while every other request got through wakes nothing else – the page
 * is never stuck on it. `key` remounts the <img> for each try and
 * recovery, and for nothing else: a picture on screen stays when the network comes and goes; a new
 * src starts afresh. `onLoad`: the picture is there – an earlier failure is over.
 */
export function usePhotoLoad(src: string | null, online: boolean) {
  const [state, setState] = useState<PhotoLoad>({ src, n: 0, failed: null, round: 0 })
  const cur: PhotoLoad = state.src === src ? state : { src, n: 0, failed: null, round: state.round }
  // the pause before the next try of a src
  const [waiting, setWaiting] = useState<{ src: string; n: number; pause: number } | null>(null)
  useEffect(() => {
    if (!waiting) return
    const t = setTimeout(() => setState((s) => (s.src === waiting.src && s.n === waiting.n ? { ...s, n: s.n + 1 } : s)), waiting.pause)
    return () => clearTimeout(t)
  }, [waiting])
  useEffect(() => {
    const recover = () => {
      if (isOnline()) setState((s) => (s.failed === 'online' ? { ...s, n: 0, failed: null, round: s.round + 1 } : s))
    }
    const offReach = onReachable(recover)
    const offOnline = subscribeOnline(recover)
    return () => { offReach(); offOnline() }
  }, [])
  // failed for good online: ask the rendition again now and then, the message staying up meanwhile
  // (a plain fetch – the worker answers it from `tafel-pages` once the warming stored it)
  const stuck = !!src && cur.failed === 'online' && online
  useEffect(() => {
    if (!stuck || !src) return
    let live = true
    let t: ReturnType<typeof setTimeout> | undefined
    const ask = (i: number) => {
      t = setTimeout(() => {
        void fetch(src, { credentials: 'same-origin', signal: timeoutSignal(PHOTO_PROBE_TIMEOUT_MS) }).then((r) => r.ok, () => false).then((ok) => {
          if (!live) return
          if (!ok) { ask(Math.min(i + 1, PHOTO_PROBE_MS.length - 1)); return }
          setState((s) => (s.src === src && s.failed === 'online' ? { ...s, n: 0, failed: null, round: s.round + 1 } : s))
        })
      }, PHOTO_PROBE_MS[i])
    }
    ask(0)
    return () => { live = false; clearTimeout(t) }
  }, [stuck, src])
  const onError = () => {
    if (!src) return
    const pause = online && cur.n < PHOTO_RETRY_MS.length ? PHOTO_RETRY_MS[cur.n] : null
    if (pause === null) { setState({ ...cur, failed: online ? 'online' : 'offline' }); return }
    setState(cur)
    setWaiting({ src, n: cur.n, pause })
  }
  const onLoad = () => setState((s) => (s.src === src && s.failed ? { ...s, failed: null } : s))
  const broken = !!src && (cur.failed === 'online' || (cur.failed === 'offline' && !online))
  return { key: `${src}|${cur.n}|${cur.round}`, broken, offline: broken && cur.failed === 'offline', onError, onLoad }
}

/** The photo page a restore of the Tafel's sheet brings back: live in `to`, not in `from` (the
 *  sheet as it stood). The page a device lands on after its own ↶ / ↷ while the Plan is closed
 *  (workspace/usePlanStacks · planStepAt). */
export function photoPageBack(from: readonly BoardAnno[], to: readonly BoardAnno[]): string | undefined {
  const live = new Set(findForms(from).map((a) => a.id))
  return findForms(to).find((a) => isPhotoPage(a) && !live.has(a.id))?.id
}

/** `board` without the sheets of REMOVED photo pages (`live`: the live pages' sheets,
 *  photoPlanDocs). Their ink stays in the store, for ↶; nothing on them is offered – a Leitung in
 *  a Trupp's quick-picks. The same object when there is nothing to leave out. */
export function withoutGonePhotoSheets(board: BoardDoc, live: readonly PlanDocument[]): BoardDoc {
  const gone = Object.keys(board).filter((id) => isPhotoSheet(id) && !live.some((d) => d.id === id))
  if (!gone.length) return board
  return Object.fromEntries(Object.entries(board).filter(([id]) => !gone.includes(id)))
}

/** `withoutGonePhotoSheets`, the live pages read off the board's own Tafel – for a reader that has
 *  no plan catalog (lib/truppActions/lines: «Leitung zeigen»). */
export const withoutRemovedPhotoSheets = (board: BoardDoc): BoardDoc =>
  Object.keys(board).some(isPhotoSheet) ? withoutGonePhotoSheets(board, photoPlanDocs(board[TAFEL_ID] ?? [], TAFEL_ID)) : board

/** Whether a Trupp can be PLACED on this sheet from the Atemschutz: a photo page only once its
 *  picture is on the server – on an uploading, failed or missing one the Trupp would stand at the
 *  middle of a picture nobody can see yet. Every other sheet: yes. */
export const placeableSheet = (doc: PlanDocument, background: (photo: TafelPhotoRef) => PhotoBackground): boolean =>
  !doc.photo || 'src' in background(doc.photo)
