// «Übergabe unterschreiben» – the sheet the RECEIVER of the site signs in, on the tablet that is
// handed to them (Rapport · Übergabe Einsatzort, docs/rapport.md). Opened from the section's
// «Unterschrift» line (ReportHandover). It shows what is signed – to whom, when, the one text –
// then the signer's name and the pad of the Rapport's own signatures.
// ⚠️ `swipeToClose={false}`: the pad owns the vertical gesture (as in SignatureSheet).
// The ink is a draft (lib/draftKeep): a palm on the scrim, Esc or back keeps it with the name it
// was drawn under, while the handover still names the same receiver. Only «Abbrechen» and a made
// signature drop it.

import { useRef, useState } from 'react'
import { appConfig } from '../config/appConfig'
import { clearDraft, keepDraft, readDraft } from '../lib/draftKeep'
import { stripUnprintable } from '../lib/format'
import { Sheet, SheetClose } from '../lib/overlays'
import { pointAtField } from '../lib/pointAtField'
import { isBlank, type SignatureStrokes } from '../lib/reportSignature'
import { useIsPhone } from '../lib/useIsPhone'
import { Button } from './Button'
import { SignaturePad } from './SignaturePad'
import s from './SignatureSheet.module.css'

/** the kept ink: the receiver the handover named when it was drawn, the signer's name, the strokes */
type InkDraft = { an: string; name: string; strokes: SignatureStrokes | null }
const INK_KEY = 'handover:ink'

export interface HandoverSignSubmit {
  name: string
  strokes: SignatureStrokes
}

export function HandoverSignSheet({ open, onClose, an, when, zustand, placeDate, onSign }: {
  open: boolean
  onClose: () => void
  /** «Übergeben an» as recorded – the name the sheet offers, and what a kept ink is checked against */
  an: string
  /** «Zeit der Übergabe» as the form reads it, if recorded */
  when?: string
  /** the handover's one text */
  zustand: string
  placeDate: string
  onSign: (v: HandoverSignSubmit) => Promise<boolean>
}) {
  const S = appConfig.copy.signature
  const P = appConfig.copy.preflight
  const [kept] = useState(() => {
    const d = readDraft<InkDraft | null>(INK_KEY, null)
    return d && d.an === an ? d : null
  })
  const [name, setName] = useState(kept?.name ?? an)
  const [strokes, setStrokes] = useState<SignatureStrokes | null>(kept?.strokes ?? null)
  const [busy, setBusy] = useState(false)
  const keep = (n: string, ink: SignatureStrokes | null) => {
    if (isBlank(ink) && n === an) clearDraft(INK_KEY)
    else keepDraft<InkDraft>(INK_KEY, { an, name: n, strokes: isBlank(ink) ? null : ink })
  }
  const ready = !isBlank(strokes) && !!name.trim() && !busy
  // a blocked «Unterschreiben» points at what is missing – the name, else the pad
  const nameRef = useRef<HTMLInputElement>(null)
  const padRef = useRef<HTMLDivElement>(null)
  const pointAtMissing = () => (!name.trim()
    ? pointAtField(nameRef.current, { focus: nameRef.current })
    : pointAtField(padRef.current?.querySelector<HTMLElement>('[role="img"]')))
  const submit = async () => {
    if (!ready || !strokes) return
    setBusy(true)
    try {
      if (await onSign({ name: name.trim(), strokes })) { clearDraft(INK_KEY); onClose() }
    } finally {
      setBusy(false)
    }
  }
  const phone = useIsPhone()
  return (
    <Sheet open={open} onClose={onClose} fit sheetClassName={s.sheet} title={S.handoverSheetTitle} swipeToClose={false}
      footer={<>
        <SheetClose onClick={() => clearDraft(INK_KEY)}>{S.cancel}</SheetClose>
        <Button variant="primary" disabled={busy} aria-disabled={!ready} onClick={ready ? () => void submit() : pointAtMissing}>{S.confirm}</Button>
      </>}
    >
      {/* what is signed: to whom and when on two lines, then the text – in a box that scrolls, so
          a long one never pushes the pad off the screen */}
      <div className={s.whatLine}>
        <span className={s.whatText}>
          <b>{an}</b>
          <span>{[P.sectionUebergabe, when].filter(Boolean).join(' · ')}</span>
        </span>
      </div>
      {zustand.trim() && <p className={s.signedText} tabIndex={0} aria-label={P.uebergabeZustandLabel}>{zustand.trim()}</p>}
      <label className={s.field}>
        <span className={s.label}>{S.name}</span>
        <input ref={nameRef} className="ip-input" value={name} autoComplete="off"
          onChange={(e) => { const v = stripUnprintable(e.target.value); setName(v); keep(v, strokes) }} />
      </label>
      <div ref={padRef}>
        <SignaturePad
          value={strokes} onChange={(next) => { setStrokes(next); keep(name, next) }}
          placeDate={placeDate}
          clearLabel={S.clear} hint={S.padHint} ariaLabel={S.padAria} compact={phone}
        />
      </div>
    </Sheet>
  )
}
