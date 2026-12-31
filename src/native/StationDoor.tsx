// The app's first screen: which station does this iPhone belong to? Nothing is asked of iOS until
// somebody taps «QR-Code scannen».
import { useRef, useState } from 'react'
import '../app.css'
import { Button, IconButton } from '../components/Button'
import { PRIVACY_URL, stationCopy as C } from '../config/copy/de/station'
import { ShellLoader } from '../components/ShellLoader'
import { fillTemplate } from '../lib/format'
import { Icon, IconSprite } from '../lib/icons'
import { useQrCamera } from '../lib/useQrCamera'
import { RulesLine } from './RulesLine'
import { askStation, DEMO_STATION, einsatzPath, stationAddress, takeStation, type StationAnswer } from './station'
import s from './station.module.css'

type Step = { at: 'doors' } | { at: 'type'; text: string; problem?: string } | { at: 'scan' } | { at: 'searching'; url: string }
  | { at: 'found'; url: string; name: string | null; open?: string }
const host = (url: string) => new URL(url).host

export function StationDoor() {
  const [step, setStep] = useState<Step>({ at: 'doors' })
  const problem = (reason: Extract<StationAnswer, { ok: false }>['reason'], text: string) =>
    setStep({ at: 'type', text, problem: fillTemplate(C.problem[reason], { host: text }) })

  /** the search or connection under way; «Zurück» leaves it, and its late answer changes nothing */
  const asked = useRef(0)
  const [connecting, setConnecting] = useState(false)

  /** `open`: the Einsatz in a scanned link, opened once the station is connected */
  const search = async (text: string, open?: string) => {
    const ask = ++asked.current
    const url = stationAddress(text)
    if (!url) return problem('address', text)
    setStep({ at: 'searching', url })
    const answer = await askStation(url).catch(() => ({ ok: false, reason: 'unreachable' }) as const)
    if (ask !== asked.current) return
    if (answer.ok) setStep({ at: 'found', url: answer.url, name: answer.name, open })
    else problem(answer.reason, host(url))
  }
  const connect = async (url: string, open?: string) => {
    setConnecting(true)
    const answer = await takeStation(url, open).catch(() => ({ ok: false, reason: 'unreachable' }) as const)
    if (answer.ok) return // the page is loading anew
    setConnecting(false)
    problem(answer.reason, host(url))
  }

  if (step.at === 'scan') return <><IconSprite /><StationScan onCode={(text) => void search(text, einsatzPath(text) ?? undefined)} onBack={() => setStep({ at: 'doors' })} /></>
  return (
    <div className="login">
      <IconSprite />
      <main className="login-card">
        <div className={s.head}>
          <img className="login-logo" src="/icons/icon-192.png" alt="" width="44" height="44" />
          <div>
            <h1 className={s.title}>{step.at === 'found' ? C.found : C.title}</h1>
            {step.at === 'doors' && <p className={s.text}>{C.intro}</p>}
          </div>
        </div>
        {step.at === 'doors' && (
          <div className={s.doors}>
            <Door icon="scan" title={C.scan} sub={C.scanSub} onClick={() => setStep({ at: 'scan' })} />
            <Door icon="pen" title={C.type} sub={C.typeSub} onClick={() => setStep({ at: 'type', text: '' })} />
            <Door icon="eye" title={C.demo} sub={C.demoSub} onClick={() => void search(DEMO_STATION)} />
            <a className={s.privacy} href={PRIVACY_URL} target="_blank" rel="noopener">{C.privacy}</a>
          </div>
        )}
        {step.at === 'type' && (
          <form className={s.form} onSubmit={(e) => { e.preventDefault(); void search(step.text) }}>
            <label className="ip-field">
              <span>{C.address}</span>
              <input type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="go" autoFocus
                placeholder={C.addressPlaceholder} value={step.text} onChange={(e) => setStep({ at: 'type', text: e.target.value })} />
            </label>
            {step.problem && <p className="form-warn form-warn-compact" role="alert"><Icon id="warn" /><span className="form-warn-text">{step.problem}</span></p>}
            <Button type="submit" variant="primary" size="lg" block disabled={!step.text.trim()}>{C.search}</Button>
            <Button size="lg" block onClick={() => setStep({ at: 'doors' })}>{C.back}</Button>
          </form>
        )}
        {step.at === 'searching' && (
          <div className={s.form}>
            <p className={s.text} role="status">{step.url === DEMO_STATION ? C.searchingDemo : C.searching}</p>
            <Button size="lg" block onClick={() => { asked.current++; setStep(step.url === DEMO_STATION ? { at: 'doors' } : { at: 'type', text: host(step.url) }) }}>{C.back}</Button>
          </div>
        )}
        {step.at === 'found' && (
          <div className={s.form}>
            <div className={s.station}>
              <strong>{step.name ?? C.unnamed}</strong>
              <span>{host(step.url)}</span>
            </div>
            <RulesLine before={C.rulesConnect} />
            <Button variant="primary" size="lg" block disabled={connecting} aria-busy={connecting || undefined} icon={connecting ? <ShellLoader /> : undefined} onClick={() => void connect(step.url, step.open)}>{C.connect}</Button>
            <Button size="lg" block disabled={connecting} onClick={() => setStep({ at: 'doors' })}>{C.other}</Button>
          </div>
        )}
      </main>
    </div>
  )
}

function Door({ icon, title, sub, onClick }: { icon: Parameters<typeof Icon>[0]['id']; title: string; sub: string; onClick: () => void }) {
  return (
    <button type="button" className={s.door} onClick={onClick}>
      <Icon id={icon} />
      <span><strong>{title}</strong><small>{sub}</small></span>
      <Icon id="chevron" />
    </button>
  )
}

/** Any code with a link of the station: the poster, a shared Einsatz, the QR on its website. */
function StationScan({ onCode, onBack }: { onCode: (text: string) => void; onBack: () => void }) {
  const { videoRef, phase } = useQrCamera((texts) => {
    const link = texts.find((text) => /^https?:\/\//i.test(text) && stationAddress(text))
    if (link) onCode(link)
  })
  const state = phase === 'starting' ? C.scanStarting : phase === 'denied' ? C.scanDenied : phase === 'nocam' ? C.scanNoCamera : ''
  return (
    <div className={s.scan}>
      <div className={s.scanHead}>
        <IconButton label={C.back} variant="secondary" onClick={onBack}><Icon id="chevron-left" /></IconButton>
        <h1 className={s.title}>{C.scanTitle}</h1>
      </div>
      <video ref={videoRef} className={s.video} playsInline muted />
      <p className={s.scanText} role="status">{state || C.scanHint}</p>
    </div>
  )
}
