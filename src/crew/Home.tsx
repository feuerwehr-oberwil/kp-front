// «Meine Seite»: the town with the member's status on top, then what needs them (the phone does not
// ring, an alarm is open), the next Termine, the Mitteilungen, the last alarms. All of it stands
// from the kept state at once; the line at the foot says how old it is.
import { lazy, Suspense, useState } from 'react'
import { Button, IconButton } from '../components/Button'
import { ListCard, ListGroup, ListRow } from '../components/ListRow'
import { crewText } from '../config/copy/crew'
import { cx } from '../lib/cx'
import type { IncidentMeta } from '../lib/incidents'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import { onIphone } from '../lib/native/crewPhone'
import { useFetched } from '../lib/useFetched'
import { AwaySheet } from './AwaySheet'
import { isOpen, type CrewAlarm } from './alarms'
import { isAutomatic } from './availability'
import type { Page } from './CrewApp'
import { attempt, useCrew } from './context'
import { EventRow } from './Events'
import { MessageRow } from './Messages'
import { setMuted } from './mute'
import { readArea, watched } from './myArea'
import { phoneReady, type PhoneReady } from './phoneReady'
import { openEinsatz } from './einsatz'
import { openEinsaetze } from './start'
import { statusLine, when } from './words'
import s from './Crew.module.css'

const TownMap = lazy(() => import('./CrewMaps').then((m) => ({ default: m.TownMap })))

export function Home({ onOpen, onAlarm, einsatz }: { onOpen: (page: Page) => void; onAlarm: (id: string) => void; einsatz: IncidentMeta | null }) {
  const crew = useCrew()
  const { state, api, phone, store } = crew
  const { me, alarms, now } = state
  const area = useFetched(() => readArea(api, me?.home_area_version ?? null))
  const [away, setAway] = useState(false)
  const C = crewText()
  if (!me) return null
  const { status } = me
  const shape = area.data && watched(area.data)
  const ready = phoneReady(state, !!phone, onIphone())
  const running = alarms.filter((a) => isOpen(a, now))

  return (
    <main className={s.home}>
      <section className={cx(s.town, !status.available && s.townAway)} aria-label={C.status[status.available ? 'available' : 'away']}>
        {shape && <Suspense><TownMap area={shape} available={status.available} /></Suspense>}
        <header className={s.townHead}>
          <strong className={s.name}>{me.person.name}</strong>
          <span className={cx(s.pill, PILL[ready.is])}><Icon id={ready.is === 'rings' || ready.is === 'withSound' ? 'bell' : 'bell-off'} />{pillWord(ready)}</span>
          <IconButton label={C.settings.title} variant="secondary" onClick={() => onOpen('settings')}><Icon id="gear" /></IconButton>
        </header>
        <div className={s.townFoot}>
          <div>
            <h1 className={s.status}>{status.available ? C.status.available : C.status.away}</h1>
            <p className={s.lead}>{statusLine(status, !!area.data?.own, now)}</p>
          </div>
          <Button variant="primary" size="lg" onClick={() => setAway(true)}>{status.available ? C.status.change : C.status.changeAway}</Button>
        </div>
      </section>
      <div className={s.cards}>
        {running.map((a) => <RunningAlarm key={a.id} alarm={a} onOpen={() => onAlarm(a.id)} />)}
        {einsatz && (
          <CallCard icon="map" kicker={C.einsaetze.running} title={einsatz.title} text={einsatz.address ?? ''} onClick={() => openEinsatz(einsatz.id)} />
        )}
        {ready.is !== 'rings' && <PhoneCard ready={ready} onFix={() => onOpen('setup')} onUnmute={() => void setMuted(crew, false)} onAgain={() => void attempt(async () => { await phone?.register(); await store.refresh() })} />}
        <ListGroup label={C.events.next}>
          {me.next_events.length === 0 && <ListRow lead={<Icon id="clock" />} title={C.events.none} sub={C.events.noneSub} />}
          {me.next_events.slice(0, 3).map((e) => <EventRow key={e.uid} event={e} />)}
          {me.next_events.length > 0 && <ListRow title={C.events.all} onClick={() => onOpen('events')} />}
        </ListGroup>
        <ListGroup label={C.messages.title} count={me.messages.filter((m) => !m.read).length || undefined}>
          {me.messages.length === 0 && <ListRow lead={<Icon id="mail" />} title={C.messages.none} sub={C.messages.noneSub} />}
          {me.messages.slice(0, 3).map((m) => <MessageRow key={m.id} message={m} onChanged={store.refresh} />)}
          {(me.messages.length > 0 || me.officer) && <ListRow title={me.officer && !me.messages.length ? C.messages.write : C.messages.all} onClick={() => onOpen('messages')} />}
        </ListGroup>
        <ListGroup label={C.alarm.list}>
          {alarms.length === 0 && <ListRow lead={<Icon id="bell" />} title={C.alarm.none} />}
          {alarms.slice(0, 5).map((a) => (
            <ListRow key={a.id} lead={<Icon id="bell" />} title={a.test ? C.alarm.test : a.title} sub={[when(a.at, now), !a.test && a.address].filter(Boolean).join(' · ')}
              end={a.test ? undefined : a.answer ? (a.answer === 'coming' ? C.alarm.youCome : C.alarm.youDont) : C.alarm.noAnswer} endInTitle={false} onClick={() => onAlarm(a.id)} />
          ))}
        </ListGroup>
        <ListCard>
          <ListRow lead={<Icon id="people" />} title={C.people.title} onClick={() => onOpen('people')} />
          <ListRow lead={<Icon id="list" />} title={C.einsaetze.all} onClick={openEinsaetze} />
        </ListCard>
        <p className={s.age} role="status">
          {!state.reached && <Icon id="cloud-off" />}
          {fillTemplate(state.reached ? C.age.now : C.age.offline, { when: when(new Date(state.at).toISOString(), now) })}
          <Button variant="quiet" onClick={() => void store.refresh()}>{C.age.refresh}</Button>
        </p>
      </div>
      {away && <AwaySheet status={status} automatic={isAutomatic(status)} onClose={() => setAway(false)} />}
    </main>
  )
}

const PILL: Partial<Record<PhoneReady['is'], string>> = { rings: s.pillOk, withSound: s.pillWarn, unchecked: s.pillWarn, silent: s.pillBad, muted: s.pillBad }
const CARD: Partial<Record<PhoneReady['is'], string>> = { withSound: s.phoneWarn, unchecked: s.phoneWarn, silent: s.phoneBad, muted: s.phoneBad }

function pillWord(ready: PhoneReady): string {
  const C = crewText().phone
  return ready.is === 'rings' ? C.rings : ready.is === 'notListed' ? C.notListed : ready.is === 'withSound' ? C.withSound : ready.is === 'unchecked' ? C.unchecked : C.silent
}

/** The alarm somebody answered or put aside, one tap away as long as it runs. */
function RunningAlarm({ alarm, onOpen }: { alarm: CrewAlarm; onOpen: () => void }) {
  const C = crewText().alarm
  return <CallCard live={!alarm.test} icon="bell" kicker={alarm.answer ? (alarm.answer === 'coming' ? C.youCome : C.youDont) : C.unanswered} title={alarm.title} text={alarm.address} onClick={onOpen} />
}

function CallCard({ live, icon, kicker, title, text, onClick }: { live?: boolean; icon: string; kicker: string; title: string; text: string; onClick: () => void }) {
  return (
    <button type="button" className={cx(s.call, live && s.callLive)} onClick={onClick}>
      <Icon id={icon} />
      <span><small>{kicker}</small><strong>{title}</strong>{text}</span>
      <Icon id="chevron" />
    </button>
  )
}

function PhoneCard({ ready, onFix, onUnmute, onAgain }: { ready: Exclude<PhoneReady, { is: 'rings' }>; onFix: () => void; onUnmute: () => void; onAgain: () => void }) {
  const C = crewText().phone
  const said = ready.is === 'browser' ? { title: C.browserTitle, text: C.browserText }
    : ready.is === 'withSound' ? { title: C.withSoundTitle, text: C.withSoundText }
    : ready.is === 'unchecked' ? { title: C.uncheckedTitle, text: C.uncheckedText }
    : ready.is === 'muted' ? { title: C.mutedTitle, text: C.mutedText }
    : ready.is === 'notListed' ? { title: C.notListedTitle, text: C.notListedText }
      : { title: C.silentTitle, text: fillTemplate(C.silentText, { what: ready.checks.map((c) => C.checks[c]).join(', ') || C.registering }) }
  return (
    <div className={cx(s.phoneCard, CARD[ready.is])} role="status">
      <Icon id={ready.is === 'withSound' ? 'bell' : 'bell-off'} />
      <span><strong>{said.title}</strong>{said.text}</span>
      {ready.is === 'silent' && <Button variant="primary" onClick={ready.checks.length ? onFix : onAgain}>{C.fix}</Button>}
      {ready.is === 'unchecked' && <Button onClick={onAgain}>{C.checkAgain}</Button>}
      {ready.is === 'muted' && <Button variant="primary" onClick={onUnmute}>{C.unmute}</Button>}
    </div>
  )
}
