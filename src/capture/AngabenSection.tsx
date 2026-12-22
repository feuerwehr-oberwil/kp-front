// «Einsatzangaben» on the capture page: Einsatzleiter, Kontaktperson (+ Telefon), Gerettete and the
// Kurzbericht. Unconditional — its fields are the rapport's own, not station config.

import { appConfig } from '../config/appConfig'
import { telHref } from '../lib/format'
import { Icon } from '../lib/icons'
import { Combo } from '../components/Combo'
import { Stepper } from '../components/Stepper'
import type { ReportMeta } from '../lib/workspace'
import type { IncidentMeta, Workspace } from '../lib/incidents'
import type { CaptureAction, CapturePerson } from '../lib/captureClient'
import { AccSection } from './AccSection'
import { DraftField } from './DraftField'

/** the fields whose text is saved while it is typed */
export type TextField = 'kontaktperson' | 'kontaktpersonTelefon' | 'summary'

/** the shell's wiring for one section (CaptureApp owns which one is open) */
type Shell = { open: boolean; onToggle: () => void; sectionRef: (el: HTMLElement | null) => void }

type Props = Shell & {
  incident: IncidentMeta
  rm: ReportMeta | undefined
  roster: CapturePerson[]
  rankOf: (name: string) => string | undefined
  kontaktperson: string | undefined
  kontaktTel: string | undefined
  savedPersonen: number | null
  savedTiere: number | null
  setGerettete: (personen: number | null, tiere: number | null) => void
  run: (action: CaptureAction) => Promise<Workspace | null>
  /** the debounced text fields' save (CaptureApp · saveText); true when there was nothing to save */
  saveText: (field: TextField, text: string | undefined) => Promise<boolean>
}

/** The Angaben section. */
export function AngabenSection({
  open, onToggle, sectionRef, incident, rm, roster, rankOf, kontaktperson, kontaktTel, savedPersonen, savedTiere,
  setGerettete, run, saveText,
}: Props) {
  const C = appConfig.copy.capture
  return (
    <AccSection open={open} label={C.sectionAngaben} onToggle={onToggle} sectionRef={sectionRef}
      sub={[C.einsatzleiter, C.kontaktperson, C.gerettete, C.kurzberichtHead].join(' · ')}>
      <div className="cv-row" data-step="einsatzleiter">
        <span>{C.einsatzleiter}</span>
        <div className="cv-rueck-name">
          <Combo
            value={rm?.einsatzleiter ?? ''}
            options={roster.map((p) => p.display_name)}
            placeholder={C.rueckName}
            allowCustom
            officerFilter
            rankOf={rankOf}
            onChange={(v) => {
              void run({ kind: 'setMeta', patch: { einsatzleiter: v || undefined }, pick: { roster, vonIso: incident.started_at } })
            }}
          />
        </div>
      </div>
      <div className="cv-row" data-step="kontaktperson">
        <span>{C.kontaktperson}</span>
        <div className="cv-row-controls cv-kontakt">
          <DraftField key={`${incident.id}:kontaktperson`} incidentId={incident.id} field="kontaktperson"
            saved={kontaktperson ?? ''} className="cv-input" wrapClassName="cv-kontakt-name" placeholder={C.kontaktpersonPlaceholder}
            ariaLabel={C.kontaktperson} autoCapitalize="words" enterKeyHint="done"
            commit={(raw) => saveText('kontaktperson', raw.trim())} />
          <DraftField key={`${incident.id}:kontaktpersonTelefon`} incidentId={incident.id} field="kontaktpersonTelefon"
            saved={kontaktTel ?? ''} className="cv-input" wrapClassName="cv-kontakt-tel" placeholder={C.kontaktpersonTelefonPlaceholder}
            ariaLabel={C.kontaktpersonTelefon} tel enterKeyHint="done"
            commit={(raw) => saveText('kontaktpersonTelefon', raw.trim())} />
          {/* dials the SAVED number — this surface lives on the phone in someone's hand */}
          {telHref(kontaktTel) && (
            <a className="cv-call" href={telHref(kontaktTel)}
              aria-label={C.kontaktpersonCall} title={C.kontaktpersonCall}>
              <Icon id="phone" />
            </a>
          )}
        </div>
      </div>
      <div className="cv-row">
        <span>{C.gerettete}</span>
        {/* «–» while unanswered and the ✕ always standing, disabled while empty — the Rapport's
            Gerettete pair, one look for one question (29.09.2026; the ✕ came and went here until
            the UX pattern sweep, 29.11.2026, and the row shifted with it) */}
        <div className="cv-row-controls cv-counts">
          <label className="cv-count-row"><span>{C.gerettetePersonen}</span>
            <Stepper value={savedPersonen} min={0} max={999} seed={1} ariaLabel={C.gerettetePersonen}
              onChange={(v) => setGerettete(v, savedTiere)}
              onClear={() => setGerettete(null, savedTiere)} canClear={savedPersonen != null} />
          </label>
          <label className="cv-count-row"><span>{C.geretteteTiere}</span>
            <Stepper value={savedTiere} min={0} max={999} seed={1} ariaLabel={C.geretteteTiere}
              onChange={(v) => setGerettete(savedPersonen, v)}
              onClear={() => setGerettete(savedPersonen, null)} canClear={savedTiere != null} />
          </label>
        </div>
      </div>
      {/* Kurzbericht lives HERE (moved from its own Bericht section 2026-07-18 —
          one section fewer; Bemerkungen dropped: it only duplicated confusion) */}
      <div className="cv-row top" data-step="kurzbericht">
        <span>{C.kurzberichtHead}</span>
        <DraftField key={`${incident.id}:summary`} incidentId={incident.id} field="summary"
          textarea saved={rm?.summary ?? ''} className="cv-input cv-textarea" placeholder={C.kurzberichtPlaceholder}
          ariaLabel={C.kurzberichtHead} autoCapitalize="sentences"
          commit={(raw) => saveText('summary', raw.trim() || undefined)} />
      </div>
    </AccSection>
  )
}
