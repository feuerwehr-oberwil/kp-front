// «Mitteilungen»: what the station and its officers write, with the choices as buttons in the row.
// An officer also writes here and reads the answers (docs/crew.md · «Messages»).
import { useState } from 'react'
import { Button } from '../components/Button'
import { Chip } from '../components/Chip'
import { EmptyState } from '../components/EmptyState'
import { ListCard, ListRow } from '../components/ListRow'
import { OnOff } from '../components/Segmented'
import { ShellLoader } from '../components/ShellLoader'
import { crewText } from '../config/copy/crew'
import { cx } from '../lib/cx'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import { Sheet } from '../lib/overlays'
import { toast } from '../lib/ui'
import { useFetched } from '../lib/useFetched'
import type { CrewMessage } from './api'
import { attempt, useCrew } from './context'
import { CrewPage } from './CrewPage'
import { when } from './words'
import s from './Crew.module.css'

/** Open = the whole text, and read from then on. The choices stay in sight, open or not. */
export function MessageRow({ message, onChanged, onAnswers }: { message: CrewMessage; onChanged: () => Promise<void>; onAnswers?: () => void }) {
  const { api, state } = useCrew()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const C = crewText().messages
  const { now } = state
  const ended = !!message.answer_until && Date.parse(message.answer_until) < now

  const show = () => {
    setOpen(!open)
    if (!message.read) void api.read(message.id).then(onChanged, () => undefined)
  }
  const choose = async (choice: string) => {
    setBusy(true)
    await attempt(async () => { await api.choose(message.id, choice); await onChanged() })
    setBusy(false)
  }
  const until = message.answer_until && fillTemplate(ended ? C.ended : C.until, { when: when(message.answer_until, now) })
  return (
    <div className={s.message}>
      <ListRow lead={<span className={s.tile}><Icon id={message.choices.length ? 'checklist' : 'mail'} /></span>} title={message.title} chevron={false} aria-expanded={open} onClick={show}
        className={cx(open && s.messageOpen)} sub={<><span className={s.byline}>{[message.author, when(message.created_at, now), until].filter(Boolean).join(' · ')}</span>{!open && message.text}</>}
        end={message.read ? undefined : <span className={s.unread} />} />
      {open && message.text && <p className={s.text}>{message.text}</p>}
      {message.choices.length > 0 && (
        <div className={s.choices}>
          {message.choices.map((choice) => (
            <Chip key={choice} selected={message.my_choice === choice} disabled={busy || ended} onClick={() => void choose(choice)}>{choice}</Chip>
          ))}
        </div>
      )}
      {onAnswers && message.mine && message.choices.length > 0 && <Button className={s.answersDoor} onClick={onAnswers}>{C.answers}</Button>}
    </div>
  )
}

export function MessagesScreen({ onBack }: { onBack: () => void }) {
  const { api, state, store } = useCrew()
  const messages = useFetched(api.messages)
  const [writing, setWriting] = useState(false)
  const [answersOf, setAnswersOf] = useState<string | null>(null)
  const C = crewText().messages
  const list = messages.data ?? (messages.failed ? state.me?.messages : null)
  const changed = async () => { await Promise.all([messages.reload(), store.refresh()]) }
  return (
    <CrewPage title={C.title} onBack={onBack}>
      {state.me?.officer && <Button variant="primary" size="lg" block icon={<Icon id="pen" />} onClick={() => setWriting(true)}>{C.write}</Button>}
      {!list ? <ShellLoader /> : list.length === 0 ? <EmptyState icon="mail" title={C.none} sub={C.noneSub} />
        : <ListCard>{list.map((m) => <MessageRow key={m.id} message={m} onChanged={changed} onAnswers={() => setAnswersOf(m.id)} />)}</ListCard>}
      {writing && <WriteSheet onClose={() => setWriting(false)} onSent={changed} />}
      {answersOf && <AnswersSheet id={answersOf} onClose={() => setAnswersOf(null)} />}
    </CrewPage>
  )
}

function WriteSheet({ onClose, onSent }: { onClose: () => void; onSent: () => Promise<void> }) {
  const { api } = useCrew()
  const groups = useFetched(api.messageGroups)
  const [to, setTo] = useState<readonly string[]>([])
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [question, setQuestion] = useState(false)
  const [busy, setBusy] = useState(false)
  const C = crewText().messages
  const send = async () => {
    setBusy(true)
    const ok = await attempt(async () => {
      const { recipients } = await api.send({ title: title.trim(), text: text.trim(), group_keys: [...to], person_external_ids: [], choices: question ? C.choices : [], quiet: false })
      toast(fillTemplate(C.sent, { n: recipients }), { tone: 'success' })
    })
    setBusy(false)
    if (!ok) return
    onClose()
    await onSent()
  }
  return (
    <Sheet open onClose={onClose} title={C.write} fit
      footer={<Button variant="primary" size="lg" block disabled={busy || !to.length || !title.trim()} onClick={() => void send()}>{C.send}</Button>}>
      <div className={s.stack}>
        <div role="group" aria-label={C.to} className={s.choices}>
          {!groups.data && !groups.failed && <ShellLoader />}
          {groups.failed && <p className="form-warn" role="alert">{crewText().offline}</p>}
          {groups.data?.map((g) => (
            <Chip key={g.key} selected={to.includes(g.key)} onClick={() => setTo(to.includes(g.key) ? to.filter((k) => k !== g.key) : [...to, g.key])}>{g.name} · {g.people}</Chip>
          ))}
        </div>
        <label className="ip-field"><span>{C.subject}</span><input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="ip-field"><span>{C.text}</span><textarea className="ip-textarea" rows={4} value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} /></label>
        <div className={s.row}><span>{C.question}</span><OnOff question ariaLabel={C.question} value={question} onChange={setQuestion} /></div>
      </div>
    </Sheet>
  )
}

function AnswersSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const { api } = useCrew()
  const { data, failed } = useFetched(() => api.messageAnswers(id))
  const C = crewText().messages
  return (
    <Sheet open onClose={onClose} title={data?.title ?? C.answers} fit>
      {failed && <p className="form-warn" role="alert">{crewText().offline}</p>}
      {!data && !failed && <ShellLoader />}
      {data && (
        <div className={s.stack}>
          <p className={s.counts}>{data.choices.map((c) => `${c} ${data.people.filter((p) => p.choice === c).length}`).join(' · ')}</p>
          <ListCard>{data.people.map((p) => <ListRow key={p.person_id} title={p.name} end={p.choice ?? C.open} />)}</ListCard>
        </div>
      )}
    </Sheet>
  )
}
