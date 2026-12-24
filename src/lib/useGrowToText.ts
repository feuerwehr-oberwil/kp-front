// A textarea as tall as its text – used by the Rapport's «Übergabe Einsatzort» (ReportHandover):
// a long receiver and the handover text are read whole, never behind a scroll bar inside the
// field. `const ref = useGrowToText()` and `<textarea ref={ref} …>`; the field's CSS takes the
// resize grip and the overflow away. Re-measured on every render and when the width changes (a
// rotation, a column that folds) – the Tafel cell's rule (TafelFormPage).

import { useEffect, useLayoutEffect, useRef } from 'react'

/** the border counts: `scrollHeight` is the padding box, the height set here the border box */
function grow(el: HTMLTextAreaElement | null) {
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`
}

export function useGrowToText() {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => grow(ref.current))
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let w = el.clientWidth
    const ro = new ResizeObserver(() => { if (el.clientWidth !== w) { w = el.clientWidth; grow(el) } })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return ref
}
