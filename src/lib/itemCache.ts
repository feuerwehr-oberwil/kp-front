/**
 * A memo per item: `get(item, key, build)` builds once per item OBJECT and key – a new object (the
 * item was edited) or a new key (e.g. the camera moved) builds it again, and every other item keeps
 * its value. Held weakly, so a deleted item's entry goes with it. Create one per owner (a
 * `useState` initialiser), not per render.
 *
 * Usage: components/MapView – each drawing's read-out plate, its letter glyphs and its end-tag
 * geometry, which projected every line on every map render (KP phone, 29.11.2026).
 */
export function itemCache<K extends object, V>(): (item: K, key: string, build: () => V) => V {
  const entries = new WeakMap<K, { key: string; value: V }>()
  return (item, key, build) => {
    const hit = entries.get(item)
    if (hit && hit.key === key) return hit.value
    const value = build()
    entries.set(item, { key, value })
    return value
  }
}
