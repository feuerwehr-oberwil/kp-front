// The page was in a pocket or behind another app, where the phone may not warn: say so on return.
import { appConfig } from '../config/appConfig'
import { isAtemschutzTrupp } from '../lib/atemschutz'
import { fillTemplate } from '../lib/format'
import { truppInside } from '../lib/truppPhase'
import { useMeldung } from '../lib/useMeldung'
import { usePageAway } from '../lib/usePageAway'
import type { Trupp } from '../types'

/** The note stays until its «OK». It counts only for a Trupp inside (lib/usePageAway). */
export function LinkReturnNote({ trupps }: { trupps: readonly Trupp[] }) {
  const g = appConfig.copy.atemschutz.guide
  const inside = trupps.filter((t) => isAtemschutzTrupp(t) && truppInside(t))
  const [away, forget] = usePageAway(inside.length ? Math.min(...inside.map((t) => Date.parse(t.entryTime))) : null)
  const sec = Math.round(away / 1000)
  const span = sec < 60 ? fillTemplate(g.awaySec, { n: sec }) : fillTemplate(g.awayMin, { n: Math.round(sec / 60) })
  useMeldung(away ? {
    id: 'link:away', kind: 'refused', tone: 'warn', icon: 'warn', wrap: true, short: true,
    title: fillTemplate(g.awayTitle, { t: span }), sub: g.awayText,
    actions: [{ label: g.awayOk, onClick: forget }],
  } : null)
  return null
}
