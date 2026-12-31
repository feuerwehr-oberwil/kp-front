import { useEffect, useMemo, useState } from 'react'
import type { LngLat, WeatherData } from '../types'
import { appConfig } from '../config/appConfig'
import { apiGet } from './api'
import { idbGet, idbUpdate } from './idb'
import { visibleInterval } from './visibleInterval'
import { parseWeatherTime } from './weatherTime'

const POLL_MS = 10 * 60_000 // observations refresh ~every 10 min

/** The last reading of the places asked last, so an opening on a weak link has one to show. */
const STORED = 'kp-front-weather'
const STORED_PLACES = 10
/** An older wind says nothing about where the smoke goes now: it is not taken from the device. */
const STORED_MAX_AGE_MS = 3 * 60 * 60_000
type Stored = { path: string; data: WeatherData }[]

const keep = (path: string, data: WeatherData) => idbUpdate<Stored>(STORED, (held) =>
  [{ path, data }, ...(held ?? []).filter((r) => r.path !== path)].slice(0, STORED_PLACES))

async function storedReading(path: string): Promise<WeatherData | null> {
  const data = (await idbGet<Stored>(STORED))?.find((r) => r.path === path)?.data
  const at = parseWeatherTime(data?.observed_at)
  return data && at && Date.now() - at.getTime() < STORED_MAX_AGE_MS ? data : null
}

export interface WeatherApi {
  data: WeatherData | null
  /** last fetch error message, if any (backend down, unconfigured, no data for point) */
  error: string | null
  /** `data` is not the answer to the last question: the refresh failed, or it is the device's copy
   *  and the first answer is still on its way. Its age belongs beside it. */
  stale: boolean
}

/**
 * Polls the backend `/api/weather` for current conditions near `center`. The backend
 * picks the nearest MeteoSwiss station (Open-Meteo fallback) and TTL-caches, so polling
 * every ~10 min is cheap. Re-fetches when the incident center moves enough to round to a
 * different ~1 km cell. `data` is null while loading, unless this device keeps a reading of the
 * cell that is young enough: that one stands, `stale`, until the server answers. After a failed
 * refresh `error` stands beside the last reading of the same cell, whose age the chip then shows;
 * a reading of another cell is dropped.
 * `enabled` false asks nothing and has no reading (a session the route refuses).
 */
export function useWeather(center: LngLat, enabled = true): WeatherApi {
  const [reading, setReading] = useState<{ path: string; data: WeatherData; stored?: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Round the key so a sub-km map jitter doesn't re-fire the effect every render.
  const lat = Math.round(center[1] * 100) / 100
  const lng = Math.round(center[0] * 100) / 100
  const path = `/api/weather?lat=${lat}&lng=${lng}`

  useEffect(() => {
    if (!enabled) return
    let alive = true
    void storedReading(path).then((data) => {
      if (alive && data) setReading((last) => (last?.path === path ? last : { path, data, stored: true }))
    })
    const poll = async () => {
      try {
        const res = await apiGet<WeatherData>(path)
        if (!alive) return
        setReading({ path, data: res })
        setError(null)
        void keep(path, res)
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
  const stale = !!error || !!reading?.stored
  return useMemo(() => ({ data, error, stale }), [data, error, stale])
}
