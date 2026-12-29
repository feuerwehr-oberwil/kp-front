// The member's own settings: whether this phone rings, its tone, the automatic status, the calendar.
import { useState } from 'react'
import { Button } from '../components/Button'
import { ListCard, ListGroup, ListRow } from '../components/ListRow'
import { OnOff } from '../components/Segmented'
import { crewText } from '../config/copy/crew'
import { cx } from '../lib/cx'
import { Icon } from '../lib/icons'
import { onIphone, type CrewCheck, type CrewPhonePlugin } from '../lib/native/crewPhone'
import { confirmDialog, toast } from '../lib/ui'
import { useFetched } from '../lib/useFetched'
import { turnAreaOff, turnAreaOn } from './areaSwitch'
import { attempt, useCrew } from './context'
import { CrewPage } from './CrewPage'
import { readArea } from './myArea'
import { setMuted } from './mute'
import { CHECKS } from './phoneReady'
import { TestAlarm } from './TestAlarm'
import s from './Crew.module.css'

export function SettingsScreen({ onBack, onArea }: { onBack: () => void; onArea: () => void }) {
  const crew = useCrew()
  const { state, store, phone } = crew
  const C = crewText().settings
  const signOut = async () => {
    if (await confirmDialog({ message: C.signOutAsk, confirmLabel: C.signOut, danger: true })) await attempt(store.signOut)
  }
  return (
    <CrewPage title={C.title} onBack={onBack}>
      {phone && state.phone && (
        <>
          <PhoneChecks />
          {/* a phone that is switched off gets no test alarm either */}
          {!state.phone.muted && <ListGroup label={crewText().test.title}><div className={s.pad}><TestAlarm phone={state.phone} /></div></ListGroup>}
          <Sounds phone={phone} chosen={state.phone.sound} />
          <AreaSetting onEdit={onArea} />
        </>
      )}
      <Calendar />
      <Button variant="danger" size="lg" block onClick={() => void signOut()}>{C.signOut}</Button>
    </CrewPage>
  )
}

function PhoneChecks() {
  const crew = useCrew()
  const { state, store, phone } = crew
  const C = crewText()
  const muted = !!state.phone?.muted
  const ask = (what: CrewCheck) => attempt(async () => { if (phone) store.setPhone(await phone.ask({ what })) })
  return (
    <ListGroup label={C.settings.phone}>
      <ListRow lead={<Icon id={muted ? 'bell-off' : 'bell'} />} title={C.settings.ring} sub={muted ? C.settings.ringIsOff : undefined}
        end={<OnOff ariaLabel={C.settings.ring} value={!muted} onChange={(on) => void setMuted(crew, !on)} />} />
      {CHECKS.map(({ id, icon }) => {
        const ok = state.phone?.checks[id]
        if (id === 'loud' && !ok && onIphone()) return <ListRow key={id} lead={<Icon id={icon} />} title={C.setup.steps[id].title} sub={C.phone.withSoundTitle} end={<span className={s.warn}>{C.phone.withSound}</span>} />
        return <ListRow key={id} lead={<Icon id={icon} />} title={C.setup.steps[id].title} end={<span className={cx(ok ? s.good : s.bad)}>{ok ? C.settings.ok : C.settings.missing}</span>} onClick={ok ? undefined : () => void ask(id)} />
      })}
    </ListGroup>
  )
}

/** Every tone is loud and long; a tap chooses it and plays it. */
function Sounds({ phone, chosen }: { phone: CrewPhonePlugin; chosen: string }) {
  const { store } = useCrew()
  const { data } = useFetched(async () => (await phone.sounds()).sounds)
  const [playing, setPlaying] = useState<string | null>(null)
  const C = crewText().settings
  const choose = (id: string) => attempt(async () => {
    await phone.chooseSound({ id })
    store.setPhone(await phone.state())
    await phone.playSound({ id })
    setPlaying(id)
  })
  const stop = () => attempt(async () => { await phone.stopSound(); setPlaying(null) })
  return (
    <ListGroup label={C.sound}>
      {data?.map(({ id, name }) => (
        <ListRow key={id} on={false} lead={<Icon id={id === chosen ? 'check' : 'bell'} />} title={name} chevron={false} aria-pressed={id === chosen}
          end={playing === id ? C.stop : C.play} onClick={() => void (playing === id ? stop() : choose(id))} />
      ))}
    </ListGroup>
  )
}

function AreaSetting({ onEdit }: { onEdit: () => void }) {
  const crew = useCrew()
  const { state, api } = crew
  const version = state.me?.home_area_version ?? null
  const area = useFetched(() => readArea(api, version))
  const C = crewText().settings
  const on = !!state.phone?.area.on
  if (!area.data) return null
  return (
    <ListGroup label={C.area}>
      {(area.data.home || area.data.own) && <ListRow title={C.areaAuto} sub={!on ? C.areaOff : area.data.own ? C.areaOwn : C.areaStation}
        end={<OnOff ariaLabel={C.areaAuto} value={on} onChange={(yes) => void attempt(() => (yes ? turnAreaOn(crew, version, area.data ?? undefined) : turnAreaOff(crew)))} />} />}
      <ListRow lead={<Icon id="polygon" />} title={C.areaEdit} onClick={onEdit} />
    </ListGroup>
  )
}

/** ⚠️ The address works without a sign-in and is shown once (docs/crew.md): a new one ends the old one. */
function Calendar() {
  const { api, state, store } = useCrew()
  const [url, setUrl] = useState('')
  const C = crewText().settings
  const has = !!state.me?.has_calendar
  const make = async () => {
    if (has && !await confirmDialog({ message: C.calendarRenewAsk, confirmLabel: C.calendarRenew })) return
    await attempt(async () => { setUrl((await api.newCalendar()).url); await store.refresh() })
  }
  const end = async () => {
    if (await confirmDialog({ message: C.calendarOffAsk, confirmLabel: C.calendarOff, danger: true })) await attempt(async () => { await api.endCalendar(); setUrl(''); await store.refresh() })
  }
  const copy = () => attempt(async () => { await navigator.clipboard.writeText(url); toast(C.copied, { tone: 'success' }) })
  return (
    <ListGroup label={C.calendar} bare>
      <ListCard>
        <div className={cx(s.pad, s.stack)}>
          <p className="ip-hint">{url ? C.calendarOnce : C.calendarText}</p>
          {url ? (
            <>
              <code className={s.url}>{url}</code>
              <div className={s.row}>
                <Button variant="primary" onClick={() => void copy()}>{C.copy}</Button>
                <a className="ip-btn" href={url.replace(/^https?:/, 'webcal:')}>{C.calendarOpen}</a>
              </div>
            </>
          ) : <Button onClick={() => void make()}>{has ? C.calendarRenew : C.calendarNew}</Button>}
          {(has || url) && <Button variant="quiet" onClick={() => void end()}>{C.calendarOff}</Button>}
        </div>
      </ListCard>
    </ListGroup>
  )
}
