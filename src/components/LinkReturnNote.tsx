// The page was in a pocket or behind another app, where the phone may not warn: say so on return.
import { appConfig } from '../config/appConfig'
import { fillTemplate } from '../lib/format'
import { useMeldung } from '../lib/useMeldung'
import { usePageAway } from '../lib/usePageAway'

/** `watching`: a Trupp is inside. The note stays until its «OK». */
export function LinkReturnNote({ watching }: { watching: boolean }) {
  const g = appConfig.copy.atemschutz.guide
  const [away, forget] = usePageAway(watching)
  const sec = Math.round(away / 1000)
  const span = sec < 60 ? fillTemplate(g.awaySec, { n: sec }) : fillTemplate(g.awayMin, { n: Math.round(sec / 60) })
  useMeldung(away ? {
    id: 'link:away', kind: 'refused', tone: 'warn', icon: 'warn', wrap: true, short: true,
    title: fillTemplate(g.awayTitle, { t: span }), sub: g.awayText,
    actions: [{ label: g.awayOk, onClick: forget }],
  } : null)
  return null
}
