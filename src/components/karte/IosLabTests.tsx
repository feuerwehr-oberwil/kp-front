// The controls of the iOS-Labor's tests, one per native feature (IosLabScreen lists them).
import { useState, type ComponentType } from 'react'
import { iosLabCopy as c } from '../../config/copy/de/iosLab'
import { fillTemplate, fmtFileSize, formatTime } from '../../lib/format'
import { iosLab, type AlarmNote, type HapticStyle, type LabEntry, type LabPhoto, type LabTest, type LabWalk } from '../../lib/native/iosLab'
import { useLabEvent, useLabReading } from '../../lib/native/useIosLab'
import { Button } from '../Button'
import s from './OfflineScreen.module.css'

/** `measure` puts a reading on the row, next to the verdict. `entry`: what opened the app. */
type TestProps = { measure: (text: string) => void; entry?: LabEntry }

/** Runs a native call and says in words why it did not work. A cancelled camera is no problem. */
function useNative() {
  const [problem, setProblem] = useState<string>()
  const run = async <T,>(call: () => Promise<T>): Promise<T | undefined> => {
    setProblem(undefined)
    try { return await call() } catch (error) {
      const { code, message } = error as { code?: string; message?: string }
      if (code !== 'cancelled') setProblem(code === 'old' || code === 'denied' ? c.problem[code] : fillTemplate(c.problem.failed, { text: message ?? String(error) }))
      return undefined
    }
  }
  return [run, problem && <small role="alert" data-status="down">{problem}</small>] as const
}

const noteText = (n: AlarmNote) => fillTemplate(c.alarm[n.kind], { s: Math.max(0, Math.round((n.at - n.due) / 1000)), t: n.trupp })
const lastThree = async () => (await iosLab.alarmLog()).entries.slice(-3)

function AlarmTest({ measure }: TestProps) {
  const [run, problem] = useNative()
  const [due, setDue] = useState<number>()
  const notes = useLabReading(lastThree, now => { if (now.length) measure(noteText(now[now.length - 1])) }) ?? []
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

const placeText = (p: LabPhoto) => [
  p.lat != null && p.lon != null ? fillTemplate(c.camera.place, { lat: p.lat.toFixed(5), lon: p.lon.toFixed(5), m: Math.round(p.accuracy ?? 0) }) : c.camera.noPlace,
  p.heading != null && fillTemplate(c.camera.heading, { d: Math.round(p.heading) }),
].filter(Boolean).join(' · ')

function CameraTest({ measure }: TestProps) {
  const [run, problem] = useNative()
  const [photo, setPhoto] = useState<LabPhoto>()
  const shoot = () => void run(() => iosLab.camera()).then(taken => {
    if (!taken) return
    setPhoto(taken)
    // the reading goes to the log: how exact, never where
    measure(taken.lat == null ? c.camera.noPlace : `± ${Math.round(taken.accuracy ?? 0)} m${taken.heading == null ? '' : ` · ${fillTemplate(c.camera.heading, { d: Math.round(taken.heading) })}`}`)
  })
  return <>
    <Button variant="primary" onClick={shoot}>{c.camera.start}</Button>
    {photo && <><strong>{placeText(photo)}</strong>{photo.picture && <img className={s.picture} src={photo.picture} alt={c.camera.picture} />}</>}
    {problem}
  </>
}

function ScannerTest({ measure }: TestProps) {
  const [run, problem] = useNative()
  const [scan, setScan] = useState<{ text: string; picture?: string }>()
  const start = () => void run(() => iosLab.scan()).then(done => {
    if (!done) return
    const text = fillTemplate(c.scanner.pages, { n: done.pages, size: fmtFileSize(done.bytes) })
    setScan({ text, picture: done.picture })
    measure(text)
  })
  return <>
    <Button variant="primary" onClick={start}>{c.scanner.start}</Button>
    {scan && <><strong>{scan.text}</strong>{scan.picture && <img className={s.picture} src={scan.picture} alt={c.scanner.picture} />}</>}
    {problem}
  </>
}

function DictationTest({ measure }: TestProps) {
  const [run, problem] = useNative()
  const [mode, setMode] = useState<string>()
  const [listening, setListening] = useState(false)
  const [heard, setHeard] = useState('')
  useLabEvent('heard', ({ text }) => { if (text) setHeard(text) })
  const start = () => void run(() => iosLab.dictate({ action: 'start', words: c.dictation.words })).then(on => {
    if (!on) return
    const text = `${on.onDevice ? c.dictation.onDevice : c.dictation.online} · ${on.locale}`
    setHeard('')
    setMode(text)
    setListening(true)
    measure(text)
  })
  const stop = () => void run(() => iosLab.dictate({ action: 'stop' })).then(() => setListening(false))
  return <>
    <Button variant="primary" onClick={listening ? stop : start}>{listening ? c.dictation.stop : c.dictation.start}</Button>
    {mode && <small>{mode}</small>}
    {(listening || heard) && <strong aria-live="polite">{heard || c.dictation.listening}</strong>}
    {problem}
  </>
}

const readInbox = async () => (await iosLab.inbox()).entries

function ShareTest({ measure }: TestProps) {
  const [run, problem] = useNative()
  const files = useLabReading(readInbox, now => { if (now.length) measure(fillTemplate(c.share.got, { n: now.length })) })
  return <>
    {files?.length === 0 && <small>{c.share.empty}</small>}
    {files?.map(f => <div key={f.at + f.name}>
      <small>{f.name} · {fmtFileSize(f.bytes)} · {formatTime(new Date(f.at))}</small>
      {f.picture && <img className={s.picture} src={f.picture} alt={f.name} />}
    </div>)}
    {!!files?.length && <Button variant="quiet" onClick={() => void run(() => iosLab.inbox({ clear: true }))}>{c.share.clear}</Button>}
    {problem}
  </>
}

const readWalk = () => iosLab.track({ action: 'read' })
const walkText = (w: LabWalk) => fillTemplate(c.walk.result, {
  n: w.points, l: w.locked, m: Math.round(w.meters), min: (w.seconds / 60).toFixed(1), g: Math.round(w.gap), a: Math.round(w.accuracy),
})

function PositionTest({ measure }: TestProps) {
  const [run, problem] = useNative()
  const walk = useLabReading(readWalk, now => { if (now.points) measure(walkText(now)) })
  return <>
    <Button variant="primary" onClick={() => void run(() => iosLab.track({ action: walk?.running ? 'stop' : 'start' }))}>
      {walk?.running ? c.walk.stop : c.walk.start}</Button>
    {walk?.denied && <small role="alert" data-status="down">{c.problem.denied}</small>}
    {walk?.running && <small>{c.walk.running}</small>}
    {!!walk?.points && <strong>{walkText(walk)}</strong>}
    {problem}
  </>
}

function WidgetTest({ entry }: TestProps) {
  return entry && entry.kind !== 'open' ? <strong>{fillTemplate(c.widget[entry.kind], { t: formatTime(new Date(entry.at), true) })}</strong> : null
}

function NearbyTest({ measure }: TestProps) {
  const [run, problem] = useNative()
  const [name, setName] = useState('')
  const [peers, setPeers] = useState<string[]>([])
  const [ms, setMs] = useState<string>()
  useLabEvent('nearby', now => {
    setPeers(now.peers)
    if (now.ms == null) return
    const text = fillTemplate(c.nearby.ms, { ms: Math.round(now.ms) })
    setMs(text)
    measure(text)
  })
  const act = (action: 'start' | 'ping' | 'stop') => void run(() => iosLab.nearby({ action })).then(me => {
    if (!me) return
    setName(me.name)
    if (action !== 'ping') setPeers([])
  })
  return <>
    <Button variant={name ? 'secondary' : 'primary'} onClick={() => act('start')}>{c.nearby.start}</Button>
    {name && <><small>{fillTemplate(c.nearby.me, { name })}</small>
      <strong>{peers.length ? fillTemplate(c.nearby.peers, { names: peers.join(', ') }) : c.nearby.nobody}</strong>
      {peers.length > 0 && <Button variant="primary" onClick={() => act('ping')}>{c.nearby.ping}</Button>}
      {ms && <strong>{ms}</strong>}
      <Button variant="quiet" onClick={() => act('stop')}>{c.nearby.stop}</Button></>}
    {problem}
  </>
}

/** A test without controls here (offline start, plans, keyboard) has only its instruction. */
const CONTROLS: Partial<Record<LabTest, ComponentType<TestProps>>> = {
  alarm: AlarmTest, activity: ActivityTest, haptic: HapticTest, face: FaceTest, camera: CameraTest, scanner: ScannerTest,
  dictation: DictationTest, share: ShareTest, position: PositionTest, widget: WidgetTest, nearby: NearbyTest,
}

export function IosLabTest({ test, ...props }: { test: LabTest } & TestProps) {
  const Controls = CONTROLS[test]
  return Controls ? <Controls {...props} /> : null
}
