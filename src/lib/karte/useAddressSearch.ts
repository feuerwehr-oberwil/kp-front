// The map and incident form share one address lookup and the same device fallback.
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { LngLat } from '../../types'
import { isDenial } from '../api'
import { geocodeSearch, type GeoHit } from '../incidents'
import { onLinkPage } from '../linkMode'
import { hasCachedUser } from '../userCache'
import { loadAddresses, matchAddresses, storedAddresses } from './stationAddresses'

type Answer = { query: string; online: boolean; state: 'ok' | 'device' | 'error' | 'offline'; list: GeoHit[] }

export function useAddressSearch(query: string, online: boolean, center: LngLat | null) {
  const register = useRef<ReturnType<typeof storedAddresses> | null>(null)
  const [answer, setAnswer] = useState<Answer>()
  const retryAt = useRef(Infinity)
  const rank = useEffectEvent((rows: Parameters<typeof matchAddresses>[0], text: string) => matchAddresses(rows, text, undefined, center))
  const load = useEffectEvent(() => {
    retryAt.current = Infinity
    async function read() {
      if (onLinkPage()) return null
      if (!online) return await hasCachedUser() ? storedAddresses() : null
      // `stationRegisterWarmup` keeps the stored list up to date; a device without one asks here
      return await storedAddresses() ?? loadAddresses()
    }
    const pending = read().catch(() => {
      // nothing came and nothing is held: a later search asks again, at most once a minute
      if (register.current === pending) retryAt.current = Date.now() + 60_000
      return null
    })
    register.current = pending
  })
  useEffect(() => { load() }, [online])
  useEffect(() => {
    if (query.length < 3) return
    let active = true
    async function lookup(): Promise<Answer> {
      if (online && Date.now() >= retryAt.current) load()
      if (online) {
        try { return { query, online, state: 'ok', list: await geocodeSearch(query) } }
        catch (error) { if (isDenial(error)) return { query, online, state: 'error', list: [] } }
      }
      const held = await register.current
      if (held) return { query, online, state: 'device', list: rank(held.rows, query) }
      return { query, online, state: online ? 'error' : 'offline', list: [] }
    }
    const timeout = setTimeout(() => { void lookup().then(v => { if (active) setAnswer(v) }) }, 250)
    return () => { active = false; clearTimeout(timeout) }
  }, [online, query])
  if (query.length < 3) return { state: query ? 'short' : 'idle', list: [] } as const
  if (answer?.query === query && answer.online === online) return answer
  return { state: 'loading', list: [] } as const
}
