import { useCallback, useState } from 'react'
import { appConfig } from '../config/appConfig'
import { overDecodeLimit } from '../lib/imagePrep'
import { useOnline } from '../lib/useOnline'
import { usePhotoLoad, type PhotoBackground } from '../lib/tafelPhoto'
import s from './PhotoViewport.module.css'

/**
 * A Tafel photo page's picture under the ink (lib/tafelPhoto, docs/board-templates.md ·
 * Foto-Seiten) – the photo twin of PdfViewport: a board child that fills the board, which the
 * Whiteboard sizes from the aspect this reports (`onAspect`, h/w – useMeasuredSheet), so ink is
 * stored 0..1 of the same upright bitmap the Rapport prints.
 *
 * A queued capture uses its prepared bytes until the server rendition loads.
 * A viewer's media is network-only (public/sw-media-cache.js): offline, a picture it never
 * fetched says «nicht offline verfügbar», and the load is tried again when the network returns.
 * Online, a failed load is tried again a few times (lib/tafelPhoto · usePhotoLoad) – the
 * rendition answers 503 while the server still renders it – and only then says «konnte nicht
 * geladen werden», asking quietly again now and then until the picture is there.
 */
export function PhotoViewport({ bg, onAspect }: { bg: PhotoBackground; onAspect: (hOverW: number, serverSrc: string | null) => void }) {
  const T = appConfig.copy.tafel
  const src = 'src' in bg ? bg.src : null
  const blob = 'blob' in bg ? bg.blob : null
  // Keep the mounted local image beneath the rendition until its load event.
  const [held, setHeld] = useState(blob)
  if (blob && !held) setHeld(blob)
  // A queued picture that this browser cannot decode, or that is over the pixel limit (lib/imagePrep):
  // the page waits for the server's rendition.
  const [unreadable, setUnreadable] = useState<Blob | null>(null)
  const local = held === unreadable ? null : held
  const attachLocal = useCallback((node: HTMLImageElement | null) => {
    if (!node || !local) return
    let url: string | undefined
    let alive = true
    void overDecodeLimit(local).then((tooLarge) => {
      if (!alive) return
      if (tooLarge) setUnreadable(local)
      else node.src = url = URL.createObjectURL(local)
    })
    return () => { alive = false; if (url) URL.revokeObjectURL(url) }
  }, [local])
  const load = usePhotoLoad(src, useOnline())
  const words = 'state' in bg ? (bg.state === 'failed' ? T.photoFailed : bg.state === 'missing' ? T.photoMissing : T.photoPending)
    : 'blob' in bg ? (bg.failed ? T.photoFailed : T.photoPending) : load.broken ? (load.offline ? T.photoOffline : T.photoLoadFailed) : null
  return (
    <>
      {local && <img className={s.photo} ref={attachLocal} alt="" draggable={false}
        onLoad={e => { const i = e.currentTarget; if (i.naturalWidth) onAspect(i.naturalHeight / i.naturalWidth, null) }}
        onError={() => setUnreadable(local)} />}
      {src && !load.broken && (
        <img key={load.key} className={s.photo} src={src} style={local ? { visibility: 'hidden' } : undefined} alt="" draggable={false}
          onLoad={(e) => { load.onLoad(); setHeld(null); const i = e.currentTarget; if (i.naturalWidth > 0) onAspect(i.naturalHeight / i.naturalWidth, src) }}
          onError={load.onError} />
      )}
      {words && !local && <div className="wb-blank-hint" data-testid="tafel-photo-state">{words}</div>}
    </>
  )
}
