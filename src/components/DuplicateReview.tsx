// «Ist das derselbe Einsatz?» – the review of an Einsatz opened offline that the server holds
// because a running one may be the same event (lib/api/localIncidents, backend
// app/incident_duplicates; field test 21.12.2026, owner pick «Vor dem Senden prüfen»).
//
// Mounted once by App. Three ways on, and none merges, re-keys or drops anything:
//   «Zuordnung prüfen»               opens the server's Einsatz; the offline one stays held
//   «Als eigenen Einsatz abgleichen» publishes it beside the matches ON SCREEN – the consent
//                                    names exactly those, a later match asks again
//   «Später klären»                  closes the sheet; the Meldeleiste row stands until a decision
// The sheet of the Einsatz on screen opens by itself until it is closed once per app start.
import { useState, useSyncExternalStore } from 'react'
import { appConfig } from '../config/appConfig'
import { heldCreates, publishSeparately, subscribeCreates, type DuplicateMatch, type HeldCreate } from '../lib/api/localIncidents'
import { shortAddress } from '../lib/deploymentConfig'
import { fillTemplate, formatTime, timeOfDay } from '../lib/format'
import { Icon } from '../lib/icons'
import type { IncidentMeta } from '../lib/incidents'
import { Sheet, SheetClose } from '../lib/overlays'
import { toast } from '../lib/ui'
import { useIsPhone } from '../lib/useIsPhone'
import { useMeldung } from '../lib/useMeldung'
import { useUnsentRows } from '../lib/useUnsentRows'
import { Button } from './Button'
import { ExerciseTag } from './EinsatzRow'
import { ShellLoader } from './ShellLoader'
import s from './DuplicateReview.module.css'

/** Held Einsätze whose sheet was closed since the page loaded. In memory on purpose: a restart
 *  asks once more, and after «Später klären» the Meldeleiste row is the way back. */
const closed = new Set<string>()

const clock = (iso: string) => timeOfDay(formatTime(new Date(iso)))

export function DuplicateReview({ activeId, onOpenIncident, onPublished }: {
  /** the Einsatz on screen: its own review opens by itself */
  activeId: string | null
  /** «Zuordnung prüfen»: open the server's Einsatz */
  onOpenIncident: (incident: IncidentMeta) => void
  /** a separate Einsatz reached the server: the list has a new row */
  onPublished: () => void
}) {
  const held = useSyncExternalStore(subscribeCreates, heldCreates)
  // the row's «Klären» picks a sheet by hand; `closed` changes outside React, hence the repaint
  const [picked, setPicked] = useState<string | null>(null)
  const [, repaint] = useState(0)
  const open = held.find((h) => h.incident.id === picked)
    ?? held.find((h) => h.incident.id === activeId && !closed.has(h.incident.id))
  const close = () => {
    if (open) closed.add(open.incident.id)
    setPicked(null)
    repaint((n) => n + 1)
  }
  const phone = useIsPhone()
  const here = phone ? appConfig.copy.duplicateReview.herePhone : appConfig.copy.duplicateReview.hereTablet
  return (
    <>
      {held.map((h) => <HeldMeldung key={h.incident.id} held={h} here={here} onReview={() => setPicked(h.incident.id)} />)}
      {open && (
        <ReviewSheet
          key={open.incident.id}
          held={open}
          here={here}
          onClose={close}
          onOpenIncident={(m) => { close(); onOpenIncident(m) }}
          onPublished={onPublished}
        />
      )}
    </>
  )
}

/** The row that stands until the decision – the way back after «Später klären», on every screen. */
function HeldMeldung({ held, here, onReview }: { held: HeldCreate; here: string; onReview: () => void }) {
  const C = appConfig.copy.duplicateReview
  useMeldung({
    id: `duplicate-review:${held.incident.id}`,
    kind: 'session',
    tone: 'warn',
    icon: 'cloud-off',
    title: C.title,
    sub: fillTemplate(C.rowSub, { title: held.incident.title, here }),
    wrap: true,
    actions: [{ label: C.rowAction, primary: true, onClick: onReview }],
  })
  return null
}

function ReviewSheet({ held, here, onClose, onOpenIncident, onPublished }: {
  held: HeldCreate
  here: string
  onClose: () => void
  onOpenIncident: (match: DuplicateMatch) => void
  onPublished: () => void
}) {
  const C = appConfig.copy.duplicateReview
  const { incident, matches } = held
  const rows = useUnsentRows(incident.id)
  const [busy, setBusy] = useState(false)
  // the consent was not taken: the server named a match this comparison had not shown
  const [asked, setAsked] = useState<readonly string[] | null>(null)
  const grew = asked !== null && matches.some((m) => !asked.includes(m.id))
  const separate = async () => {
    setBusy(true)
    setAsked(matches.map((m) => m.id))
    const outcome = await publishSeparately(incident.id)
    setBusy(false)
    if (outcome === 'published') {
      toast(C.separateDone, { icon: 'check' })
      onPublished()
    } else if (outcome !== 'held') {
      // the act leads, a transport failure's reason goes into it in brackets (lib/actFailed)
      const failed = fillTemplate(C.separateFailed, { here })
      toast(outcome === 'unreached' ? failed.replace(' – ', ` (${appConfig.copy.errors.serverUnreachable}) – `) : failed, { tone: 'warn', icon: 'warn' })
    }
  }
  const [only] = matches
  const lede = matches.length > 1 ? fillTemplate(C.ledeMany, { n: matches.length }) : only?.auto_opened ? C.ledeAlarm : C.ledeOther
  return (
    <Sheet open onClose={onClose} fit title={<><span className={s.kicker}>{C.kicker}</span>{C.title}</>}>
      <p className={s.lede}>{lede}</p>
      <div className={s.cards}>
        <article className={s.card}>
          <header className={s.cardHead}>
            <span className="ip-badge ip-badge-todo"><Icon id="cloud-off" />{fillTemplate(C.localTag, { here })}</span>
            <time className={s.time} dateTime={incident.started_at}>{clock(incident.started_at)}</time>
          </header>
          <h3 className={s.name}>{incident.title}{incident.is_exercise && <ExerciseTag />}</h3>
          <p className={s.place}>{shortAddress(incident.address) ?? appConfig.copy.history.noLocation}</p>
          {!!rows && <p className={s.fact}>{rows === 1 ? C.entriesOne : fillTemplate(C.entriesMany, { n: rows })}</p>}
        </article>
        {matches.map((m) => {
          const facts = [m.divera_id != null && fillTemplate(C.serverNumber, { n: m.divera_id }), m.has_alarm_text && appConfig.copy.intake.alarmMessage].filter(Boolean)
          return (
            <article key={m.id} className={s.card}>
              <header className={s.cardHead}>
                <span className="ip-badge ip-badge-arch">
                  {m.auto_opened && <Icon id="bell" />}
                  {m.source === 'divera' ? C.serverTagDivera : C.serverTag}
                </span>
                <time className={s.time} dateTime={m.started_at}>{clock(m.started_at)}</time>
              </header>
              <h3 className={s.name}>{m.title}{m.is_exercise && <ExerciseTag />}</h3>
              <p className={s.place}>{shortAddress(m.address) ?? appConfig.copy.history.noLocation}</p>
              {facts.length > 0 && <p className={s.fact}>{facts.join(' · ')}</p>}
              {matches.length > 1 && (
                <Button className={s.openOne} disabled={busy} onClick={() => onOpenIncident(m)}>{appConfig.copy.intake.alarmOpen}<Icon id="chevron" /></Button>
              )}
            </article>
          )
        })}
      </div>
      <p className={s.notice} role={grew ? 'alert' : undefined}>
        <Icon id="warn" />
        <span>{grew ? C.noticeNewMatch : fillTemplate(C.notice, { here })}</span>
      </p>
      <div className={s.actions}>
        {matches.length === 1 && only && (
          <Button variant="primary" size="lg" block disabled={busy} onClick={() => onOpenIncident(only)}>{C.review}<Icon id="chevron" /></Button>
        )}
        <Button size="lg" block disabled={busy} aria-busy={busy} onClick={() => void separate()}>
          {busy ? <><ShellLoader />{C.separateBusy}</> : C.separate}
        </Button>
        <SheetClose className="ip-btn quiet lg block">{C.later}</SheetClose>
      </div>
    </Sheet>
  )
}
