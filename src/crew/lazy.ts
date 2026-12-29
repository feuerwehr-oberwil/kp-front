// «Meine Seite» as a chunk of its own, with its own text (docs/crew.md). The start file loads it
// only for a station with `crew.enabled` – ./start · opensCrew.
import { lazy } from 'react'

export const CrewApp = lazy(async () => {
  if (import.meta.env.DEV && location.search.includes('telefon')) (await import('./standIn')).installCrewPhone()
  const [part, { loadCrewCopy }] = await Promise.all([import('./CrewApp'), import('../config/copy/crew')])
  await loadCrewCopy()
  return part
})
