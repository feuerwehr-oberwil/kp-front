// A textarea as tall as its text – used by the Rapport's «Übergabe Einsatzort» (ReportHandover):
// a long receiver and the handover text are read whole, never behind a scroll bar inside the
// field. `const ref = useGrowToText()` and `<textarea ref={ref} …>`; the field's CSS takes the
// resize grip and the overflow away. Re-measured when its text and when its width changes (a
// rotation, a column that folds, a phone tab that shows it) – the Tafel cell's rule (TafelFormPage).
// ⚠️ Not on every render: measuring lays the page out twice, and the Rapport renders with every key
// typed into any of its fields (25.12.2026, CPU ÷4: ~15 ms per key for two fields nobody touched).

import { useEffect, useLayoutEffect, useRef } from 'react'

/** the border counts: `scrollHeight` is the padding box, the height set here the border box */
function grow(el: HTMLTextAreaElement) {
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`
}

export function useGrowToText() {
  const ref = useRef<HTMLTextAreaElement>(null)
  /** the text the height stands for – none while the fonts still load, so the next render looks again */
  const fits = useRef<string | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || el.value === fits.current) return
    grow(el)
    fits.current = document.fonts?.status === 'loading' ? null : el.value
  })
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
