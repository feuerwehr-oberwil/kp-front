import { useMemo, useRef, useState } from 'react'
import { appConfig } from '../config/appConfig'
import { Icon } from '../lib/icons'
import { Sheet } from '../lib/overlays'
import { canShareLink, shareText } from '../lib/shareLink'
import { pointMessage } from '../lib/sharePoint'
import type { Drawing, Entity, LayerDef, LngLat } from '../types'
import { Button } from './Button'
import MiniKarte from './MiniKarte'
import s from './PointShareSheet.module.css'

const NO_ENTITIES: Entity[] = []
const NO_DRAWINGS: Drawing[] = []
const NO_SYMBOLS = {}

/**
 * «Punkt teilen», from the locked coordinate card (workspace/MapControls · CoordReadout): the point
 * on the bare base map to check it, an optional name, and the message exactly as it leaves. The
 * device's own share sheet or the clipboard takes it; the app sends, stores and logs nothing.
 */
export function PointShareSheet({ at, layers, onClose }: { at: LngLat; layers: LayerDef[]; onClose: () => void }) {
  const C = appConfig.copy.nav
  const P = appConfig.copy.preflight
  const [name, setName] = useState('')
  // stands until the message changes
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null)
  const message = useRef<HTMLParagraphElement>(null)
  const bases = useMemo(() => layers.filter((l) => l.base), [layers])
  const text = pointMessage(at, name)
  const canSend = canShareLink()

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied('yes')
    } catch {
      // the clipboard is closed to the page: the message is marked, ready for the device's own copy
      if (message.current) getSelection()?.selectAllChildren(message.current)
      setCopied('failed')
    }
  }

  return (
    <Sheet open onClose={onClose} title={C.pointShare} fit footer={<>
      <Button variant={canSend ? 'secondary' : 'primary'} icon={<Icon id={copied === 'yes' ? 'check' : 'copy'} />} onClick={() => void copy()}>
        {copied === 'yes' ? P.shareCopied : C.pointShareCopy}
      </Button>
      {canSend && <Button variant="primary" icon={<Icon id="share-ios" />} onClick={() => void shareText(text)}>{P.shareSend}</Button>}
    </>}>
      <div className={s.map} inert>
        <MiniKarte entities={NO_ENTITIES} drawings={NO_DRAWINGS} layers={bases} byName={NO_SYMBOLS} center={at}
          isVisible={(id) => !!bases.find((l) => l.id === id)?.visible} />
        <div className={`pick-reticle ${s.point}`} />
      </div>
      <label className="ip-field"><span>{C.pointShareName}</span>
        <input value={name} maxLength={80} autoComplete="off" onChange={(e) => { setName(e.target.value); setCopied(null) }} />
      </label>
      <div className="ip-field"><span>{C.pointShareMessage}</span>
        <p ref={message} className={s.message}>{text}</p>
        {copied === 'failed' && <p className={s.failed} role="status">{C.pointShareCopyFailed}</p>}
      </div>
    </Sheet>
  )
}
