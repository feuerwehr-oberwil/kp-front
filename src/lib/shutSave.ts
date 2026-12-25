import { useLayoutEffect, useRef } from 'react'

/** What the open Verlauf still holds unsaved, for a shut that is not the drawer's own ✕: «J», «Wiedergabe»,
 *  a presenter this device follows. One drawer is open at a time, so there is one. */
let save: (() => void) | null = null

/** In the drawer: how to save what is open. Its own close has saved already, so `fn` must do nothing then. */
export function useSaveWhenShut(fn: () => void): void {
  useLayoutEffect(() => { save = fn })
}

/** Where the drawer is shown or not: runs that save once `open` turns false. The whole workspace going
 *  away (another Einsatz) is no shut and saves nothing. */
export function useShutSave(open: boolean): void {
  const was = useRef(open)
  useLayoutEffect(() => {
    if (was.current && !open) save?.()
    was.current = open
    if (!open) save = null
  }, [open])
  useLayoutEffect(() => () => { save = null }, [])
}
