// A page of independent cards appears once, not card by card (admin/ui · ReadTogether): each card
// registers its first read here, and the page around them asks when all of them are over.

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { withTimeout } from './withTimeout'

/** The longest a page waits: one stalled read must not keep the others' cards away. */
export const FIRST_READS_MAX_MS = 5000

/** Holds the registration of the page around a card; outside of one it does nothing. */
export const FirstReads = createContext<(read: Promise<unknown>) => void>(() => {})

/** For a card: hand over the first read in the effect that starts it –
 *  `useEffect(() => { firstRead(load()) }, [firstRead, load])`. */
export const useFirstRead = () => useContext(FirstReads)

/** For the page: `register` goes into `FirstReads`; `ready` turns true once every read registered
 *  on mount has answered or failed, and stays true. */
export function useFirstReads() {
  const [ready, setReady] = useState(false)
  const reads = useRef<Promise<unknown>[]>([])
  const register = useCallback((read: Promise<unknown>) => { reads.current.push(read) }, [])
  // the cards' effects run before this one, so every first read is on the list by now
  useEffect(() => {
    let alive = true
    void withTimeout(Promise.allSettled(reads.current), FIRST_READS_MAX_MS).catch(() => {})
      .then(() => { if (alive) setReady(true) })
    return () => { alive = false }
  }, [])
  return { ready, register }
}

/** Read on mount, as one of the page's first reads; `load` again whenever its identity changes. */
export function useReadOnMount(load: () => Promise<unknown>) {
  const firstRead = useFirstRead()
  useEffect(() => { firstRead(load()) }, [firstRead, load])
}
