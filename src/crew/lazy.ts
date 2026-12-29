// «Meine Seite» as a chunk of its own, with its own text (docs/crew.md). The start file loads it
// only for a station with `crew.enabled` – ./start · opensCrew.
import { lazy } from 'react'

const withCopy = async <T>(load: Promise<T>): Promise<T> => {
  const [part, { loadCrewCopy }] = await Promise.all([load, import('../config/copy/crew')])
  await loadCrewCopy()
  return part
}

export const AlarmBar = lazy(() => withCopy(import('./AlarmBar')))
export const RingSheet = lazy(() => withCopy(import('./RingSheet')))
export const CrewApp = lazy(async () => {
  if (import.meta.env.DEV && location.search.includes('telefon')) (await import('./standIn')).installCrewPhone()
  return withCopy(import('./CrewApp'))
})
