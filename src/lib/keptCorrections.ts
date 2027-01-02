// The corrections of Verlauf entries that were open when the Einsatz was closed on another device:
// typed, never saved. They stay on this device as text to copy, per account and Einsatz, until
// «Erledigt», and are never written into the record (docs/sync-and-offline.md · «A closed Einsatz»).
//
// Plain text in localStorage, like lib/feedbackDraft: it has to outlive a reload and a phone that
// drops the app, and the next person on a shared tablet must not read it.

import { useState } from 'react'
import { draftOwner } from './draftKeep'
import { incidentPrefStore } from './incidentPrefStore'

const keptStore = (owner: string) => incidentPrefStore<string[]>({
  key: (incidentId) => `kp.verlauf.kept.${owner}.${incidentId}`,
  parse: (v) => (Array.isArray(v) && v.every((t) => typeof t === 'string') ? v : undefined),
})

/** The kept texts of this Einsatz, and their one setter (an empty list forgets them). Without an
 *  account they last as long as the page. Mount it per Einsatz: it reads the device once, and stays
 *  with the account it was mounted for – the «Rückgängig» pill can outlive a sign-out. */
export function useKeptCorrections(incidentId: string): [readonly string[], (next: readonly string[]) => void] {
  const [store] = useState(() => (draftOwner ? keptStore(draftOwner) : null))
  const [texts, setTexts] = useState<readonly string[]>(() => store?.read(incidentId) ?? [])
  const set = (next: readonly string[]) => {
    setTexts(next)
    if (next.length) store?.write(incidentId, [...next])
    else store?.clear(incidentId)
  }
  return [texts, set]
}
