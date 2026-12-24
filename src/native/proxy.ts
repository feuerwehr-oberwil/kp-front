// The app's own endpoints, answered by the Swift proxy (ios/App/App/Station/KpProxy.swift).
import type { StationAnswer } from './station'

const json = async <T,>(path: string, init?: RequestInit): Promise<T> => (await fetch(`/__kp/${path}`, init)).json() as Promise<T>
const sending = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const query = (values: Record<string, string>) => new URLSearchParams(values).toString()

export interface Station { url: string | null; name: string | null }

export const proxy = {
  station: () => json<Station>('station'),
  /** Whether a KP Front answers there; `take` makes it the app's station. */
  choose: async (url: string, take: boolean): Promise<StationAnswer> => {
    const res = await fetch('/__kp/station', sending('POST', { url, take }))
    return res.ok ? await res.json() as StationAnswer : { ok: false, reason: 'address' }
  },
  /** Drops the station's session and every kept answer. */
  leaveStation: async () => {
    if (!(await fetch('/__kp/station', { method: 'DELETE' })).ok) throw new Error('The copies of the station could not be deleted')
  },
  /** Who is signed in; decides which copies the proxy may use. */
  session: (said: unknown) => json('session', sending('POST', said)),

  caches: () => json<string[]>('caches'),
  keys: (cache: string) => json<string[]>(`keys?${query({ cache })}`),
  /** The kept answer of `url`, from any cache without `cache`. */
  entry: async (url: string, cache?: string): Promise<Response | undefined> => {
    const res = await fetch(`/__kp/entry?${query(cache ? { url, cache } : { url })}`)
    return res.ok ? res : undefined
  },
  store: async (cache: string, url: string, body: Blob, at: number) =>
    (await fetch(`/__kp/entry?${query({ url, cache, at: String(at) })}`, { method: 'PUT', headers: { 'Content-Type': body.type || 'application/octet-stream' }, body })).ok,
  /** How many went: these addresses, the oldest `n`, or the whole cache. */
  remove: async (cache: string, what: { urls: readonly string[] } | { oldest: number } | Record<string, never> = {}) =>
    (await json<{ removed: number }>(`remove?${query({ cache })}`, sending('POST', what))).removed,
}
