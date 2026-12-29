// The member's part on their own phone (docs/crew.md): an alarm that waits for an answer first,
// whatever was open, otherwise «Meine Seite» and what hangs on it. One screen at a time; the state
// is ./store. A chunk of its own, no tablet loads it.
import { lazy, Suspense, useState } from 'react'
import { Splash } from '../components/Splash'
import { deploymentDefaultCenter } from '../lib/deploymentConfig'
import { crewPhone } from '../lib/native/crewPhone'
import { IconSprite } from '../lib/icons'
import { confirmDialog, Overlays } from '../lib/ui'
import { useAutoTheme } from '../lib/useAutoTheme'
import { useFetched } from '../lib/useFetched'
import { useResumingPoll } from '../lib/useResumingPoll'
import { useScreenBack } from '../lib/useScreenBack'
import { AlarmScreen } from './AlarmScreen'
import { asking, isOpen } from './alarms'
import { crewText } from '../config/copy/crew'
import { crewApi } from './api'
import { CrewContext, useCrew, type Crew } from './context'
import { Door } from './Door'
import { findEinsatz } from './einsatz'
import { EventsScreen } from './Events'
import { Home } from './Home'
import { MessagesScreen } from './Messages'
import { PeopleScreen } from './People'
import { SettingsScreen } from './Settings'
import { Setup } from './Setup'
import { createCrewStore } from './store'

const AreaEditor = lazy(() => import('./AreaEditor'))

export type Page = 'home' | 'setup' | 'settings' | 'area' | 'events' | 'messages' | 'people'

function create(): Crew {
  const phone = crewPhone()
  return { phone, api: crewApi, store: createCrewStore(crewApi, phone) }
}

export default function CrewApp() {
  const [crew] = useState(create)
  useAutoTheme(deploymentDefaultCenter())
  return (
    <CrewContext value={crew}>
      <IconSprite />
      <Screens />
      <Overlays />
    </CrewContext>
  )
}

/** How often the page asks: closely while an alarm runs, else for the case that no push came. */
const POLL = { alarm: 10_000, quiet: 60_000 }

function Screens() {
  const { state, store } = useCrew()
  const [page, setPage] = useState<Page>('home')
  /** the alarm somebody looks at, and the ones they put aside without an answer */
  const [looking, setLooking] = useState<string | null>(null)
  const [aside, setAside] = useState<readonly string[]>([])
  /** something is drawn in the area editor and not saved */
  const [drawn, setDrawn] = useState(false)
  const [heard, setHeard] = useState(0)
  const { alarms, now, called } = state
  const einsatz = useFetched(() => findEinsatz(store))

  const waiting = asking(alarms, now)
  const looked = alarms.find((a) => a.id === looking)
  // The phone says that an alarm came or was tapped. It takes the screen, except from an alarm that
  // still waits for its answer; that one shows it as «Weiterer Alarm».
  if (called && called.n !== heard) {
    setHeard(called.n)
    const busy = looked && looked.id !== called.id && waiting.includes(looked)
    if (!busy) {
      if (called.id && alarms.some((a) => a.id === called.id)) setLooking(called.id)
      // ⚠️ the id of a message push is the sender's own (docs/crew.md): what is no alarm here is one
      else { setLooking(null); setPage('messages') }
    }
  }
  const alarm = looked ?? waiting.find((a) => !aside.includes(a.id))

  useResumingPoll(state.ready && !state.out, async () => { await Promise.all([store.refresh(), einsatz.reload()]) }, { pollMs: alarms.some((a) => isOpen(a, now)) ? POLL.alarm : POLL.quiet, resumeGapMs: 1_000 })
  const closeArea = () => { setDrawn(false); setPage('settings') }
  const leave = async () => {
    if (alarm) { setAside((old) => [...old, alarm.id]); setLooking(null); return }
    if (page !== 'area') return setPage('home')
    const C = crewText().area
    if (drawn && !await confirmDialog({ message: C.leaveAsk, confirmLabel: C.leave, danger: true })) return
    closeArea()
  }
  useScreenBack(alarm || page !== 'home' ? () => void leave() : undefined)

  if (!state.ready) return <Splash />
  if (!state.me && !alarm) return <Door onIn={() => setPage('setup')} />
  const Screen = page === 'home' || page === 'settings' || page === 'area' || page === 'setup' || !state.me ? null
    : { events: EventsScreen, messages: MessagesScreen, people: PeopleScreen }[page]
  return (
    <>
      {alarm && (
        <AlarmScreen key={alarm.id} alarm={alarm} other={waiting.find((a) => a.id !== alarm.id)} onOther={setLooking} onBack={() => void leave()}
          // the answered alarm stays on the screen; a heard test has nothing more to say
          onAnswer={(answer) => { if (alarm.test) void leave(); else setLooking(alarm.id); return store.answer(alarm.id, answer) }} />
      )}
      {/* what somebody was doing waits under the alarm – the test alarm of the set-up comes this way */}
      <div hidden={!!alarm}>
        {page === 'setup' && <Setup onDone={() => setPage('home')} />}
        {page === 'area' && state.me && <Suspense fallback={<Splash />}><AreaEditor onBack={() => void leave()} onSaved={closeArea} onDrawn={setDrawn} /></Suspense>}
        {page === 'settings' && state.me && <SettingsScreen onBack={() => setPage('home')} onArea={() => setPage('area')} />}
        {Screen && <Screen onBack={() => setPage('home')} />}
      </div>
      {page === 'home' && !alarm && <Home onOpen={setPage} onAlarm={setLooking} einsatz={einsatz.data?.found ?? null} />}
    </>
  )
}
