// A per-incident QR has one server receipt. Neither the Trupps nor the bell carry this state.
import { useEffect, useEffectEvent, useState } from 'react'
import { hhmm } from './format'
import { confirmHandover, fetchShareLink, readHandover, type ShareLink } from './viewLink'
import { visibleInterval } from './visibleInterval'

/** Read a previous confirmation on reload. Only a deliberate tap can send a new one.
 *  `known` turns true when that read has settled, with or without an answer: the question waits for
 *  it, so a phone that already took over does not flash it on reload. */
export function usePhoneHandover(incidentId: string) {
  const [time, setTime] = useState('')
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)
  const [known, setKnown] = useState(false)
  useEffect(() => {
    let active = true
    void readHandover(incidentId).then(({ confirmed_at }) => {
      if (active && confirmed_at) setTime(hhmm(confirmed_at))
    }).catch(() => { /* A tap can still confirm or retrieve a previous receipt. */ })
      .finally(() => { if (active) setKnown(true) })
    return () => { active = false }
  }, [incidentId])

  const confirm = async () => {
    setSending(true)
    setFailed(false)
    try {
      const { confirmed_at } = await confirmHandover(incidentId)
      const stamp = hhmm(confirmed_at)
      setTime(stamp)
      setFailed(!stamp)
    } catch {
      // Never enqueue a handover. A later reconnect cannot take responsibility for the board.
      setFailed(true)
    } finally {
      setSending(false)
    }
  }

  return { time, known, failed, sending, confirm }
}

/** Follow the receipt on the open share sheet. Stop before revocation or a change of QR. */
export function useHandoverWatch(incidentId: string, link: ShareLink | null, onChange: (link: ShareLink) => void) {
  const token = link?.token
  const [unreachable, setUnreachable] = useState(false)
  const refreshed = useEffectEvent((asked: string, next: ShareLink) => {
    // revoked or replaced while the answer was on its way – the clean-up below can come after it
    if (link?.token !== asked) return
    setUnreachable(false)
    if (next.token !== asked || next.confirmed_at !== link.confirmed_at) onChange(next)
  })
  useEffect(() => {
    if (!token) return
    let active = true
    let fetching = false
    const refresh = async () => {
      if (fetching || document.visibilityState !== 'visible') return
      fetching = true
      try {
        const next = await fetchShareLink(incidentId, 'atemschutz')
        if (active) refreshed(token, next)
      } catch {
        if (active) setUnreachable(true)
      } finally {
        fetching = false
      }
    }
    const stop = visibleInterval(refresh, 5_000, { leading: false })
    window.addEventListener('online', refresh)
    return () => {
      active = false
      stop()
      window.removeEventListener('online', refresh)
    }
  }, [incidentId, token])

  return unreachable
}
