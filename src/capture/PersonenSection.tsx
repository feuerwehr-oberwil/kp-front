// One tap sets the initial location. A recorded name only expands, so a second tap
// can never check someone out or erase an earlier block.

import { useState, type Dispatch, type SetStateAction } from 'react'
import { appConfig } from '../config/appConfig'
import { fillTemplate, fmtWhen, formatTime } from '../lib/format'
import { Icon } from '../lib/icons'
import { Button, IconButton } from '../components/Button'
import { EmptyState } from '../components/EmptyState'
import { SearchField } from '../components/SearchField'
import { confirmDialog, toast } from '../lib/ui'
import c from '../components/SurfaceControls.module.css'
import { cx } from '../lib/cx'
import { DateTimeField } from '../components/TimeField'
import { keepEndAfterStart, keepStartBeforeEnd } from '../lib/abschluss'
import { intervalsOf, isPresent } from '../lib/attendanceIntervals'
import { ortOf } from '../lib/attendanceOrt'
import type { AttendanceEntry } from '../types'
import type { Workspace } from '../lib/incidents'
import { serverNow } from '../lib/serverClock'
import { attendanceTimeIssue, returnTimeConflict, type AttendanceTarget, type CaptureAction, type CapturePerson } from '../lib/captureClient'

/**
 * Where a corrected «von»/«bis» on a person's row lands: the instant the picker showed, kept as
 * the operator's answer — only the ordering guard survives it, so a presence block can never end
 * before it starts (a reversed block renders as nothing and counts zero minutes on the Rapport,
 * and the poster has no sheet that would show it). The guard steps the DAY, and the field then
 * shows the date it stepped to.
 */
const personTimeIso = (iso: string, edge: 'from' | 'to', block: { from?: string; to?: string }): string => {
  if (edge === 'to') return block.from ? keepEndAfterStart(block.from, iso) : iso
  return block.to ? keepStartBeforeEnd(iso, block.to) : iso
}

type Props = {
  alarm: string
  undo?: () => void
  /** the Einsatz' own days, for a clock that may fall on another one (CaptureApp · zeitDays) */
  zeitDays: Date[]
  busy: boolean
  attendance: Record<string, AttendanceEntry>
  rosterIds: ReadonlySet<string>
  filteredRoster: CapturePerson[]
  presentCount: number
  recordedCount: number
  search: string
  setSearch: (v: string) => void
  onlyRecorded: boolean
  setOnlyRecorded: Dispatch<SetStateAction<boolean>>
  /** the typed name, offered as a Gast while nobody listed answers it ('' = no offer) */
  guestOffer: string
  addGuest: (name: string) => Promise<void>
  run: (action: CaptureAction) => Promise<Workspace | null>
}

// A row includes independent time, location and departure controls. ListRow would
// put interactive buttons inside a single click target.
export function PersonenSection({
  alarm, undo, zeitDays, busy, attendance, rosterIds, filteredRoster, presentCount,
  recordedCount, search, setSearch, onlyRecorded, setOnlyRecorded, guestOffer, addGuest, run,
}: Props) {
  const C = appConfig.copy.capture
  const A = appConfig.copy.anwesenheit
  const [expanded, setExpanded] = useState<string | null>(null)

  // As in the app's Anwesenheit: people are found by typing one name after the other, so a tap out of
  // a search hands the field back, empty and focused. Inside the tap, or the phone's keys go down.
  const [searchField, setSearchField] = useState<HTMLInputElement | null>(null)
  const nextSearch = () => {
    if (!search) return
    setSearch('')
    searchField?.focus()
  }

  // Bind the action to the exact record on screen, including across a confirmation or retry.
  const change = async (p: CapturePerson, target: AttendanceTarget) => {
    const name = p.display_name
    if (target === 'remove' && !await confirmDialog({
      title: fillTemplate(C.removePerson, { name }), message: C.removeConsequence,
      confirmLabel: C.removeAttendance, danger: true,
    })) return
    setExpanded(null)
    if (target !== 'remove') nextSearch()
    await run({ kind: 'setAttendance', personId: p.id, name, target, expected: attendance[p.id], vonIso: alarm })
  }

  return (
    <section className="cv-page cv-attendance" data-step="anwesenheit">
      <div className="cv-page-title">
        <h2>{C.sectionPersonen}</h2>
        <span>{fillTemplate(C.presentCount, { n: presentCount })}</span>
        <IconButton label={A.undoTap} disabled={busy || !undo} onClick={() => { setExpanded(null); undo?.() }}>
          <Icon id="undo" />
        </IconButton>
      </div>
      <div className="cv-search-row cv-sticky-search">
        <SearchField ref={setSearchField} className="cv-search" placeholder={C.searchName} aria-label={C.searchName} value={search} onChange={(value) => { setExpanded(null); setSearch(value) }} />
        {/* Keep an active filter reachable even after the last recorded person is removed. */}
        {(recordedCount > 0 || onlyRecorded) && (
          <button type="button" className={cx(c.iconBtn, onlyRecorded && c.iconBtnOn)}
            aria-pressed={onlyRecorded} onClick={() => setOnlyRecorded((v) => !v)}>
            <Icon id="check" />
            <span className={c.word}>{C.filterRecorded}</span>
          </button>
        )}
      </div>
      <p className="cv-start"><Icon id="clock" />{fillTemplate(C.startHint, { t: formatTime(new Date(alarm)) })}</p>
      <div className="cv-people">
        {filteredRoster.length === 0 && !guestOffer && (onlyRecorded
          ? <p className="no-hits">{appConfig.copy.filterNoHits}</p>
          : <EmptyState icon="people" title={C.emptyRoster} />)}
        {filteredRoster.map((p) => {
          const a = attendance[p.id]
          const here = isPresent(a)
          const station = here && ortOf(a) === 'station'
          const blocks = intervalsOf(a)
          const cur = blocks[blocks.length - 1]
          const open = expanded === p.id
          const timeIssue = open && a ? attendanceTimeIssue(a, serverNow()) : null
          const toggle = () => setExpanded(open ? null : p.id)
          const name = <span className="cv-person-name">{p.display_name}
            {!rosterIds.has(p.id) && <span className="ip-badge ip-badge-arch">{A.guestBadge}</span>}
          </span>
          const action = (target: AttendanceTarget, label: string, icon: string) => (
            <Button disabled={busy} aria-label={`${label} – ${p.display_name}`} icon={<Icon id={icon} />}
              onClick={() => { void change(p, target) }}>{label}</Button>
          )
          const locations = <>
            {!station && action('station', A.ortStation, 'station')}
            {(!here || station) && action('scene', A.ortScene, 'pin')}
          </>
          return (
            <div key={p.id} className={cx('cv-person-row', here && 'present', a && !here && 'left')}>
              {!a ? <>{name}<div className="cv-locations">{locations}</div></> : (
                <>
                  <button type="button" className="cv-person" onClick={toggle} aria-expanded={open}>
                    {name}
                    <span className="cv-person-state">
                      <Icon id={!here ? 'arrow' : station ? 'station' : 'pin'} />
                      {!here ? C.stateLeft : station ? C.inStation : A.ortScene}
                    </span>
                    {here && <Icon className="chev" id="chevron-down" />}
                  </button>
                  {/* Show and edit the latest block only. «Wieder da» preserves all earlier blocks. */}
                  <DateTimeField className="cv-person-time" stacked={here ? C.von : C.bis}
                    ariaLabel={fillTemplate(C.personTime, { edge: here ? C.von : C.bis, name: p.display_name })}
                    value={here ? cur?.from : cur?.to} disabled={busy} required days={zeitDays}
                    onCommit={(picked) => {
                      if (!picked) return
                      const iso = personTimeIso(picked, here ? 'from' : 'to', cur ?? {})
                      const index = blocks.length - 1
                      const earliest = here ? returnTimeConflict(a, index, iso) : null
                      if (earliest !== null) {
                        const t = fmtWhen(new Date(earliest).toISOString())
                        toast(fillTemplate(C.returnEarliest, { t }), { icon: 'warn', tone: 'fail' })
                        return
                      }
                      const patch = here ? { from: iso } : { to: iso }
                      void run({ kind: 'setTimes', personId: p.id, expected: a, index, ...patch })
                    }}
                  />
                  {!here && <Button aria-expanded={open} onClick={toggle}>{open ? C.cancel : A.backAgain}</Button>}
                  {open && (
                    <div className="cv-person-actions">
                      {timeIssue !== 'departureFirst' && locations}
                      {timeIssue ? <span className="cv-hint">{C[timeIssue]}</span> : here && action('left', C.stateLeft, 'arrow')}
                      <IconButton label={fillTemplate(C.removePerson, { name: p.display_name })} disabled={busy}
                        onClick={() => { void change(p, 'remove') }}><Icon id="trash" /></IconButton>
                    </div>
                  )}
                </>
              )}
            </div>
          )
        })}
        {/* THE GAST DOOR, last under the hits and only while something is typed — the
            same row, in the same place, with the same words as on the Trupp form. It
            carries the typed name itself, so it says what the tap will do instead of
            opening a second field to ask for the name again. */}
        {guestOffer && (
          <Button disabled={busy} icon={<Icon id="plus" />} onClick={() => { void addGuest(guestOffer); nextSearch() }}>
            <span>{fillTemplate(A.addGuest, { name: guestOffer })}</span>
          </Button>
        )}
      </div>
    </section>
  )
}
