import { useState } from 'react'
import { appConfig } from '../config/appConfig'
import { toast, undoToast } from '../lib/ui'
import { Button } from './Button'

/**
 * The typed corrections the closed Einsatz did not take (lib/keptCorrections), in the Verlauf's
 * delivery box: the text itself, to read and to copy. «Erledigt» drops it, with the way back.
 */
export function KeptCorrectionNotice({ texts, onChange }: {
  texts: readonly string[]
  onChange: (next: readonly string[]) => void
}) {
  const [copied, setCopied] = useState<readonly string[] | null>(null)
  if (!texts.length) return null
  const C = appConfig.copy.journal.keptCorrection
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(texts.join('\n\n'))
      setCopied(texts)
    } catch { toast(C.copyFailed, { icon: 'warn', tone: 'warn' }) }
  }
  return (
    <div className="jr-delivery" role="status">
      <strong>{C.title}</strong>
      <p>{C.body}</p>
      <div className="jr-kept ui-selectable">
        {texts.map((text, i) => <p key={i}>{text}</p>)}
      </div>
      <div className="jr-delivery-actions">
        <Button variant="primary" onClick={() => void copy()}>{copied === texts ? C.copied : C.copy}</Button>
        <Button onClick={() => { onChange([]); undoToast(C.dropped, () => onChange(texts)) }}>{C.done}</Button>
      </div>
    </div>
  )
}
