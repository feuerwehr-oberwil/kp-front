// «Üben» in the app: the clip player (UebenPlayer) full-screen over whatever is open – the home,
// an Einsatz, the help whose «Clip ansehen» opened it. A lazy chunk (App · UebenPlayerOverlay),
// mounted while lib/ueben/playerRequest holds a request. «Selbst ausprobieren» closes it and opens
// the practice Einsatz (App · openPractice).

import { appConfig } from '../../config/appConfig'
import { Overlay } from '../../lib/overlays'
import { UebenPlayer } from './UebenPlayer'
import s from './UebenPlayerOverlay.module.css'

export default function UebenPlayerOverlay({ start, onClose, onTry }: {
  start?: string
  onClose: () => void
  /** absent for a link session, which has no practice Einsatz */
  onTry?: () => void
}) {
  return (
    <Overlay open onClose={onClose} className={s.overlay} backdropClassName={s.scrim} ariaLabel={appConfig.copy.ueben.player.title} swipeToClose={false}>
      <UebenPlayer base={appConfig.ueben.clipsUrl} start={start} onClose={onClose}
        tryIt={onTry && { onClick: () => { onClose(); onTry() } }} />
    </Overlay>
  )
}
