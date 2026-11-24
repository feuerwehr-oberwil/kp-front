// «Üben»: the practice Einsatz's own small card – what the sandbox is, and its two ways out behind
// ⋯: «Neu beginnen» (an empty sandbox again) and «Übungsplatz verlassen». The practice Einsatz is a
// sandbox to try things out (owner, 24.11.2026): it starts empty, it has no tasks and no checks.
//
// Mounted by IncidentWorkspace on the practice Einsatz only (lib/practice), as a lazy chunk.
// `data-ueben-card` is what the scripted recordings hide.

import { appConfig } from '../../config/appConfig'
import { Icon } from '../../lib/icons'
import { Menu } from '../../lib/overlays'
import { confirmDialog } from '../../lib/ui'
import { resetPractice } from '../../lib/practice/practiceMode'
import { leavePractice } from '../../lib/practice/practiceSeed'
import { IconButton } from '../Button'
import s from './Ueben.module.css'

export default function UebenCard({ hidden }: {
  /** the palette is up – the one place the next tap goes, which the card would cover */
  hidden: boolean
}) {
  const C = appConfig.copy.ueben
  // «Neu beginnen» retires the practice Einsatz and boots onto a fresh, empty one
  const restart = async () => {
    const ok = await confirmDialog({ title: C.restartTitle, message: C.restartMessage, confirmLabel: C.restartConfirm, danger: true })
    if (!ok) return
    resetPractice()
    window.location.reload()
  }
  return (
    <div className={s.card} hidden={hidden} data-ueben-card>
      <div className={s.title}>{C.idleTitle}</div>
      <p className={s.task}>{C.idleText}</p>
      <div className={s.actions}>
        <span className={s.grow} />
        {/* the app's menu skin (13-incident · .rp-print-menu, the Rapport's and the Trupps' ⋯ menus) */}
        <Menu
          trigger={<IconButton label={C.more} variant="secondary"><Icon id="more" /></IconButton>}
          items={[
            { label: C.restart, onClick: () => void restart(), danger: true },
            { label: C.leave, onClick: leavePractice },
          ]}
          side="top" popupClassName="rp-print-menu" itemClassName={() => 'rp-print-menu-item'}
        />
      </div>
    </div>
  )
}
