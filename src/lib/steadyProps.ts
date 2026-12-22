import { useSteadyFns } from './useSteadyFns'

type Fn = (...args: never[]) => unknown

/**
 * Whether a memo'd component may skip a render with `next`: every prop `Object.is` the previous
 * one, except that two EMPTY arrays count as the same – a `[]` literal in the parent's JSX is a
 * new array on every render and says nothing new (MapStage · `measurePoints`, MapView ·
 * `groupSelectedIds`). `deep` names props that are compared one level down (a small record the
 * parent rebuilds per render, e.g. a Trupp marker's Leitung badge – components/EntityMarker).
 */
export function sameProps<P extends object>(prev: P, next: P, deep: readonly (keyof P)[] = []): boolean {
  const a = prev as Record<string, unknown>, b = next as Record<string, unknown>
  const keys = Object.keys(b)
  if (keys.length !== Object.keys(a).length) return false
  return keys.every((k) => {
    const x = a[k], y = b[k]
    if (Object.is(x, y)) return true
    if (Array.isArray(x) && Array.isArray(y)) return x.length === 0 && y.length === 0
    return deep.includes(k as keyof P) && shallowRecord(x, y)
  })
}

function shallowRecord(x: unknown, y: unknown): boolean {
  if (!x || !y || typeof x !== 'object' || typeof y !== 'object') return false
  const a = x as Record<string, unknown>, b = y as Record<string, unknown>
  const keys = Object.keys(b)
  return keys.length === Object.keys(a).length && keys.every((k) => Object.is(a[k], b[k]))
}

/**
 * `props` with every function swapped for a wrapper that keeps ONE identity and calls the latest
 * version (lib/useSteadyFns) – so a memo'd child behind it (`sameProps`) renders for its data, not
 * for the fresh closures its parent writes on every render. A function that turns into `undefined`
 * (or back) still changes the props: whether a handler exists decides what the child offers.
 *
 * ⚠️ `live` lists the functions the child calls WHILE RENDERING (MapView · `isVisible`): a steady
 * wrapper would hand that render the previous commit's answer, and its identity would no longer
 * say when the answer changed. They pass through as they are.
 *
 * Usage: workspace/MapStage · FreezableMapView – call it every parent render, hand the result on.
 */
export function useSteadyProps<P extends object>(props: P, live: readonly (keyof P)[] = []): P {
  const fns: Record<string, Fn> = {}
  for (const [k, v] of Object.entries(props)) if (typeof v === 'function' && !live.includes(k as keyof P)) fns[k] = v as Fn
  const steady = useSteadyFns(fns)
  return { ...props, ...steady }
}
