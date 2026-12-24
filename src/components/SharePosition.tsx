import { memo, useMemo, useState } from 'react'
import { appConfig } from '../config/appConfig'
import { Icon } from '../lib/icons'
import { fillTemplate, formatTime, compareText } from '../lib/format'
import { has } from '../lib/native/features'
import { permissionPath } from '../lib/permissionPath'
import { rankAbbr, rankOrder } from '../lib/rank'
import { matchesQuery, searchQuery } from '../lib/search'
import { Button } from './Button'
import { cx } from '../lib/cx'
import { useRailLabels } from '../lib/useDevicePrefs'
import { useLateText } from '../lib/useLateText'
import { Modal } from './panels/_shared'
import { SearchField } from './SearchField'
import type { Person } from '../types'
import { useLastSent, type LastSent, type ShareApi, type ShareState } from '../lib/useShareMyPosition'
import s from './SharePosition.module.css'

// Standort teilen — the phone half of the feature: the one-time question, the name picker,
// and the pill that has to make it obvious at a glance that this device is reporting.
//
// The tone is set by what this actually is: a volunteer's private phone telling the command
// post where its owner is. So the question says who sees it, for how long, and what happens
// when the phone is locked, BEFORE the Ja button — not behind a «mehr erfahren» link — and
// the answer (either answer) is remembered so nobody is nagged at the next alarm.

/** What the pill says per state, and whether that reads as running, waiting or wrong. */
const TONE: Record<Exclude<ShareState, 'off'>, 'live' | 'wait' | 'warn'> = {
  on: 'live',
  starting: 'wait',
  paused: 'wait',
  denied: 'warn',
  taken: 'warn',
  failing: 'warn',
}

function labelFor(state: Exclude<ShareState, 'off'>): string {
  const C = appConfig.copy.sharePosition
  return { on: C.on, starting: C.starting, paused: C.paused, denied: C.denied, taken: C.taken, failing: C.failing }[state]
}

/** Why it is not simply working. `imprecise` only qualifies the SEARCHING state — everywhere
 *  else the state's own reason is the more useful thing to say. */
function hintFor(state: Exclude<ShareState, 'off'>, imprecise: boolean): string | null {
  const C = appConfig.copy.sharePosition
  if (state === 'starting') return imprecise ? C.impreciseHint : null
  // blocked: where the switch is on THIS platform (lib/permissionPath)
  const denied = fillTemplate(C.deniedHint, { path: permissionPath('location') })
  return { on: null, starting: null, paused: has('SharePosition') ? C.pausedHintPhone : C.pausedHint, denied, taken: C.takenHint, failing: C.failingHint }[state]
}

/**
 * The one-time question, then the name picker. Two steps rather than one screen: the decision
 * («teile ich meinen Standort?») and the identification («wer bin ich?») are different
 * questions, and stacking a roster list under the explanation buries the explanation.
 *
 * The picker is asked ONCE PER EINSATZ, never once per device: a Tablet that gets handed
 * around reported a whole Einsatz under the previous holder's name. The remembered person is
 * offered first so the usual case (own phone, next alarm) is still one tap — but it is a tap,
 * and that tap is the confirmation.
 */
export function SharePositionSheet({ roster, onPick, onClose, pickOnly, lastPersonId, reconfirm }: {
  roster: Person[]
  onPick: (personId: string, displayName: string) => void
  onClose: () => void
  /** skip the explanation — the device already has permission and is only changing the name */
  pickOnly?: boolean
  /** whom this device last reported as. Offered first and marked, never pre-selected. */
  lastPersonId?: string | null
  /** this is the «neuer Einsatz» ask, not «Namen ändern» — say why the question is back */
  reconfirm?: boolean
}) {
  const C = appConfig.copy.sharePosition
  const [step, setStep] = useState<'ask' | 'pick'>(pickOnly ? 'pick' : 'ask')
  const [q, setQ] = useState('')

  const people = useMemo(() => {
    // same tolerance as every other roster search (lib/search): umlauts either way, one typo
    const needle = searchQuery(q)
    return roster
      .filter((p) => p.active && (!needle || matchesQuery(needle, p.displayName)))
      // Whoever this device reported as last goes to the top — one scroll-free tap for the
      // phone in somebody's own pocket. Below that: officer-first, then alphabetical, the same
      // order every other roster list uses, so finding yourself is the same motion here as in
      // the Anwesenheit.
      .sort((a, b) =>
        Number(b.id === lastPersonId) - Number(a.id === lastPersonId)
        || rankOrder(a.rank) - rankOrder(b.rank)
        || compareText(a.displayName, b.displayName))
  }, [roster, q, lastPersonId])

  if (step === 'ask') {
    return (
      <Modal title={C.askTitle} onClose={onClose} fit>
        <div className={s.ask}>
          <p className={s.lead}>{C.askBody}</p>
          <ul className={s.facts}>
            <li><Icon id="eye" /><span>{C.askWho}</span></li>
            <li><Icon id="flag" /><span>{C.askHowLong}</span></li>
            {has('SharePosition')
              ? <li><Icon id="lock" /><span>{C.askBackgroundPhone}</span></li>
              : <li><Icon id="warn" /><span>{C.askBackground}</span></li>}
          </ul>
          <p className={s.note}>{C.askAgain}</p>
          <div className={s.actions}>
            <Button variant="primary" onClick={() => setStep('pick')}>{C.yes}</Button>
            {/* «Nein, danke» is just closing. Nothing has to be remembered: the app never
                proposes this, so there is no repeat prompt to suppress. */}
            <Button onClick={onClose}>{C.no}</Button>
          </div>
        </div>
      </Modal>
    )
  }

  return (
    <Modal title={C.pickTitle} onClose={onClose}>
      <div className={s.pick}>
        <p className={s.note}>{reconfirm ? C.pickAgain : C.pickHint}</p>
        <SearchField
          value={q} onChange={setQ} placeholder={C.search} aria-label={C.search}
          autoCapitalize="words"
        />
        <ul className={s.roster}>
          {people.map((p) => (
            <li key={p.id}>
              <button type="button" className={s.person} onClick={() => onPick(p.id, p.displayName)}>
                {p.rank && <span className={s.rank}>{rankAbbr(p.rank)}</span>}
                <span className={s.name}>{p.displayName}</span>
                {/* A mark, not a pre-selection: nothing is sent until this row is tapped. */}
                {p.id === lastPersonId && <span className="ip-badge ip-badge-arch">{C.pickLast}</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  )
}

/** What the pill reads of the share (lib/useShareMyPosition): the parent hands it these fields,
 *  memoised, so the pill renders only when one of them changes. */
export type SharePillApi = Pick<ShareApi, 'state' | 'imprecise' | 'pref' | 'lastSent' | 'stop'>

/** «Zuletzt gesendet …» – its own leaf: a send every ≤ 20 s renders this line, not the pill */
function LastSentNote({ lastSent }: { lastSent: LastSent }) {
  const at = useLastSent(lastSent)
  if (at == null) return null
  return <p className={s.note}>{fillTemplate(appConfig.copy.sharePosition.lastAt, { t: formatTime(new Date(at), true) })}</p>
}

/**
 * The indicator that this device is reporting, shown only while it actually is.
 *
 * It is a READ-OUT that happens to be tappable, not the switch — the switch is the «Standort
 * teilen» row in the compass menu. It still carries a stop, because a device broadcasting
 * somebody's location must let them end that from wherever they are looking, without first
 * finding the right menu.
 */
export const SharePositionPill = memo(function SharePositionPill({ share, onChangeName }: { share: SharePillApi; onChangeName: (restore: () => void) => void }) {
  useLateText()
  const C = appConfig.copy.sharePosition
  const [open, setOpen] = useState(false)
  // «Beschriftung … Aus»: the glyph alone, like the bar's other actions (TopBar · `worded`)
  const worded = useRailLabels() === 'short'
  if (share.state === 'off') return null
  const state = share.state
  const tone = TONE[state]
  const hint = hintFor(state, share.imprecise)

  return (
    <>
      {/* One of the bar's actions, glyph + «Standort» (button sweep audit, owner pick 24a,
          17.11.2026 – a bare glyph beside the worded «Verlauf»), folding with them (TopBar ·
          the ladder). The STATE stays out of the word: the state names are long in German
          («Standort kommt nicht an») and truncated to «Standort kommt nic…» they said nothing.
          The COLOUR carries it at a glance (green pulsing = reporting, amber = needs you), the
          tooltip and the sheet carry the words. */}
      <button type="button" className={cx('tb-act', s[tone])} onClick={() => setOpen(true)} aria-label={labelFor(state)} title={labelFor(state)}>
        {/* same glyph as the row that switches it on (see MapViewsMenu) — the switch and its
            indicator have to be recognisably the same thing */}
        <Icon id="people" />{worded && <span>{C.pillWord}</span>}
      </button>
      {open && (
        <Modal title={labelFor(state)} onClose={() => setOpen(false)} fit>
          <div className={s.ask}>
            {hint && <p className={s.lead}>{hint}</p>}
            {share.pref?.displayName && (
              <p className={s.note}>{fillTemplate(C.settingsAs, { name: share.pref.displayName })}</p>
            )}
            <LastSentNote lastSent={share.lastSent} />
            <div className={s.actions}>
              {/* a stop, not a delete – neutral (duck sweep ELEM.11) */}
              <Button onClick={() => { setOpen(false); share.stop() }}>
                {C.stop}
              </Button>
              <Button onClick={() => { setOpen(false); onChangeName(() => setOpen(true)) }}>
                {C.change}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
})
