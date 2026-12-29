// What every screen of the member's part uses: the store, the station, the phone.
import { createContext, useContext, useSyncExternalStore } from 'react'
import { ApiError } from '../lib/api'
import type { CrewPhonePlugin } from '../lib/native/crewPhone'
import { toast } from '../lib/ui'
import { crewText } from '../config/copy/crew'
import type { CrewApi } from './api'
import type { CrewState, CrewStore } from './store'

export interface Crew {
  store: CrewStore
  api: CrewApi
  /** null in a browser */
  phone: CrewPhonePlugin | null
}
export const CrewContext = createContext<Crew | null>(null)

export const useStore = (store: CrewStore): CrewState => useSyncExternalStore(store.subscribe, store.get)

export function useCrew(): Crew & { state: CrewState } {
  const crew = useContext(CrewContext)
  if (!crew) throw new Error('useCrew outside CrewApp')
  return { ...crew, state: useStore(crew.store) }
}

/** Says that an action did not go through; true = it did. */
export async function attempt(action: () => Promise<unknown>): Promise<boolean> {
  try {
    await action()
    return true
  } catch (e) {
    const C = crewText()
    toast(e instanceof ApiError && e.status === 0 ? C.offline : C.failed, { tone: 'fail' })
    return false
  }
}
