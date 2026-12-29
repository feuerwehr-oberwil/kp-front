// One alarm, readable at arm's length at 3 am: what, where, two big buttons at the thumb. After the
// answer the two give way to who comes – names for an officer, a large map and numbers for the crew
// (docs/crew.md · «Alarms and answers»). An answer is never presence.
import { lazy, Suspense, useState } from 'react'
import { Button, IconButton } from '../components/Button'
import { ListCard, ListRow } from '../components/ListRow'
import { crewText } from '../config/copy/crew'
import { cx } from '../lib/cx'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import type { CrewAnswer } from '../lib/native/crewPhone'
import { isOpen, type CrewAlarm } from './alarms'
import { AlarmGroups } from './AlarmGroups'
import { attempt, useCrew } from './context'
import { when } from './words'
import s from './Crew.module.css'

const PlaceMap = lazy(() => import('./CrewMaps').then((m) => ({ default: m.PlaceMap })))

export function AlarmScreen({ alarm, other, onOther, onBack, onAnswer }: {
  alarm: CrewAlarm
  /** another one that waits for an answer */
  other?: CrewAlarm
  onOther: (id: string) => void
  onBack: () => void
  onAnswer: (answer: CrewAnswer) => Promise<void>
}) {
  const { state, phone } = useCrew()
  const [changing, setChanging] = useState(false)
  const C = crewText().alarm
  const { now } = state
  const open = isOpen(alarm, now)
  const ask = open && (!alarm.answer || changing)
  const names = !ask && !alarm.test ? alarm.coming : null

  const answer = (a: CrewAnswer) => {
    setChanging(false)
    void attempt(() => onAnswer(a))
  }
  const comes = alarm.counts && fillTemplate(alarm.counts.coming === 1 ? C.comesOne : C.comes, { n: alarm.counts.coming })
  const rest = alarm.counts && fillTemplate(C.rest, { no: alarm.counts.not_coming, open: alarm.counts.open })
  return (
    <main className={cx(s.alarm, open && !alarm.test && s.alarmLive)} data-crew-alarm={ask ? 'asking' : open ? 'answered' : 'over'}>
      <header className={s.alarmHead}>
        <IconButton label={crewText().back} onClick={onBack}><Icon id="chevron-left" /></IconButton>
        <span className={cx(s.tag, open && !alarm.test && s.tagLive)}>{alarm.closed ? C.cancelled : !open ? C.over : alarm.test ? C.test : C.alarm}</span>
        <span className={s.groups}>{alarm.groups.join(', ')}</span>
        <time className={s.clock}>{when(alarm.at, now)}</time>
      </header>
      {other && (
        <button type="button" className={s.other} onClick={() => onOther(other.id)}>
          <Icon id="bell" /><span><strong>{C.another}</strong>{other.title}</span><Icon id="chevron" />
        </button>
      )}
      <div className={s.alarmBody}>
        <div>
          <h1 className={ask ? s.alarmTitle : s.pageTitle}>{alarm.title}</h1>
          <p className={s.address}>{alarm.address}</p>
          {alarm.text && <p className={s.lead}>{alarm.text}</p>}
          {alarm.test && open && <p className={s.lead}>{C.testText}</p>}
        </div>
        {!open && <p className={s.note} role="status">{alarm.closed ? C.closedText : C.overText}</p>}
        {alarm.refused && <p className={cx(s.note, 'form-warn')} role="alert">{open ? C.refused : C.refusedOver}</p>}
        {alarm.place && (
          <div className={cx(s.place, names && s.placeSmall)}>
            <Suspense><PlaceMap at={alarm.place} /></Suspense>
          </div>
        )}
        {names && names.length > 0 && (
          <ListCard aria-label={C.names}>
            {names.map((name, i) => <ListRow key={`${name}${i}`} className={s.comes} lead={<Icon id="check" />} title={name} />)}
          </ListCard>
        )}
        {open && !ask && !alarm.test && alarm.alarmGroups && alarm.alarmGroups.length > 0 && <AlarmGroups groups={alarm.alarmGroups} next={alarm.nextGroup} />}
      </div>
      <footer className={s.alarmFoot}>
        {!alarm.test && comes && <p className={s.counts} role="status"><strong>{comes}</strong> {rest}</p>}
        {ask ? (
          alarm.test ? <button type="button" className={cx(s.answer, s.coming)} onClick={() => answer('coming')}>{C.testAnswer}</button> : (
            <>
              <button type="button" className={cx(s.answer, s.coming)} onClick={() => answer('coming')}>{C.coming}<small>{C.comingSub}</small></button>
              <button type="button" className={cx(s.answer, s.notComing)} onClick={() => answer('not_coming')}>{C.notComing}</button>
            </>
          )
        ) : alarm.answer && !alarm.test && (
          <div className={cx(s.said, alarm.answer === 'coming' && s.saidComing)} role="status">
            <Icon id={alarm.answer === 'coming' ? 'check' : 'close'} />
            <span>
              <strong>{alarm.answer === 'coming' ? C.youCome : C.youDont}</strong>
              {alarm.unsent && <small>{phone ? C.unsent : C.unsentBrowser}</small>}
            </span>
            {open && <Button size="lg" onClick={() => setChanging(true)}>{C.change}</Button>}
          </div>
        )}
      </footer>
    </main>
  )
}
