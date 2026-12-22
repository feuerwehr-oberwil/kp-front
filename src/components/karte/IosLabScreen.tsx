// The iOS-Labor: one row per native feature under test, by group (owner pick 5A, 22.12.2026).
// «Test» unfolds the row with its instruction and controls; «Geht» / «Geht nicht» stays on it.
import { useState } from 'react'
import { iosLabCopy as c } from '../../config/copy/de/iosLab'
import { Icon } from '../../lib/icons'
import { readLabResults, saveLabResults, type LabEntry, type LabTest } from '../../lib/native/iosLab'
import { reportClientError } from '../../lib/reportError'
import { useScreenBack } from '../../lib/useScreenBack'
import { Button, IconButton } from '../Button'
import { ListGroup, ListRow } from '../ListRow'
import { IosLabTest } from './IosLabTests'
import s from './OfflineScreen.module.css'

const GROUPS: Record<keyof typeof c.groups, readonly LabTest[]> = {
  alarm: ['alarm', 'activity', 'push'],
  controls: ['haptic', 'keyboard', 'face'],
  capture: ['camera', 'dictation', 'scanner', 'share', 'nfc'],
  system: ['offlineStart', 'plans', 'position', 'widget', 'nearby'],
}
const groups = Object.keys(GROUPS) as (keyof typeof GROUPS)[]
/** Only with the paid Apple account. */
const PAID: ReadonlySet<LabTest> = new Set(['push', 'nfc'])

/** `entry`: what brought the app to the front; its test is open at first. */
export default function IosLabScreen({ entry, onClose }: { entry?: LabEntry; onClose: () => void }) {
  useScreenBack(onClose, { foreground: true })
  const [results, setResults] = useState(readLabResults)
  const [open, setOpen] = useState<LabTest | undefined>(entry && (entry.kind === 'open' ? 'alarm' : 'widget'))
  const [reading, setReading] = useState<string | undefined>(entry && entry.kind !== 'open' ? entry.kind : undefined)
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
    const paid = PAID.has(test)
    const result = results[test]
    const isOpen = open === test
    return [
      <ListRow key={test} title={title}
        sub={paid ? c.paid : result ? <span data-status={result.ok ? 'ready' : 'down'}>{[result.ok ? c.ok : c.fail, result.note].filter(Boolean).join(' · ')}</span> : c.untested}
        end={paid ? undefined : <Button aria-expanded={isOpen} aria-label={`${title}: ${isOpen ? c.close : c.start}`} onClick={() => toggle(test)}>
          {isOpen ? c.close : result ? c.again : c.start}</Button>} />,
      isOpen && <div key={`${test}-test`} className={s.explain}>
        <small>{how}</small>
        <IosLabTest test={test} measure={setReading} entry={entry} />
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
