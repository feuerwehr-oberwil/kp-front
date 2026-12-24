// Speak into a text field (lib/native/features · Capture.dictate). What is heard goes in at the
// caret and grows there until it is stopped; a keystroke of the person's own ends it.
import { useEffect, useRef, useState } from 'react'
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

export function useDictation(field: { words: () => string[]; text: string; caret: number; onText: (text: string, caret: number) => void }) {
  const offered = canDictate()
  const [on, setOn] = useState(false)
  const now = useRef(field)
  useEffect(() => { now.current = field })
  /** where it goes in, and the text as this hook last wrote it */
  const from = useRef<{ text: string; at: number; wrote: string } | null>(null)

  const stop = () => {
    if (!from.current) return
    from.current = null
    setOn(false)
    void Capture.dictate({ action: 'stop' }).catch(() => undefined)
  }
  useEffect(() => {
    if (!on) return
    const listener = Capture.addListener('heard', ({ text, final, problem }) => {
      const start = from.current
      if (!start) return
      if (now.current.text !== start.wrote) { stop(); return }
      if (text) {
        const next = putIn(start.text, start.at, text)
        start.wrote = next.text
        now.current.onText(next.text, next.caret)
      }
      if (problem && !text) toast(problem, { icon: 'mic', tone: 'fail' })
      if (final) stop()
    })
    return () => { void listener.then((l) => l.remove()) }
  }, [on])
  // the sheet closed while it listened
  useEffect(() => stop, [])

  const toggle = () => {
    if (on) { stop(); return }
    const { text, caret, words } = now.current
    from.current = { text, at: caret, wrote: text }
    setOn(true)
    Capture.dictate({ action: 'start', words: words() }).catch((e: unknown) => {
      from.current = null
      setOn(false)
      const J = appConfig.copy.journal
      sayRefused(e, J.dictateNotAllowed, J.dictateFailed)
    })
  }
  return { offered, on, toggle }
}
