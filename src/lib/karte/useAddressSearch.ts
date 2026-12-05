// The map and incident form share one address lookup and the same device fallback.
import { useEffect, useRef, useState } from 'react'
import { isDenial } from '../api'
import { geocodeSearch, type GeoHit } from '../incidents'
import { onLinkPage } from '../linkMode'
import { hasCachedUser } from '../userCache'
import { loadAddresses, matchAddresses, storedAddresses } from './stationAddresses'
import { loadBuildings } from './stationBuildings'

type Answer = { query: string; online: boolean; state: 'ok' | 'device' | 'error' | 'offline'; list: GeoHit[] }

export function useAddressSearch(query: string, online: boolean) {
  const register = useRef<ReturnType<typeof storedAddresses> | null>(null)
  const [answer, setAnswer] = useState<Answer>()
  useEffect(() => {
    async function load() {
      if (onLinkPage()) return null
      if (!online) return await hasCachedUser() ? storedAddresses() : null
      void loadBuildings().catch(() => {})
      return loadAddresses()
    }
    register.current = load().catch(() => null)
  }, [online])
  useEffect(() => {
    if (query.length < 3) return
    let active = true
    async function lookup(): Promise<Answer> {
      if (online) {
        try { return { query, online, state: 'ok', list: await geocodeSearch(query) } }
        catch (error) { if (isDenial(error)) return { query, online, state: 'error', list: [] } }
      }
      const held = await register.current
      if (held) return { query, online, state: 'device', list: matchAddresses(held.rows, query) }
      return { query, online, state: online ? 'error' : 'offline', list: [] }
    }
    const timeout = setTimeout(() => { void lookup().then(v => { if (active) setAnswer(v) }) }, 250)
    return () => { active = false; clearTimeout(timeout) }
  }, [online, query])
  if (query.length < 3) return { state: query ? 'short' : 'idle', list: [] } as const
  if (answer?.query === query && answer.online === online) return answer
  return { state: 'loading', list: [] } as const
}
