import { createContext } from 'react'
import type { Trupp } from '../types'

/** What a sheet over the workspace needs to show the overdue Trupps above itself
 *  (components/DueTrupps · OverdueAbove). */
interface OverdueTrupps {
  trupps: readonly Trupp[]
  /** the alarm fold's tiers – only tier 2 is shown, so a row stands exactly while the tone may sound */
  severities: Readonly<Record<string, 1 | 2>>
  colors: Readonly<Record<string, string>>
  intervalMin: number
  graceSec: number
  recordContact: (id: string) => void
}

/** Provided by IncidentWorkspace; null outside an Einsatz and on a device that cannot book a Kontakt. */
export const OverdueTruppsContext = createContext<OverdueTrupps | null>(null)
