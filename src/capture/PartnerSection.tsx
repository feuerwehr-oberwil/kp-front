// «Partnerorganisationen» on the capture page.
// ⚠️ Partnerorganisationen and Beilagen used to be two rows INSIDE Angaben. Each grows
// into a stack of its own, and a label sitting in the left gutter next to a three-row
// block lines up with nothing — so they became sections like Personen and Material.
// Every block on this page now opens and closes the same way.
// the same two fields the tablet asks for: which organisation (the station's own
// list, free text allowed) and one free line for whatever is worth saying. It rides
// `reportMeta`, which the poster already reads and writes — nothing new is exposed.

import type { Dispatch, SetStateAction } from 'react'
import { appConfig } from '../config/appConfig'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import { IconButton } from '../components/Button'
import type { PartnerContact } from '../lib/workspace'
import type { Workspace } from '../lib/incidents'
import type { CaptureAction } from '../lib/captureClient'
import { TickRow } from '../components/TickRow'
import { ClearableInput } from '../components/ClearableInput'
import { useFieldDraft } from '../lib/useFieldDraft'
import { AccSection } from './AccSection'


/** the shell's wiring for one section (CaptureApp owns which one is open) */
type Shell = { open: boolean; onToggle: () => void; sectionRef: (el: HTMLElement | null) => void }

type Props = Shell & {
  busy: boolean
  partners: PartnerContact[]
  /** the station's list, ticked or not, then anything recorded that is not on it (`i` = index in partners, −1 = unticked) */
  partnerRows: { org: string; i: number; custom: boolean }[]
  partnerDraft: string
  setPartnerDraft: Dispatch<SetStateAction<string>>
  commitPartner: () => void
  savePartner: (i: number, over: Partial<PartnerContact>) => void
  removePartner: (i: number) => void
  run: (action: CaptureAction) => Promise<Workspace | null>
}

/** A ticked row's organisation name or free line: THE one-line field with its ✕ (ClearableInput,
 *  as on the Rapport's twin of this list), written when it is left – also when it goes without a
 *  blur, the page left or the section closed under it (lib/useFieldDraft, UX pattern sweep
 *  29.11.2026). The ✕ on an unfocused field writes the empty line at once. */
function PartnerField({ saved, write, placeholder, label, disabled }: {
  saved: string
  write: (v: string) => void
  placeholder: string
  label: string
  disabled: boolean
}) {
  const draft = useFieldDraft(saved, write)
  return (
    <ClearableInput className="cv-input" value={draft.value} onChange={draft.change} onCommit={draft.commit}
      placeholder={placeholder} aria-label={label} disabled={disabled} />
  )
}

/** The Partnerorganisationen section: one tick row per organisation, then the type-to-add field. */
export function PartnerSection({
  open, onToggle, sectionRef, busy, partners, partnerRows, partnerDraft, setPartnerDraft, commitPartner, savePartner,
  removePartner, run,
}: Props) {
  const C = appConfig.copy.capture
  return (
    <AccSection open={open} label={C.partnersHead}
      sub={partners.length ? fillTemplate(C.partnerCount, { n: partners.length }) : C.partnerNone}
      onToggle={onToggle} sectionRef={sectionRef}>
      <div className="cv-partners">
        {partnerRows.map((r) => {
          const on = r.i >= 0
          return (
            <div className={`cv-partner${on ? ' on' : ''}`} key={r.custom ? `c${r.i}` : r.org}>
              {/* a free row names itself in its own field — see the Rapport sheet */}
              <TickRow
                className={r.custom ? undefined : 'cv-partner-tick'} checked={on} disabled={busy}
                aria-label={r.org || C.partnerOrg}
                onToggle={() => (on
                  ? removePartner(r.i)
                  : void run({ kind: 'setMeta', patch: { partnerContacts: [...partners, { org: r.org }] } }))}
              >
                {r.custom ? undefined : r.org}
              </TickRow>
              {on && r.custom && (
                <PartnerField saved={partners[r.i].org ?? ''} placeholder={C.partnerOrg} label={C.partnerOrg} disabled={busy}
                  write={(v) => savePartner(r.i, { org: v.trim() })} />
              )}
              {on && (
                <PartnerField saved={partners[r.i].note ?? ''} placeholder={C.partnerNote}
                  label={`${r.org || C.partnerOrg} – ${C.partnerNote}`} disabled={busy}
                  write={(v) => savePartner(r.i, { note: v.trim() || undefined })} />
              )}
              {on && r.custom && (
                <IconButton className="cv-row-glyph" label={C.partnerRemove} disabled={busy} onClick={() => removePartner(r.i)}>
                  <Icon id="trash" />
                </IconButton>
              )}
            </div>
          )
        })}
        {/* the list covers the usual partners; the unexpected one still has to fit — and
            it fits by being TYPED, not by opening a blank row first (see addPartner).
            ⚠️ A PLAIN field since 18.09.2026, not a picker: the menu suggested the
            station's own organisations, i.e. the very rows standing above it.
            A <fieldset> because `run()` drops a save that lands while another is in
            flight: an add nobody can see fail is worse than a control that is briefly
            not tappable. */}
        <fieldset className="cv-partner-add" disabled={busy}>
          {/* Return adds and keeps the keys up for the next one (the caller's key wins over the
              field's «Fertig», ClearableInput) */}
          <ClearableInput
            className="cv-input" value={partnerDraft} placeholder={C.partnerPlaceholder} aria-label={C.partnerAdd}
            maxLength={80}
            onChange={setPartnerDraft}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitPartner() } }}
          />
          <IconButton className="cv-row-glyph" label={C.partnerAdd} disabled={!partnerDraft.trim()} onClick={commitPartner}>
            <Icon id="plus" />
          </IconButton>
        </fieldset>
      </div>
    </AccSection>
  )
}
