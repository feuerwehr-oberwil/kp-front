import type { ReactNode } from 'react'
import { ListRow } from './ListRow'
import { ShellLoader } from './ShellLoader'
import { Icon } from '../lib/icons'
import { appConfig } from '../config/appConfig'
import { shortAddress } from '../lib/deploymentConfig'
import { kpRueckRef } from '../lib/historyGroups'

// THE row of an Einsatz in a list (duck sweep LISTS.2, 17.11.2026). An Einsatz was drawn four
// ways – the Einsatz menu, «Alle Einsätze», the Meldeleiste and the standing link's chooser – and
// «Alle Einsätze» had lost the red Atemschutz word the menu shows, so the one Einsatz with an
// overdue Trupp looked calm there. One anatomy now, the menu's (AppMenuRows · `.ip-menu-row`
// keeps its own dense container but reads the same pieces in the same order):
//
//   name  [ÜBUNG] [ABGESCHLOSSEN]        ← the tags BESIDE the name: a long name ellipsises,
//   KP Rück · Einsatz 14 · Schlossgasse 9   the word «Übung» must not be what gets cut off;
//                                           the bold origin only on a KP Rück hand-over
//   Mo., 16.11. · seit 23:58 · 42 min    ← `when`, the caller's (a list of any age needs the day)
//   ⚠ Atemschutz-Alarm                   ← lib/foreignAlarm · foreignMark, red, under the place
//
// The place is `shortAddress` – THE short form (the own Gemeinde left off), «ohne Ort» without
// one. A `ListRow`, so › says the tap opens the Einsatz.

/** What the row reads from an Einsatz – an `IncidentMeta`, or the standing link's candidate. */
export interface EinsatzRowFacts {
  title: string
  address: string | null
  is_exercise: boolean
  is_archived?: boolean
  /** the sender (`IncidentMeta.source`) and its own Einsatz number: a KP Rück hand-over leads
   *  the place with «KP Rück · Einsatz 14» – the number the KP says on the radio, and the one
   *  thing that tells three «Wasser im Keller» of one storm night apart (lib/historyGroups ·
   *  kpRueckRef, mock pick kpf-05 A) */
  source?: string
  source_number?: string | null
  kp_rueck_numbers?: string[]
}

/** The hatched «Übung» tag – the one Übung mark (13-incident · `.ip-badge-exercise`). */
export const ExerciseTag = () => <span className="ip-badge ip-badge-exercise">{appConfig.copy.exerciseBadge}</span>

export function EinsatzRow({ incident: i, when, alarm, tag, onClick, disabled, busy, className }: {
  incident: EinsatzRowFacts
  /** the time line under the place – «Mo., 16.11. · seit 23:58 · 42 min», «10:42» */
  when?: ReactNode
  /** the red Atemschutz word (lib/foreignAlarm · foreignMark); null when nothing is at the alarm tier */
  alarm?: { word: string; names: string } | null
  /** a word beside the title that marks this row among the others (the Einsatz-Link's «Erster
   *  Einsatz», link/LinkApp) */
  tag?: string
  onClick: () => void
  disabled?: boolean
  /** this row was tapped and is opening */
  busy?: boolean
  className?: string
}) {
  const origin = kpRueckRef(i)
  return (
    <ListRow className={className} onClick={onClick} disabled={disabled || busy} aria-busy={busy || undefined} end={busy ? <ShellLoader /> : undefined}
      title={(
        <span className="einsatz-row-title">
          <span className="einsatz-row-name" title={i.title}>{i.title}</span>
          {i.is_exercise && <ExerciseTag />}
          {i.is_archived && <span className="ip-badge ip-badge-arch">{appConfig.copy.history.statusArchived}</span>}
          {tag && <span className="ip-badge ip-badge-tag">{tag}</span>}
        </span>
      )}
      sub={origin
        ? <><strong className="einsatz-row-origin">{origin}</strong>{' · '}{shortAddress(i.address) ?? appConfig.copy.history.noLocation}</>
        : shortAddress(i.address) ?? appConfig.copy.history.noLocation}>
      {when && <span className="list-row-sub einsatz-row-when">{when}</span>}
      {alarm && <span className="einsatz-row-alarm" title={alarm.names}><Icon id="warn" />{alarm.word}</span>}
    </ListRow>
  )
}
