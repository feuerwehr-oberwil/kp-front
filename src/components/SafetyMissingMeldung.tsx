import { appConfig } from '../config/appConfig'
import { safetyMissing } from '../lib/atemschutz'
import { fillTemplate } from '../lib/format'
import { requestSafetyPick, safetyPickItems } from '../lib/safetyPick'
import { useMeldung } from '../lib/useMeldung'
import type { Trupp } from '../types'

// «Kein Sicherungstrupp» as a STANDING Meldeleiste row (FEEDBACK.1, 17.11.2026, lead's
// call): while an Atemschutz-Trupp is inside and nobody stands ready to go in after it
// (lib/atemschutz · safetyMissing). It replaces the one-shot toast at the Eintritt, which vanished
// after a few seconds and on the Atemschutz-Link never showed at all. The live phone board shows the warning on its own
// Sicherungstrupp row. Other surfaces keep the banner (`meldungen · MELDUNG_RANK.safety`, in `linkShowsMeldung`). No ✕ – it clears itself the moment one is ready
// or the crew is out; put aside, it comes back with the next Trupp that goes in. Calm (`warn`): it is a fact about the cover, not a clock running out.
//
// ⚠️ The row says the state and carries the act (owner pick UX journeys M·16, 25.11.2026,
// «Knopf «Bestimmen»»; it named the crews inside, by number until 24.11.2026 and then by name, and
// told the reader to register a «Sichern» Trupp themselves): «3 Trupps drin», and «Bestimmen»
// opens the board's own choice «Sicherungstrupp bestimmen» (lib/safetyPick – the Notfall banner's
// candidates, Bereit · Drin · Draussen, then a new Trupp). A pick brings the board forward and the
// board answers it. Only where this session may write the Trupps (`canPick`, the Link included);
// a viewer keeps «Zu den Trupps». Under the link's open handover question the row is ONE line,
// «Kein Sicherungstrupp bereit · 3 drin ›» (Meldeleiste · `asLine`).
export function SafetyMissingMeldung({ trupps, onGoToBoard, canPick = false, withheld = false }: {
  trupps: readonly Trupp[]
  /** brings the board forward – absent where it is already in front (it, or the Link, IS the
   *  board): «Zu den Trupps» then goes, and a pick needs no way there */
  onGoToBoard?: () => void
  /** this session may write the Trupps – «Bestimmen» instead of «Zu den Trupps» */
  canPick?: boolean
  /** the surface in front says it itself (the phone board's own Sicherungstrupp row) */
  withheld?: boolean
}) {
  const nf = appConfig.copy.atemschutz.notfall
  const inside = safetyMissing(trupps)
  const sub = inside.length === 1 ? nf.noSafetySubOne : fillTemplate(nf.noSafetySub, { n: inside.length })
  const pickMenu = safetyPickItems(trupps, (p) => { onGoToBoard?.(); requestSafetyPick(p) })
  useMeldung(inside.length ? {
    id: 'safety:missing',
    kind: 'safety',
    tone: 'warn',
    icon: 'warn',
    title: nf.noSafetyHint,
    sub,
    short: true,
    facts: inside.map((t) => t.id),
    withheld,
    lineEnd: fillTemplate(nf.noSafetyShort, { n: inside.length }),
    actions: canPick ? [{ label: appConfig.copy.atemschutz.safetyPick, menu: pickMenu }]
      : onGoToBoard ? [{ label: nf.noSafetyGo, onClick: onGoToBoard }] : undefined,
  } : null)
  return null
}
