import { useState } from 'react'
import { appConfig } from '../config/appConfig'
import { Icon } from '../lib/icons'
import { Sheet } from '../lib/overlays/Sheet'
import type { BuildingEarlier } from '../lib/api/building'
import { agoWords, earlierMatch, earlierName } from '../lib/buildingCard'
import { ListRow } from './ListRow'
import s from './EarlierIncident.module.css'

/**
 * «Hier schon im Einsatz» in the Gebäude card: one row with date, Stichwort and how sure the place
 * is. A tap opens the sheet: date and Stichwort first, then the Kurzbericht of that Rapport. The
 * Kurzbericht is in the card's own answer, so the sheet opens without a network.
 */
export function EarlierIncident({ earlier }: { earlier: BuildingEarlier }) {
  // the moment of the tap («vor 4 Monaten» counts from it); null = closed
  const [openedAt, setOpenedAt] = useState<number | null>(null)
  const C = appConfig.copy.building
  const match = earlierMatch(earlier)
  return (
    <>
      <ListRow className={s.row} lead={<Icon id="verlauf" />} title={C.earlierTitle} sub={`${earlierName(earlier)} · ${match}`}
        aria-haspopup="dialog" onClick={() => setOpenedAt(Date.now())} />
      <Sheet open={openedAt !== null} onClose={() => setOpenedAt(null)} title={C.earlierTitle} fit>
        <div>
          <div className={s.name}>{earlierName(earlier)}</div>
          <div className={s.sub}>{[match, earlier.address, openedAt !== null && agoWords(earlier.started_at, openedAt)].filter(Boolean).join(' · ')}</div>
        </div>
        <div>
          <div className={s.head}>{appConfig.copy.preflight.summaryLabel}</div>
          {earlier.summary ? <p className={s.text}>{earlier.summary}</p> : <p className={s.none}>{C.earlierNoSummary}</p>}
        </div>
      </Sheet>
    </>
  )
}
