// A per-incident QR has one server receipt. Neither the Trupps nor the bell carry this state.
import { useEffect, useEffectEvent, useState } from 'react'
import { confirmHandover, fetchShareLink, readHandover, type ShareLink } from './viewLink'
import { visibleInterval } from './visibleInterval'

/** Read a previous confirmation on reload. Only a deliberate tap can send a new one.
 *  `known` turns true with the server's answer: the question waits for it, so a phone that already
 *  took over is never asked again, not on a reload and not when the read fails. A failed read is
 *  asked again every five seconds while the board is on screen.
 *  `working`: this person is at the board – past the start page (`setWorking`), or by a touch while
 *  that page was not up: before the answer came, or during a Notfall. A page that covers the board must not come over a working hand. */
export function usePhoneHandover(incidentId: string, notfall = false) {
  const [taken, setTaken] = useState(false)
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)
  const [known, setKnown] = useState(false)
  const [working, setWorking] = useState(false)
  useEffect(() => {
    if (known && !notfall) return
    const touched = () => setWorking(true)
    // a tap, or a key on an iPad with a keyboard
    const on = ['pointerdown', 'keydown'] as const
    for (const type of on) document.addEventListener(type, touched, { capture: true, once: true })
    return () => { for (const type of on) document.removeEventListener(type, touched, { capture: true }) }
  }, [known, notfall])
  useEffect(() => {
    let active = true
    let asking = false
    const stop = visibleInterval(async () => {
      if (asking) return
      asking = true
      const answer = await readHandover(incidentId).catch(() => null)
      asking = false
      if (!active || !answer) return
      stop()
      setTaken(!!answer.confirmed_at)
      setKnown(true)
    }, 5_000)
    return () => { active = false; stop() }
  }, [incidentId])

  const confirm = async () => {
    setSending(true)
    setFailed(false)
    try {
      await confirmHandover(incidentId)
      setTaken(true)
    } catch {
      // Never enqueue a handover. A later reconnect cannot take responsibility for the board.
      setFailed(true)
    } finally {
      setSending(false)
    }
  }

  return { taken, known, failed, sending, working, setWorking, confirm }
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
