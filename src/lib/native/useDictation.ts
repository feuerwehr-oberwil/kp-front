// Speak into a text field (lib/native/features · Capture.dictate). What is heard goes in at the
// caret and grows there until it is stopped; the last words come after that. A keystroke of the
// person's own ends it.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { appConfig } from '../../config/appConfig'
import { toast } from '../ui'
import { canDictate, Capture } from './features'
import { sayRefused } from './sayRefused'

/** The sentence with `heard` put in at `at`, a space on each side where a word touches it. */
export function putIn(text: string, at: number, heard: string): { text: string; caret: number } {
  const before = text.slice(0, at), after = text.slice(at)
  const said = (before && !/\s$/.test(before) ? ' ' : '') + heard
  return { text: before + said + (after && !/^\s/.test(after) ? ' ' : '') + after, caret: before.length + said.length }
}

/** The phone sends the last words after the stop, on the Redmi 0.3 s later. Then it had its chance. */
const LAST_WORDS_MS = 4000

/** `field` gets the focus with the tap, and what is heard goes in where its caret stood. */
export function useDictation(target: {
  field: RefObject<HTMLTextAreaElement | null>
  words: () => string[]; text: string; caret: number; onText: (text: string, caret: number) => void
}) {
  const offered = canDictate()
  /** `ending`: stopped by a tap, the last words are on their way */
  const [state, setState] = useState<'off' | 'on' | 'ending'>('off')
  const now = useRef(target)
  useEffect(() => { now.current = target })
  /** where it goes in, and the text as this hook last wrote it */
  const from = useRef<{ text: string; at: number; wrote: string; caret: number } | null>(null)
  /** tapped again while the last words were on their way */
  const again = useRef(false)
  const stopped = useRef(false)

  const tellStop = () => void Capture.dictate({ action: 'stop' }).catch(() => undefined)
  const start = () => {
    const { text, caret, words, field } = now.current
    from.current = { text, at: caret, wrote: text, caret }
    again.current = stopped.current = false
    field.current?.focus({ preventScroll: true })
    setState('on')
    Capture.dictate({ action: 'start', words: words() }).catch((e: unknown) => {
      from.current = null
      setState('off')
      const J = appConfig.copy.journal
      sayRefused(e, J.dictateNotAllowed, J.dictateFailed)
    })
  }
  /** It is over. Nothing written: the person hears why. */
  const over = (problem?: string) => {
    const nothing = from.current && from.current.wrote === from.current.text
    from.current = null
    setState('off')
    if (nothing && !again.current) toast(problem ?? appConfig.copy.journal.dictateNothing, { icon: 'mic', tone: 'fail' })
  }
  const listening = state !== 'off'
  useEffect(() => {
    if (!listening) return
    const listener = Capture.addListener('heard', ({ text, final, problem }) => {
      const begun = from.current
      if (!begun) return
      // the person types: their text counts from here on
      if (now.current.text !== begun.wrote) { from.current = null; setState('off'); tellStop(); return }
      if (text) {
        const next = putIn(begun.text, begun.at, text)
        begun.wrote = next.text
        begun.caret = next.caret
        now.current.onText(next.text, next.caret)
      }
      // after the tap the system's own word for «no speech» helps nobody
      if (final) over(stopped.current ? undefined : problem)
    })
    return () => { void listener.then((l) => l.remove()) }
  }, [listening])
  useEffect(() => {
    if (state === 'ending') { const late = setTimeout(over, LAST_WORDS_MS); return () => clearTimeout(late) }
    if (state === 'off' && again.current) start()
  }, [state])
  // a text set from outside puts the browser's caret at its end
  useLayoutEffect(() => {
    const el = target.field.current, begun = from.current
    if (el && begun && el === document.activeElement && el.value === begun.wrote && target.text === begun.wrote) el.setSelectionRange(begun.caret, begun.caret)
  }, [target.text, target.field])
  // the sheet closed while it listened
  useEffect(() => () => { if (from.current) { from.current = null; tellStop() } }, [])

  const toggle = () => {
    if (state === 'off') return start()
    if (state === 'ending') { again.current = true; return }
    stopped.current = true
    setState('ending')
    tellStop()
  }
  return { offered, on: state === 'on', toggle }
}
