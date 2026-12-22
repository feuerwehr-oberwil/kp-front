import { appConfig } from '../config/appConfig'
import { Sheet } from '../lib/overlays'
import { thumbUrl } from '../lib/mediaUrl'
import { EmptyState } from './EmptyState'
import s from './TafelPhotoPicker.module.css'

/**
 * «+ Seite › Foto aus dem Verlauf» (lib/tafelPhoto): the Verlauf's UPLOADED pictures, newest
 * first; a tap makes that picture a Tafel page. ⚠️ Server thumbnails only (lib/mediaUrl ·
 * thumbUrl), never the originals – a grid of full pictures is the 31.08. crash. A picture still
 * on its way up is not offered: a page names a picture every device can fetch.
 */
export function TafelPhotoPicker({ photos, onPick, onClose }: {
  /** lib/tafelPhoto · uploadedPhotos */
  photos: readonly { row: string; media: string; url: string }[]
  onPick: (p: { row: string; media: string }) => void
  onClose: () => void
}) {
  const T = appConfig.copy.tafel
  return (
    <Sheet open onClose={onClose} fit title={T.photoVerlauf}>
      {photos.length ? (
        <div className={s.grid}>
          {photos.map((p) => (
            <button key={`${p.row}/${p.media}`} type="button" className={s.pick} aria-label={T.photoVerlauf}
              onClick={() => onPick({ row: p.row, media: p.media })}>
              <img src={thumbUrl(p.url)} alt="" draggable={false} />
            </button>
          ))}
        </div>
      ) : <EmptyState icon="photo" title={T.photoNone} />}
    </Sheet>
  )
}
