import { useCallback, useEffect, useState } from 'react'
import { ApiError } from './api'
import { fetchMonitor, type MonitorData } from './monitor'
import { applyTheme } from './prefs'
import { serverNow } from './serverClock'
import { useResumingPoll } from './useResumingPoll'

const POLL_MS = 5_000
/** Without an answer for this long, the page says it is not current. */
export const MONITOR_STALE_MS = 30_000

/**
 * What the wall monitor (/monitor) shows, asked every 5 s for as long as the page lives.
 *
 * - `data` stays on a failed round: a dropped Wi-Fi must not take the running alarm off the wall.
 *   `staleSince` is then the last answer (or the page's opening), so the page can say so.
 * - `refused`: 401 = the device is not set up, 403 = the station switched the terminal off. It
 *   keeps asking: a device that is set up again comes back by itself.
 * - `now` is the server's clock and moves every second, which also re-renders the relative times.
 */
export function useMonitor() {
  const [data, setData] = useState<MonitorData | null>(null)
  const [refused, setRefused] = useState<401 | 403 | null>(null)
  const [answeredAt, setAnsweredAt] = useState(() => Date.now())
  const [clock, setClock] = useState(() => ({ now: serverNow(), device: Date.now() }))

  // Always dark: the screen shines into the Magazin all night.
  useEffect(() => { applyTheme('night') }, [])
  useEffect(() => {
    const id = window.setInterval(() => setClock({ now: serverNow(), device: Date.now() }), 1000)
    return () => clearInterval(id)
  }, [])

  const load = useCallback(async () => {
    try {
      setData(await fetchMonitor())
      setAnsweredAt(Date.now())
      setRefused(null)
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) setRefused(e.status)
    }
  }, [])
  useResumingPoll(true, load, { pollMs: POLL_MS, resumeGapMs: 0 })

  return { data, refused, now: clock.now, staleSince: clock.device - answeredAt > MONITOR_STALE_MS ? answeredAt : null }
}
