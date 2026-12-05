import { useEffect, useMemo, useState } from 'react'
import type { LngLat, WeatherData } from '../types'
import { appConfig } from '../config/appConfig'
import { idbGet, idbSet } from './idb'
import { apiGet, isUnverifiable } from './api'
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
 * different ~1 km cell. The home map can retain its last dated observation for that cell.
 * A failed refresh sets `error` alongside the reading so the chip can show its age.
 * `enabled` false asks nothing and stays `{ null, null }` (a session the route refuses).
 */
export function useWeather(center: LngLat, enabled = true, keepHomeReading = false): WeatherApi {
  const [data, setData] = useState<WeatherData | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Round the key so a sub-km map jitter doesn't re-fire the effect every render.
  const lat = Math.round(center[1] * 100) / 100
  const lng = Math.round(center[0] * 100) / 100

  useEffect(() => {
    if (!enabled) return
    let alive = true
    const path = `/api/weather?lat=${lat}&lng=${lng}`
    const poll = async () => {
      try {
        const res = await apiGet<WeatherData>(path)
        if (!alive) return
        if (keepHomeReading) void idbSet('kp-front-home-weather', { path, data: res })
        setData(res)
        setError(null)
      } catch (err) {
        if (keepHomeReading) {
          const stored = isUnverifiable(err)
            ? await idbGet<{ path: string; data: WeatherData }>('kp-front-home-weather')
            : null
          if (!alive) return
          setData(stored?.path === path && stored.data?.observed_at ? stored.data : null)
        }
        if (!alive) return
        // one friendly localized string for EVERY failure mode (backend down, unconfigured,
        // no data for the point) — raw fetch/server error text never reaches the UI
        setError(appConfig.copy.weather.unavailable)
      }
    }
    // paused while the page is hidden, refreshed at once on the way back (lib/visibleInterval)
    const stop = visibleInterval(() => void poll(), POLL_MS)
    return () => {
      alive = false
      stop()
    }
  }, [lat, lng, enabled, keepHomeReading])

  return useMemo(() => ({ data, error }), [data, error])
}
