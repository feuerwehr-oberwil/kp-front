import { useState } from 'react'
import { appConfig } from '../config/appConfig'
import { useOnline } from '../lib/useOnline'
import type { PhotoBackground } from '../lib/tafelPhoto'
import s from './PhotoViewport.module.css'

/**
 * A Tafel photo page's picture under the ink (lib/tafelPhoto, docs/board-templates.md ·
 * Foto-Seiten) – the photo twin of PdfViewport: a board child that fills the board, which the
 * Whiteboard sizes from the aspect this reports (`onAspect`, h/w – useMeasuredSheet), so ink is
 * stored 0..1 of the same upright bitmap the Rapport prints.
 *
 * ⚠️ Only ever the server's rendition (`/api/media/<id>/page`, ≤ 2200 px): never the original,
 * never a local camera file (the 31.08. crash class – a page shows on EVERY device). While the
 * picture is not on the server the page says why instead, in the blank sheet's quiet hint.
 * A viewer's media is network-only (public/sw-media-cache.js): offline, a picture it never
 * fetched says «nicht offline verfügbar», and the load is tried again when the network returns.
 */
export function PhotoViewport({ bg, onAspect }: { bg: PhotoBackground; onAspect: (hOverW: number) => void }) {
  const T = appConfig.copy.tafel
  const online = useOnline()
  // the src whose load failed, and whether that was offline – a new src, or the network coming
  // back, is a fresh try (the <img> is keyed on both)
  const [failed, setFailed] = useState<{ src: string; offline: boolean } | null>(null)
  const src = 'src' in bg ? bg.src : null
  const broken = !!src && failed?.src === src && !(failed.offline && online)
  const words = 'state' in bg ? (bg.state === 'failed' ? T.photoFailed : bg.state === 'missing' ? T.photoMissing : T.photoPending)
    : broken ? (failed?.offline ? T.photoOffline : T.photoLoadFailed) : null
  return (
    <>
      {src && !broken && (
        <img key={`${src}|${online}`} className={s.photo} src={src} alt="" draggable={false}
          onLoad={(e) => { const i = e.currentTarget; if (i.naturalWidth > 0) onAspect(i.naturalHeight / i.naturalWidth) }}
          onError={() => setFailed({ src, offline: !online })} />
      )}
      {words && <div className="wb-blank-hint" data-testid="tafel-photo-state">{words}</div>}
    </>
  )
}
