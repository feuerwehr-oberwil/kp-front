// The app's camera screen for a QR code with a link: the station's on the first start (StationDoor),
// a member's personal one (crew/Door).
import { IconButton } from '../components/Button'
import { stationCopy as C } from '../config/copy/de/station'
import { Icon } from '../lib/icons'
import { useQrCamera } from '../lib/useQrCamera'
import s from './station.module.css'

/** `accepts` says which links count: any of the station (the poster, a shared Einsatz, the QR on its
 *  website) or a member's personal one. */
export function StationScan({ accepts, onCode, onBack }: { accepts: (link: string) => boolean; onCode: (text: string) => void; onBack: () => void }) {
  const { videoRef, phase } = useQrCamera((texts) => {
    const link = texts.find((text) => /^https?:\/\//i.test(text) && accepts(text))
    if (link) onCode(link)
  })
  const state = phase === 'starting' ? C.scanStarting : phase === 'denied' ? C.scanDenied : phase === 'nocam' ? C.scanNoCamera : ''
  return (
    <div className={s.scan}>
      <div className={s.scanHead}>
        <IconButton label={C.back} variant="secondary" onClick={onBack}><Icon id="chevron-left" /></IconButton>
        <h1 className={s.title}>{C.scanTitle}</h1>
      </div>
      <video ref={videoRef} className={s.video} playsInline muted />
      <p className={s.scanText} role="status">{state || C.scanHint}</p>
    </div>
  )
}
