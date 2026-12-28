// «Dieses Gerät»: what this device can do without a network and whether it hears an alarm. One look for
// both doors – the phone apps' page (OfflineScreen) and the browser's (WebDevicePage): the state on a
// card with its ONE button, then the groups. The sign on the Karte and the row in Einstellungen show
// the same state with the same glyph.
import type { ComponentProps, ReactNode } from 'react'
import { appConfig } from '../../config/appConfig'
import { Icon } from '../../lib/icons'
import { Button, IconButton } from '../Button'
import { ListRow } from '../ListRow'
import s from './DevicePage.module.css'

export type DeviceKind = 'ready' | 'load' | 'warn' | 'down' | 'pending'

export interface DeviceState {
  kind: DeviceKind
  /** the answer in a few words, and one sentence to it */
  head: string
  sub?: string
  /** the word on the sign (the Karte head has room for one or two) */
  word: string
  /** how much of the download is done, where that is known */
  percent?: number
}

const RING = 2 * Math.PI * 9.5
const MARK = {
  ready: 'M7.8 12.4l2.9 2.9 5.6-6.1',
  load: 'M12 7.6v8M8.8 12.6l3.2 3.2 3.2-3.2',
  warn: 'M12 7v5.6M12 16.2v.1',
  down: 'M8.8 8.8l6.4 6.4M15.2 8.8l-6.4 6.4',
  pending: 'M12 8v4.2l2.6 1.6',
}

/** THE state glyph: a ring that is whole (ready), fills (loading), or is broken (no connection). */
export function StateGlyph({ kind, percent, className }: { kind: DeviceKind; percent?: number; className?: string }) {
  return (
    <svg className={`${s.glyph} ${className ?? ''}`} viewBox="0 0 24 24" data-kind={kind} aria-hidden>
      <circle cx="12" cy="12" r="9.5" className={kind === 'load' ? s.track : undefined} strokeDasharray={kind === 'down' ? '4.5 5.45' : undefined} />
      {kind === 'load' && <circle cx="12" cy="12" r="9.5" transform="rotate(-90 12 12)" strokeDasharray={`${RING * Math.max(4, percent ?? 20) / 100} ${RING}`} />}
      <path d={MARK[kind]} />
    </svg>
  )
}

/** The page's own frame: ‹ and its name, then one column. */
export function DeviceFrame({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  return <>
    <header className={s.head} data-bar="">
      <IconButton label={appConfig.copy.karte.offlineScreen.back} onClick={onClose}><Icon id="chevron-left" /></IconButton>
      <h1>{appConfig.copy.settings.deviceGroup}</h1>
    </header>
    <div className={s.body}>{children}</div>
  </>
}

export interface DeviceAction { label: string; icon: string; onClick: () => void; busy?: boolean; primary?: boolean }

/** The answer card, with at most one button: what helps most right now. */
export function DeviceAnswer({ state, action }: { state: DeviceState; action?: DeviceAction | null }) {
  return (
    <section className={s.answer} data-device-answer={state.kind}>
      <div className={s.answerTop}>
        <StateGlyph kind={state.kind} percent={state.percent} />
        <div><h2 data-status={state.kind}>{state.head}</h2>{state.sub && <p>{state.sub}</p>}</div>
      </div>
      {action && <Button variant={action.primary ? 'primary' : 'secondary'} icon={<Icon id={action.icon} />}
        disabled={action.busy} aria-busy={action.busy || undefined} onClick={action.onClick}>{action.label}</Button>}
    </section>
  )
}

export const RowIcon = ({ id }: { id: string }) => <span className={s.tile}><Icon id={id} /></span>

/** One thing the device holds: ready is a quiet tick, only what needs a look says so in a word. */
export function DeviceRow({ icon, status, word, ...row }: Omit<ComponentProps<typeof ListRow>, 'lead' | 'end'> & {
  icon?: string
  /** `quiet`: true, and nothing to do about it */
  status: 'ready' | 'warn' | 'down' | 'quiet'
  word: string
}) {
  return <ListRow {...row} data-row-status={status} lead={icon ? <RowIcon id={icon} /> : <span />}
    end={word && <span data-status={status}>{status === 'ready' ? <><Icon id="check" className={s.tick} /><span className="sr-only">{word}</span></> : word}</span>} />
}

/** The sign in the Karte head. Its caller shows it only while something is the matter. */
export function DeviceSign({ kind, word, percent, onOpen }: Pick<DeviceState, 'kind' | 'word' | 'percent'> & { onOpen: () => void }) {
  const name = `${word} – ${appConfig.copy.settings.deviceGroup}`
  return <button type="button" className={s.sign} data-device-sign={kind} title={name} aria-label={name} onClick={onOpen}>
    <StateGlyph kind={kind} percent={percent} /><span>{word}</span>
  </button>
}
