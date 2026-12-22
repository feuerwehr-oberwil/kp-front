import { useRef, useState } from 'react'
import { pointAtField } from '../lib/pointAtField'
import { appConfig } from '../config/appConfig'
import { fillTemplate } from '../lib/format'
import { Sheet, SheetClose } from '../lib/overlays'
import type { SignatureRole, SignatureStrokes } from '../lib/reportSignature'
import { isBlank } from '../lib/reportSignature'
import { clearDraft, keepDraft, readDraft } from '../lib/draftKeep'
import type { Person } from '../types'
import { Button } from './Button'
import { Icon } from '../lib/icons'
import { PersonField, type Slot } from './PersonField'
import { Segmented } from './Segmented'
import { useIsPhone } from '../lib/useIsPhone'
import { SignaturePad } from './SignaturePad'
import s from './SignatureSheet.module.css'

// «Rapport unterschreiben» — the one place a signature is drawn (Rapport · Unterschriften card).
// The role is a CHOICE in the form («Unterschreibt als»), the Segmented's blue, not a tab: it is an
// answer, not a place (docs/ui-conventions · Selected). The name is the roster picker, prefilled;
// for the Einsatzleiter it IS the Rapport's Einsatzleiter, written back when the signature is made.
// An open Rapport without an Einsatzende says so above the pad, with «Jetzt eintragen»: the close
// would write one later, which changes the signed part and voids the signature (owner, 14.11.2026).
// ⚠️ `swipeToClose={false}`: the pad owns the vertical gesture — a downward stroke of a signature
// must never dismiss the sheet it is being written on.
// The drawn ink is a draft per role AND signer (UX pattern sweep 29.11.2026: a palm on the scrim
// beside the iPad, Esc, back or a role switch dropped it): any close keeps it, a reopen gives it
// back with the name it was drawn for – while the Rapport still names the signer it opened with
// (`inkDraft`). Ink belongs to the name it was drawn under: another name is a blank pad, and the
// first name's ink comes back with it – one person's signature never stands under another's name.
// A roster person is known by their id, so two people of one name never share ink.
// Ink drawn before any name was chosen goes with the first name picked.
// Only «Abbrechen» and a made signature drop it – the made one only its own ink.

/** One role's kept ink (lib/draftKeep, this Einsatz): the ink per signer, the name the sheet
 *  showed last, and the Rapport's signer for that role when it was drawn – another signer there
 *  is a fresh pad. */
type InkDraft = { from: string; slot?: Slot; inks: Record<string, SignatureStrokes> }
/** who ink is filed under: a roster person by id, a typed name by the name, nobody yet as '' */
const signer = (sl: Slot) => sl.personId ? `id:${sl.personId}` : sl.name.trim() ? `name:${sl.name.trim()}` : ''
/** a name's ink – own keys only: a typed name is any string («constructor» too) */
const inkOf = (byName: Record<string, SignatureStrokes>, name: string): SignatureStrokes | null =>
  Object.prototype.hasOwnProperty.call(byName, name) ? byName[name] : null
const inkKey = (r: SignatureRole) => `signature:ink:${r}`
/** A made signature drops its own ink – the version it was made from, read from the store as it
 *  stands now: other signers' ink, and ink drawn while the signature was on its way, stay. */
const dropSigned = (r: SignatureRole, who: string, made: SignatureStrokes) => {
  const d = readDraft<InkDraft | null>(inkKey(r), null)
  if (!d || inkOf(d.inks, who) !== made) return
  const { [who]: _made, ...rest } = d.inks
  // the next open shows the Rapport's signer again, not the one who just signed
  if (Object.keys(rest).length) keepDraft<InkDraft>(inkKey(r), { from: d.from, inks: rest })
  else clearDraft(inkKey(r))
}
/** the role's kept ink, if it was drawn while the Rapport named the signer `from` for it */
const inkDraft = (r: SignatureRole, from: string): InkDraft | null => {
  const d = readDraft<InkDraft | null>(inkKey(r), null)
  return d && d.from === from ? d : null
}
const ROLES: readonly SignatureRole[] = ['el', 'kdt']

export interface SignSubmit {
  role: SignatureRole
  slot: Slot
  strokes: SignatureStrokes
}

export function SignatureSheet({
  open, onClose, initialRole, signedRoles, elName, kdtName, summary, placeDate, onViewPdf, onSign,
  personnel, presentIds, rolesById, onAddGuest, onSetEndNow,
}: {
  open: boolean
  onClose: () => void
  initialRole: SignatureRole
  /** roles whose signature still holds — offered, but greyed with their time */
  signedRoles: Partial<Record<SignatureRole, string>>
  elName: Slot
  kdtName: Slot
  summary: { einsatz: string; zeiten?: string; personen: number; positionen: number }
  placeDate: string
  onViewPdf?: () => void
  onSign: (v: SignSubmit) => Promise<boolean>
  personnel: Person[]
  presentIds: Set<string>
  rolesById?: Map<string, string>
  onAddGuest?: (name: string) => string | undefined
  /** set only while the Einsatzende is empty on an open Rapport: writes «jetzt» into it */
  onSetEndNow?: () => void
}) {
  const S = appConfig.copy.signature
  const [role, setRole] = useState<SignatureRole>(initialRole)
  // the Rapport's names as the sheet opened – what a kept ink is checked against
  const [opened] = useState<Record<SignatureRole, Slot>>(() => ({ el: elName, kdt: kdtName }))
  const [names, setNames] = useState<Record<SignatureRole, Slot>>(() => ({
    el: inkDraft('el', signer(opened.el))?.slot ?? opened.el,
    kdt: inkDraft('kdt', signer(opened.kdt))?.slot ?? opened.kdt,
  }))
  const [inks, setInks] = useState<Record<SignatureRole, Record<string, SignatureStrokes>>>(() => ({
    el: inkDraft('el', signer(opened.el))?.inks ?? {},
    kdt: inkDraft('kdt', signer(opened.kdt))?.inks ?? {},
  }))
  const [busy, setBusy] = useState(false)
  const slot = names[role]
  const strokes = inkOf(inks[role], signer(slot))
  /** keep the role's ink and name for the next open – nothing kept while there is neither */
  const keep = (r: SignatureRole, sl: Slot, byName: Record<string, SignatureStrokes>) => {
    if (!Object.keys(byName).length && signer(sl) === signer(opened[r])) clearDraft(inkKey(r))
    else keepDraft<InkDraft>(inkKey(r), { from: signer(opened[r]), slot: sl, inks: byName })
  }
  const setStrokes = (next: SignatureStrokes | null) => {
    const { [signer(slot)]: _was, ...rest } = inks[role]
    const byName = isBlank(next) || !next ? rest : { ...rest, [signer(slot)]: next }
    setInks((m) => ({ ...m, [role]: byName }))
    keep(role, slot, byName)
  }
  const setSlot = (next: Slot) => {
    // ink drawn before any name was chosen is the first chosen name's
    const { '': unnamed, ...named } = inks[role]
    const byName = unnamed && signer(next) && !inkOf(named, signer(next)) ? { ...named, [signer(next)]: unnamed } : inks[role]
    setNames((n) => ({ ...n, [role]: next }))
    setInks((m) => ({ ...m, [role]: byName }))
    keep(role, next, byName)
  }
  /** «Abbrechen»: the sheet's one discard – every role's kept ink goes */
  const cancel = () => { for (const r of ROLES) clearDraft(inkKey(r)) }
  const ready = !isBlank(strokes) && !!slot.name.trim() && !busy
  // a blocked «Bestätigen» points at what is missing – the name, else the pad (ui-conventions ·
  // F2, duck sweep ELEM.4); only a signature in flight (`busy`) is natively disabled
  const nameRef = useRef<HTMLDivElement>(null)
  const padRef = useRef<HTMLDivElement>(null)
  const pointAtMissing = () => (!slot.name.trim()
    ? pointAtField(nameRef.current, { focus: nameRef.current?.querySelector<HTMLElement>('input') })
    : pointAtField(padRef.current?.querySelector<HTMLElement>('[role="img"]')))

  const submit = async () => {
    if (!ready || !strokes) return
    setBusy(true)
    try {
      if (await onSign({ role, slot: { ...slot, name: slot.name.trim() }, strokes })) { dropSigned(role, signer(slot), strokes); onClose() }
    } finally {
      setBusy(false)
    }
  }

  // on a phone the pad must be on screen without scrolling: the name's hint goes (the picker still
  // says which name it is) and the PDF button says «PDF»
  const phone = useIsPhone()
  const NO_IDS = new Set<string>()
  return (
    <Sheet open={open} onClose={onClose} fit sheetClassName={s.sheet} title={S.sheetTitle} swipeToClose={false}
      footer={<>
        <SheetClose onClick={cancel}>{S.cancel}</SheetClose>
        <Button variant="primary" disabled={busy} aria-disabled={!ready} onClick={ready ? () => void submit() : pointAtMissing}>{S.confirm}</Button>
      </>}
    >
      {/* What is signed, in two lines beside the PDF it prints as — the same on every device
          (owner, 15.10.2026: one compact block, a real button instead of an underlined link) */}
      <div className={s.whatLine}>
        <span className={s.whatText}>
          <b>{summary.einsatz}</b>
          <span>{[phone ? undefined : summary.zeiten, fillTemplate(S.personen, { n: summary.personen }), fillTemplate(S.positionen, { n: summary.positionen })].filter(Boolean).join(' · ')}</span>
        </span>
        {/* «PDF», the word the Rapport head uses for the same document on a phone */}
        {onViewPdf && <Button icon={<Icon id="doc" />} onClick={onViewPdf} aria-label={S.viewPdf}>{phone ? appConfig.copy.preflight.pdfShort : S.viewPdf}</Button>}
      </div>
      {onSetEndNow && (
        <div className={s.endMissing} role="status">
          <Icon id="warn" />
          <span className={s.endText}>{S.endMissing}</span>
          <Button onClick={onSetEndNow}>{S.endNow}</Button>
        </div>
      )}
      <div className={s.field}>
        <span className={s.label}>{S.signsAs}</span>
        <Segmented<SignatureRole>
          ariaLabel={S.signsAs}
          value={role}
          // a switch keeps each role's own ink: the other role's pad shows its own
          onChange={setRole}
          options={([['el', S.roleEl], ['kdt', S.roleKdt]] as const).map(([v, label]) => ({
            value: v,
            disabled: !!signedRoles[v] && v !== role,
            label: signedRoles[v] ? <>{label} <span className={s.done}>✓ {signedRoles[v]}</span></> : label,
          }))}
        />
      </div>
      <div className={s.field} ref={nameRef}>
        <PersonField
          label={S.name} placeholder={S.namePlaceholder}
          value={slot}
          onChange={setSlot}
          personnel={personnel} legacyRoster={[]} presentIds={presentIds}
          assignedIds={NO_IDS} usedIds={NO_IDS} usedNames={NO_IDS}
          rolesById={rolesById}
          onAddGuest={role === 'el' ? onAddGuest : undefined}
          rankFirst officerFilter
        />
        {!phone && <span className={s.hint}>{role === 'el' ? S.elNameHint : S.kdtNameHint}</span>}
      </div>
      <div ref={padRef}>
        <SignaturePad
          value={strokes} onChange={setStrokes}
          placeDate={placeDate}
          clearLabel={S.clear} hint={S.padHint} ariaLabel={S.padAria} compact={phone}
        />
      </div>
    </Sheet>
  )
}
