import { useCallback, useEffect, useRef, useState } from 'react'
import { onReachable } from './connectivity'

/** At most one try by itself in this time: a read that fails while another one of the same surface
 *  succeeds makes a «recovery» of every try. */
const AUTO_GAP_MS = 10_000

/**
 * «Erneut versuchen» for a read in an effect: put `attempt` in its deps. It rises with `again()`,
 * and while `failed` also by itself when the server answers again (connectivity · onReachable) –
 * also when that answer came before this read had failed.
 */
export function useAttempt(failed: boolean): { attempt: number; again: () => void } {
  const [attempt, setAttempt] = useState(0)
  const again = useCallback(() => setAttempt((n) => n + 1), [])
  /** the server answered again while nothing had failed here yet */
  const answered = useRef(false)
  const lastAuto = useRef(-Infinity)
  useEffect(() => {
    if (!failed) return onReachable(() => { answered.current = true })
    let timer: number | undefined
    const soon = () => {
      timer ??= window.setTimeout(() => {
        timer = undefined
        lastAuto.current = performance.now()
        again()
      }, Math.max(0, lastAuto.current + AUTO_GAP_MS - performance.now()))
    }
    if (answered.current) soon()
    answered.current = false
    const off = onReachable(soon)
    return () => { off(); window.clearTimeout(timer) }
  }, [failed, again])
  return { attempt, again }
}
