import { lazy } from 'react'

/** «Mannschaft alarmieren», with its text in the station's language. */
export const RingSheet = lazy(async () => {
  const [sheet] = await Promise.all([import('./RingSheet'), import('../../config/copy/ring').then((c) => c.loadRingCopy())])
  return sheet
})
