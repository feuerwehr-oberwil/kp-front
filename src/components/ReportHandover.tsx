// The Rapport's section «Übergabe Einsatzort» (24.12.2026, docs/rapport.md · Übergabe Einsatzort):
// to whom the site was handed over (with a phone), when, and ONE free text on its state and the
// dangers that stay. Rendered by ReportPreflight between «Zeiten» and «Nachbearbeitung». Optional:
// nothing asks for it. The parent owns the synced values and writes the blob (the ContactRow
// pattern); this only draws the fields.

import type { ComponentProps, ReactNode } from 'react'
import { appConfig } from '../config/appConfig'
import { stripUnprintable } from '../lib/format'
import { serverNowIso } from '../lib/serverClock'
import { useGrowToText } from '../lib/useGrowToText'
import { ClearableInput } from './ClearableInput'
import { DateTimeField } from './TimeField'

/** A textarea as tall as its text (lib/useGrowToText) – the receiver and the handover text */
function GrowingTextarea(props: ComponentProps<'textarea'>) {
  const ref = useGrowToText()
  return <textarea ref={ref} {...props} />
}

/** The four handover fields. `onAn` … `onZustand` get the value as typed (the parent trims for
 *  the blob); `readOut` draws a recorded value for a session that cannot change it; `whenOf`
 *  says a stored instant as the form's other times read. */
export function ReportHandover({ canEdit, an, tel, at, zustand, days, onAn, onTel, onAt, onZustand, readOut, whenOf }: {
  canEdit: boolean
  an: string
  tel: string
  at: string
  zustand: string
  /** the days the time control offers (the Einsatz's, as every time of the Rapport) */
  days: Date[]
  onAn: (v: string) => void
  onTel: (v: string) => void
  onAt: (iso: string) => void
  onZustand: (v: string) => void
  readOut: (value: string | undefined) => ReactNode
  whenOf: (iso?: string) => string | undefined
}) {
  const P = appConfig.copy.preflight
  return (
    <section className="report-pre-section report-pre-meta" data-tab="bericht">
      <h3>{P.sectionUebergabe}</h3>
      {/* a <div>, not a <label>: two controls stand under the one caption (the name, the phone) */}
      <div className="ip-field">
        <span>{P.uebergabeAnLabel}</span>
        {canEdit ? (
          <div className="rz-uebergabe-an">
            <div data-sync="uebergabeAn">
              {/* ONE value on several lines: a Return would be a line break the paper, the
                  Verlauf row and the signing line cannot say – it is a space */}
              <GrowingTextarea className="ip-textarea" rows={1} value={an} aria-label={P.uebergabeAnLabel}
                onChange={(e) => onAn(stripUnprintable(e.target.value).replace(/\n/g, ' '))} />
            </div>
            <div data-sync="uebergabeTel">
              <ClearableInput value={tel} placeholder={P.kontaktpersonTelefonPlaceholder} aria-label={P.uebergabeTelefon}
                clearLabel={P.kontaktpersonTelefonClear} inputMode="tel" autoComplete="off"
                onChange={(raw) => onTel(stripUnprintable(raw))} />
            </div>
          </div>
        ) : readOut([an.trim(), tel.trim()].filter(Boolean).join(' · '))}
      </div>
      <div className="ip-field" data-sync="uebergabeAt">
        <span>{P.uebergabeAtLabel}</span>
        {canEdit ? (
          <div className="report-meta-end dtrow">
            <DateTimeField ariaLabel={P.uebergabeAtLabel} value={at} days={days} onCommit={(iso) => onAt(iso ?? '')} />
            <button type="button" className="ip-btn" onClick={() => onAt(serverNowIso())}>{P.now}</button>
          </div>
        ) : readOut(whenOf(at))}
      </div>
      <label className="ip-field" data-sync="uebergabeZustand">
        <span>{P.uebergabeZustandLabel}</span>
        {canEdit ? (
          <GrowingTextarea className="ip-textarea" rows={3} value={zustand}
            onChange={(e) => onZustand(stripUnprintable(e.target.value))} />
        ) : readOut(zustand)}
      </label>
    </section>
  )
}
