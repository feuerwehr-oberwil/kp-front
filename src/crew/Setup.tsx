// After the sign-in: one step for each thing the phone must allow, then a test alarm. A step that is
// in order already is not shown. «Später» goes on; «Meine Seite» keeps saying what is missing.
import { useState } from 'react'
import { Button } from '../components/Button'
import { crewText } from '../config/copy/crew'
import { cx } from '../lib/cx'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import { onIphone, type CrewCheck } from '../lib/native/crewPhone'
import { CHECKS } from './phoneReady'
import { attempt, useCrew } from './context'
import { TestAlarm } from './TestAlarm'
import { turnAreaOn } from './areaSwitch'
import s from './Crew.module.css'

export function Setup({ onDone }: { onDone: () => void }) {
  const { state, store, phone, api } = useCrew()
  // the steps of this visit, fixed at its start: an allowed one must not renumber the others
  const [steps] = useState(() => CHECKS.filter((c) => !state.phone?.checks[c.id]))
  const [at, setAt] = useState(0)
  const C = crewText()
  if (!phone || !state.phone) return null
  const step = steps[at]
  const total = steps.length + 1
  // nothing to allow there, so no button that says so
  const withSound = step?.id === 'loud' && onIphone()

  const allow = async (what: CrewCheck) => {
    let noArea = false
    const ok = await attempt(async () => {
      store.setPhone(await phone.ask({ what }))
      // Android calls the place in order only once it watches an area, so the area comes before the check.
      // Without one there is nothing to watch yet: the member draws it in the settings.
      noArea = what === 'location' && !await turnAreaOn({ api, phone, store }, state.me?.home_area_version ?? null)
    })
    if (ok && (noArea || store.get().phone?.checks[what])) setAt((n) => n + 1)
  }
  return (
    <main className={s.door}>
      <div className={s.progress} role="progressbar" aria-valuemin={1} aria-valuemax={total} aria-valuenow={at + 1} aria-valuetext={fillTemplate(C.setup.step, { n: at + 1, total })}>
        {Array.from({ length: total }, (_, i) => <i key={i} className={cx(i <= at && s.past)} />)}
      </div>
      <p className="eyebrow">{fillTemplate(C.setup.step, { n: at + 1, total })}</p>
      <div className={cx(s.hero, withSound && s.heroWarn)}><span><Icon id={step?.icon ?? 'bell'} /></span></div>
      {withSound ? (
        <>
          <h1 className={s.pageTitle}>{C.phone.withSoundTitle}</h1>
          <p className={s.lead}>{C.phone.withSoundText}</p>
          <div className={s.foot}><Button variant="primary" size="lg" block onClick={() => setAt(at + 1)}>{C.setup.next}</Button></div>
        </>
      ) : step ? (
        <>
          <h1 className={s.pageTitle}>{C.setup.steps[step.id].title}</h1>
          <p className={s.lead}>{C.setup.steps[step.id].text}</p>
          <p className={s.why}>{C.setup.steps[step.id].why}</p>
          <div className={s.foot}>
            <Button variant="primary" size="lg" block onClick={() => void allow(step.id)}>{C.setup.allow}</Button>
            <Button size="lg" block onClick={() => setAt(at + 1)}>{C.setup.later}</Button>
          </div>
        </>
      ) : (
        <>
          <h1 className={s.pageTitle}>{C.test.title}</h1>
          <p className={s.why}>{C.test.why}</p>
          <TestAlarm phone={state.phone} />
          <div className={s.foot}><Button size="lg" block onClick={onDone}>{C.setup.done}</Button></div>
        </>
      )}
    </main>
  )
}
