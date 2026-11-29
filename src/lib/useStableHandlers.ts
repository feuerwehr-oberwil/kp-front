import { useLayoutEffect, useState } from 'react'

type Handlers = Record<string, (...args: never[]) => unknown>

/**
 * The same handlers with an identity that never changes: each one calls its version from the
 * latest render. For the props of a `memo` child whose parent re-creates its closures on every
 * render – the Journaleintrag's two menus re-rendered on every keystroke for nothing but new
 * closures (28 components a key, KP phone, 29.11.2026). The child then renders for what it SHOWS.
 *
 * ⚠️ Call them from events, never during render: the latest version lands in a layout effect, so
 * a call in render reaches the one before. The names are fixed at mount (a later one is ignored).
 */
export function useStableHandlers<T extends Handlers>(handlers: T): T {
  // a closure, not a ref: the stable functions read `latest` only when called
  const [box] = useState(() => {
    let latest = handlers
    // the one cast: Object.fromEntries loses the names, and every key below is one of T's
    const stable = Object.fromEntries(Object.keys(handlers).map((key) =>
      [key, (...args: never[]) => latest[key](...args)])) as T
    return { stable, update: (next: T) => { latest = next } }
  })
  useLayoutEffect(() => { box.update(handlers) })
  return box.stable
}
