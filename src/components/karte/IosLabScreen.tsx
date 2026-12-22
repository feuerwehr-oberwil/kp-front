// The iOS-Labor: one row per native feature under test, by group (owner pick 5A, 22.12.2026).
// «Test» unfolds the row with its instruction and controls; «Geht» / «Geht nicht» stays on it.
import { useCallback, useState, type ComponentType } from 'react'
import { iosLabCopy as c } from '../../config/copy/de/iosLab'
import { fillTemplate, formatTime } from '../../lib/format'
import { Icon } from '../../lib/icons'
import { iosLab, readLabResults, saveLabResults, type AlarmNote, type HapticStyle, type KeyboardMode, type LabTest } from '../../lib/native/iosLab'
import { useAlarmLog, useKeyboardMode } from '../../lib/native/useIosLab'
import { reportClientError } from '../../lib/reportError'
import { useScreenBack } from '../../lib/useScreenBack'
import { Button, IconButton } from '../Button'
import { ListGroup, ListRow } from '../ListRow'
import { Segmented } from '../Segmented'
import s from './OfflineScreen.module.css'

const GROUPS: Record<keyof typeof c.groups, readonly LabTest[]> = {
  alarm: ['alarm', 'activity', 'push'],
  controls: ['haptic', 'keyboard', 'face'],
  capture: ['camera', 'dictation', 'scanner', 'share', 'nfc'],
  system: ['offlineStart', 'plans', 'position', 'widget', 'nearby'],
}
const groups = Object.keys(GROUPS) as (keyof typeof GROUPS)[]
/** Not testable yet: needs the paid Apple account, or comes with build 3. */
const NOT_YET: Partial<Record<LabTest, 'paid' | 'later'>> = {
  push: 'paid', nfc: 'paid',
  camera: 'later', dictation: 'later', scanner: 'later', share: 'later', position: 'later', widget: 'later', nearby: 'later',
}

/** `measure` puts a reading on the row, next to the verdict. */
type TestProps = { measure: (text: string) => void }

/** Runs a native call and says in words why it did not work. */
function useNative() {
  const [problem, setProblem] = useState<string>()
  const run = useCallback(async <T,>(call: () => Promise<T>): Promise<T | undefined> => {
    setProblem(undefined)
    try { return await call() } catch (error) {
      const { code, message } = error as { code?: string; message?: string }
      setProblem(code === 'old' || code === 'denied' ? c.problem[code] : fillTemplate(c.problem.failed, { text: message ?? String(error) }))
      return undefined
    }
  }, [])
  return [run, problem && <small role="alert" data-status="down">{problem}</small>] as const
}

const noteText = (n: AlarmNote) => fillTemplate(c.alarm[n.kind], { s: Math.max(0, Math.round((n.at - n.due) / 1000)), t: n.trupp })

function AlarmTest({ measure }: TestProps) {
  const [run, problem] = useNative()
  const [due, setDue] = useState<number>()
  const notes = useAlarmLog(useCallback((last: AlarmNote) => measure(noteText(last)), [measure]))
  const start = (seconds: number) => void run(() => iosLab.alarm({ seconds, title: fillTemplate(c.example.alarm, { t: c.example.trupp }), trupp: c.example.trupp }))
    .then(set => set && setDue(set.due))
  return <>
    <Button variant="primary" onClick={() => start(60)}>{c.alarm.soon}</Button>
    <Button onClick={() => start(360)}>{c.alarm.real}</Button>
    <Button variant="quiet" onClick={() => void run(() => iosLab.cancelAlarms()).then(() => setDue(undefined))}>{c.alarm.cancel}</Button>
    {due && notes.every(n => Math.abs(n.due - due) > 1) && <strong>{fillTemplate(c.alarm.due, { t: formatTime(new Date(due), true) })}</strong>}
    {notes.map(n => <small key={`${n.kind}${n.at}`}>{formatTime(new Date(n.at), true)} · {noteText(n)}</small>)}
    {problem}
  </>
}

function ActivityTest() {
  const [run, problem] = useNative()
  const start = (seconds: number) => void run(() => iosLab.activity({ action: 'start', seconds, trupp: c.example.trupp, incident: c.example.incident, others: 2 }))
  return <>
    <Button variant="primary" onClick={() => start(60)}>{c.activity.soon}</Button>
    <Button onClick={() => start(300)}>{c.activity.real}</Button>
    <Button onClick={() => void run(() => iosLab.activity({ action: 'contact' }))}>{c.activity.contact}</Button>
    <Button variant="quiet" onClick={() => void run(() => iosLab.activity({ action: 'end' }))}>{c.activity.end}</Button>
    {problem}
  </>
}

function HapticTest() {
  const [run, problem] = useNative()
  return <>
    <div className={s.pair}>{(Object.keys(c.haptic) as HapticStyle[]).map(style =>
      <Button key={style} onClick={() => void run(() => iosLab.haptic({ style }))}>{c.haptic[style]}</Button>)}</div>
    {problem}
  </>
}

function KeyboardTest({ measure }: TestProps) {
  const [run, problem] = useNative()
  const [mode, set] = useKeyboardMode(run, useCallback((now: KeyboardMode) =>
    measure(`${now.shrinks ? c.keyboard.shrinks : c.keyboard.asToday} · ${now.bar ? c.keyboard.withBar : c.keyboard.withoutBar}`), [measure]))
  return <>
    <small>{c.keyboard.view}</small>
    <Segmented ariaLabel={c.keyboard.view} value={mode?.shrinks} onChange={shrinks => set({ shrinks })}
      options={[{ value: false, label: c.keyboard.asToday }, { value: true, label: c.keyboard.shrinks }]} />
    <small>{c.keyboard.bar}</small>
    <Segmented ariaLabel={c.keyboard.bar} value={mode?.bar} onChange={bar => set({ bar })}
      options={[{ value: true, label: c.keyboard.withBar }, { value: false, label: c.keyboard.withoutBar }]} />
    <input className="ip-input" type="text" autoComplete="off" aria-label={c.keyboard.field} placeholder={c.keyboard.field} />
    {problem}
  </>
}

function FaceTest({ measure }: TestProps) {
  const [run, problem] = useNative()
  const [answer, setAnswer] = useState<string>()
  const unlock = () => void run(() => iosLab.face({ reason: c.face.reason })).then(result => {
    if (!result) return
    const text = result.ok ? fillTemplate(c.face.ok, { s: (result.ms / 1000).toFixed(1) }) : c.face.no
    setAnswer(text)
    measure(text)
  })
  return <>
    <Button variant="primary" onClick={unlock}>{c.face.start}</Button>
    {answer && <strong>{answer}</strong>}
    {problem}
  </>
}

const CONTROLS: Partial<Record<LabTest, ComponentType<TestProps>>> = {
  alarm: AlarmTest, activity: ActivityTest, haptic: HapticTest, keyboard: KeyboardTest, face: FaceTest,
}

/** `start`: the test that is open at first (an alarm's «Öffnen» lands on its own row). */
export default function IosLabScreen({ start, onClose }: { start?: LabTest; onClose: () => void }) {
  useScreenBack(onClose, { foreground: true })
  const [results, setResults] = useState(readLabResults)
  const [open, setOpen] = useState(start)
  const [reading, setReading] = useState<string>()
  const toggle = (test: LabTest) => { setReading(undefined); setOpen(open === test ? undefined : test) }
  const judge = (test: LabTest, ok: boolean) => {
    const next = { ...results, [test]: { ok, note: reading } }
    setResults(next)
    saveLabResults(next)
    // the lab server's log is how the result gets from the phone to the desk
    reportClientError(`${test}: ${ok ? 'ok' : 'failed'}${reading ? ` – ${reading}` : ''}`, { surface: 'ios-lab' })
    toggle(test)
  }
  const row = (test: LabTest) => {
    const { title, how } = c.tests[test]
    const wait = NOT_YET[test]
    const result = results[test]
    const Controls = CONTROLS[test]
    const isOpen = open === test
    return [
      <ListRow key={test} title={title}
        sub={wait ? c[wait] : result ? <span data-status={result.ok ? 'ready' : 'down'}>{[result.ok ? c.ok : c.fail, result.note].filter(Boolean).join(' · ')}</span> : c.untested}
        end={wait ? undefined : <Button aria-expanded={isOpen} aria-label={`${title}: ${isOpen ? c.close : c.start}`} onClick={() => toggle(test)}>
          {isOpen ? c.close : result ? c.again : c.start}</Button>} />,
      isOpen && <div key={`${test}-test`} className={s.explain}>
        <small>{how}</small>
        {Controls && <Controls measure={setReading} />}
        <strong>{c.verdict}</strong>
        <div className={s.pair}>
          <Button variant="go" onClick={() => judge(test, true)}>{c.ok}</Button>
          <Button variant="danger" onClick={() => judge(test, false)}>{c.fail}</Button>
        </div>
      </div>,
    ]
  }
  return <main className={s.screen} aria-label={c.title}>
    <header><IconButton label={c.back} onClick={onClose}><Icon id="chevron-left" /></IconButton><h1>{c.title}</h1></header>
    <div className={s.body}>
      <small>{c.intro}</small>
      {groups.map(group => <ListGroup key={group} label={c.groups[group]}>{GROUPS[group].map(row)}</ListGroup>)}
    </div>
  </main>
}
