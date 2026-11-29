import { useSyncExternalStore } from 'react'

/** A value one gesture writes and a few small leaves read (`useLiveValue`) – so a preview that
 *  changes per pointer move renders only those leaves, never the surface that owns the gesture. */
export interface LiveValue<T> {
  get: () => T
  /** an `Object.is`-equal value wakes nobody */
  set: (next: T) => void
  subscribe: (listener: () => void) => () => void
}

/** Create it once per gesture owner (a `useState` initialiser), not per render.
 *  Usage: components/useMapCanvasGestures · circlePreview → MapView · CirclePreview. */
export function liveValue<T>(initial: T): LiveValue<T> {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set: (next) => {
      if (Object.is(next, value)) return
      value = next
      listeners.forEach((l) => l())
    },
    subscribe: (l) => {
      listeners.add(l)
      return () => { listeners.delete(l) }
    },
  }
}

/** The value now; the component re-renders when it changes. */
export function useLiveValue<T>(store: LiveValue<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get)
}
