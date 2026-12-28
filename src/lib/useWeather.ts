import { useEffect, useMemo, useState } from 'react'
import type { LngLat, WeatherData } from '../types'
import { appConfig } from '../config/appConfig'
import { apiGet } from './api'
import { visibleInterval } from './visibleInterval'

const POLL_MS = 10 * 60_000 // observations refresh ~every 10 min

export interface WeatherApi {
  data: WeatherData | null
  /** last fetch error message, if any (backend down, unconfigured, no data for point) */
  error: string | null
}

/**
 * Polls the backend `/api/weather` for current conditions near `center`. The backend
 * picks the nearest MeteoSwiss station (Open-Meteo fallback) and TTL-caches, so polling
 * every ~10 min is cheap. Re-fetches when the incident center moves enough to round to a
 * different ~1 km cell. Returns `{ data, error }`; `data` is null while loading. After a failed
 * refresh `error` stands beside the last reading of the same cell, whose age the chip then shows;
 * a reading of another cell is dropped.
 * `enabled` false asks nothing and stays `{ null, null }` (a session the route refuses).
 */
export function useWeather(center: LngLat, enabled = true): WeatherApi {
  const [reading, setReading] = useState<{ path: string; data: WeatherData } | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Round the key so a sub-km map jitter doesn't re-fire the effect every render.
  const lat = Math.round(center[1] * 100) / 100
  const lng = Math.round(center[0] * 100) / 100
  const path = `/api/weather?lat=${lat}&lng=${lng}`

  useEffect(() => {
    if (!enabled) return
    let alive = true
    const poll = async () => {
      try {
        const res = await apiGet<WeatherData>(path)
        if (!alive) return
        setReading({ path, data: res })
        setError(null)
      } catch {
        if (!alive) return
        // one friendly localized string for EVERY failure mode (backend down, unconfigured,
        // no data for the point) — raw fetch/server error text never reaches the UI
        setError(appConfig.copy.weather.unavailable)
        setReading((last) => (last?.path === path ? last : null))
      }
    }
    // paused while the page is hidden, refreshed at once on the way back (lib/visibleInterval)
    const stop = visibleInterval(() => void poll(), POLL_MS)
    return () => {
      alive = false
      stop()
    }
  }, [path, enabled])

  const data = reading?.data ?? null
  return useMemo(() => ({ data, error }), [data, error])
}
