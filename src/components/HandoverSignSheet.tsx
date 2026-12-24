// «Übergabe unterschreiben» – the sheet the RECEIVER of the site signs in, on the tablet that is
// handed to them (Rapport · Übergabe Einsatzort, docs/rapport.md). Opened from the section's
// «Unterschrift» line (ReportHandover). It shows what is signed – to whom, their phone, when, the
// one text – then the signer's name and the pad of the Rapport's own signatures.
// ⚠️ Everything belongs to ONE string, `part` (lib/handover · handoverScope): the sheet shows the
// values out of it, the ink is kept for it, and the signature is made over it. When the handover
// changes under the open sheet (another device), the new content shows, the ink is gone, and one
// line says so: strokes never stand under a text their signer did not see.
// ⚠️ `swipeToClose={false}`: the pad owns the vertical gesture (as in SignatureSheet).
// The ink is a draft (lib/draftKeep): a palm on the scrim, Esc or back keeps it with the name it
// was drawn under. Only «Abbrechen» and a made signature drop it.

import { useRef, useState } from 'react'
import { appConfig } from '../config/appConfig'
import { cx } from '../lib/cx'
import { clearDraft, keepDraft, readDraft } from '../lib/draftKeep'
import { stripUnprintable } from '../lib/format'
import { handoverOfScope } from '../lib/handover'
import { Sheet, SheetClose } from '../lib/overlays'
import { useScrollEdges } from '../lib/overlays/useScrollEdges'
import { pointAtField } from '../lib/pointAtField'
import { isBlank, type SignatureStrokes } from '../lib/reportSignature'
import { useIsPhone } from '../lib/useIsPhone'
import { Button } from './Button'
import { SignaturePad } from './SignaturePad'
import s from './SignatureSheet.module.css'

/** the kept ink: the handover it was drawn for, the signer's name, the strokes */
type InkDraft = { part: string; name: string; strokes: SignatureStrokes | null }
const INK_KEY = 'handover:ink'

export interface HandoverSignSubmit {
  name: string
  strokes: SignatureStrokes
  /** the handover as the sheet showed it – what the signature covers */
  part: string
}

/** The text the receiver signs, in a box that scrolls. An end that hides more of it fades: nobody
 *  signs a danger they did not know was there. Mounted with its text, so the ends are measured anew. */
function SignedText({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null)
  const edges = useScrollEdges(ref)
  return <p ref={ref} className={cx(s.signedText, edges)} tabIndex={0} aria-label={appConfig.copy.preflight.uebergabeZustandLabel}>{text}</p>
}

export function HandoverSignSheet({ open, onClose, part, placeDate, onSign }: {
  open: boolean
  onClose: () => void
  /** the handover as it stands, the string a signature hashes (reportPdfDirect · handoverPartOf) */
  part: string
  placeDate: string
  onSign: (v: HandoverSignSubmit) => Promise<boolean>
}) {
  const S = appConfig.copy.signature
  const { uebergabeAn: an = '', uebergabeTelefon: tel, uebergabeAt: when, uebergabeZustand: zustand } = handoverOfScope(part)
  const [kept] = useState(() => {
    const d = readDraft<InkDraft | null>(INK_KEY, null)
    return d && d.part === part ? d : null
  })
  const [name, setName] = useState(kept?.name ?? an)
  const [strokes, setStrokes] = useState<SignatureStrokes | null>(kept?.strokes ?? null)
  const [busy, setBusy] = useState(false)
  // the handover changed under the open sheet: before anything of the new content is on screen,
  // the ink of the old one is gone (state set while rendering, React's way to follow a prop)
  const [shown, setShown] = useState(part)
  const [changed, setChanged] = useState(false)
  if (shown !== part) {
    setShown(part)
    setChanged(true)
    setStrokes(null)
    if (handoverOfScope(shown).uebergabeAn !== an) setName(an) // another receiver, another signer
  }
  const keep = (n: string, ink: SignatureStrokes | null) => {
    if (isBlank(ink) && n === an) clearDraft(INK_KEY)
    else keepDraft<InkDraft>(INK_KEY, { part, name: n, strokes: isBlank(ink) ? null : ink })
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
      if (await onSign({ name: name.trim(), strokes, part })) { clearDraft(INK_KEY); onClose() }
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
      {changed && <p className={s.changed} role="status">{S.handoverChanged}</p>}
      {/* what is signed: to whom, their phone and when – never cut – then the text, in a box that
          scrolls, so a long one never pushes the pad off the screen */}
      <div className={s.whatLine}>
        <span className={`${s.whatText} ${s.whole}`}>
          <b>{an}</b>
          <span>{[tel, when].filter(Boolean).join(' · ')}</span>
        </span>
      </div>
      {zustand && <SignedText key={zustand} text={zustand} />}
      <label className={s.field}>
        <span className={s.label}>{S.name}</span>
        <input ref={nameRef} className="ip-input" value={name} autoComplete="off"
          onChange={(e) => { const v = stripUnprintable(e.target.value); setName(v); keep(v, strokes) }} />
      </label>
      <div ref={padRef}>
        {/* keyed: a stroke still under the finger when the handover changes ends with the old pad */}
        <SignaturePad key={part}
          value={strokes} onChange={(next) => { setStrokes(next); keep(name, next) }}
          placeDate={placeDate}
          clearLabel={S.clear} hint={S.padHint} ariaLabel={S.padAria} compact={phone}
        />
      </div>
    </Sheet>
  )
}
