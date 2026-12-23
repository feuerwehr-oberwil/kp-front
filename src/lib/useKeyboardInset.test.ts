// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { keyboardFootNow, keyboardInsetNow, keyboardLift, keyboardMargin, useKeyboardInset } from './useKeyboardInset'

/* Two regressions from the 08.09. Feldtest («Tastatur fehlt», and the Verlauf drawer floating in
 * the top half of the screen): a keyboard that CLOSES must always bring the inset back to 0.
 * The MIN_STEP dead-band may swallow small keyboard-open jitter, but never the way back — and
 * when iOS fires no visualViewport event at all for a dismissal, the focusout fallback must
 * re-measure on its own. */

/** The visual viewport, the way iOS reports it: the keyboard shrinks THIS, never `innerHeight`.
 *  `scale` is 1 unless the page has been pinch-zoomed, and then `height` is in VISUAL pixels. */
class FakeViewport extends EventTarget {
  constructor(public height: number, public offsetTop = 0, public scale = 1) { super() }
  resizeTo(height: number) { this.height = height; this.dispatchEvent(new Event('resize')) }
}

const SCREEN = 800

function stubViewport(): FakeViewport {
  const vv = new FakeViewport(SCREEN)
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
  window.innerHeight = SCREEN
  return vv
}

/** The caret in a text field — without one there is no keyboard, whatever the geometry says. */
function focusField(): HTMLInputElement {
  const el = document.createElement('input')
  document.body.append(el)
  el.focus()
  return el
}

// vitest runs without globals, so Testing Library's auto-cleanup never registers: unmount the
// hooks here, or a mounted one's focusout timers fire after jsdom is gone («window is not defined»)
afterEach(() => { cleanup(); document.body.replaceChildren() })

/** run the rAF-coalesced measure (jsdom backs rAF with timers, which are faked here) */
const settle = () => act(() => { vi.advanceTimersByTime(50) })

describe('useKeyboardInset — the way back to 0', () => {
  afterEach(() => { vi.useRealTimers() })

  it('commits a final step to 0 even when it is smaller than MIN_STEP', () => {
    vi.useFakeTimers()
    const vv = stubViewport()
    focusField()
    const { result } = renderHook(() => useKeyboardInset(true))
    act(() => vv.resizeTo(SCREEN - 300)); settle()
    expect(result.current).toBe(300)
    // iOS closes in stages: a big step down, then a sub-MIN_STEP hop onto exactly 0
    act(() => vv.resizeTo(SCREEN - 30)); settle()
    expect(result.current).toBe(30)
    act(() => vv.resizeTo(SCREEN)); settle()
    expect(result.current).toBe(0)
  })

  /* index.html ships `interactive-widget=overlays-content`; on Android that stops the keyboard
   * from resizing EITHER viewport, so `innerHeight - vv.height` reads 0 with the keyboard fully
   * up — the Journaleintrag composer sat behind it (Feldtest 09.09.). The VirtualKeyboard API is
   * the one source of geometry there. */
  it('reads the VirtualKeyboard API when neither viewport shrinks (Android overlays-content)', () => {
    vi.useFakeTimers()
    stubViewport() // full height, never changes — exactly what overlays-content does
    class FakeVk extends EventTarget {
      overlaysContent = false
      boundingRect = { height: 0 } as DOMRectReadOnly
      raise(height: number) {
        this.boundingRect = { height } as DOMRectReadOnly
        this.dispatchEvent(new Event('geometrychange'))
      }
    }
    const vk = new FakeVk()
    Object.defineProperty(navigator, 'virtualKeyboard', { configurable: true, value: vk })
    try {
      const { result } = renderHook(() => useKeyboardInset(true))
      expect(vk.overlaysContent).toBe(true) // the hook opts in, or the API reports nothing
      act(() => vk.raise(320)); settle()
      expect(result.current).toBe(320)
      act(() => vk.raise(0)); settle()
      expect(result.current).toBe(0)
    } finally {
      delete (navigator as Navigator & { virtualKeyboard?: unknown }).virtualKeyboard
    }
  })

  it('re-measures after focusout when the dismissal fired no viewport event', () => {
    vi.useFakeTimers()
    const vv = stubViewport()
    focusField()
    const { result } = renderHook(() => useKeyboardInset(true))
    act(() => vv.resizeTo(SCREEN - 300)); settle()
    expect(result.current).toBe(300)
    // scroll-to-dismiss: the viewport is back to full height but no resize/scroll event arrives
    vv.height = SCREEN
    act(() => { window.dispatchEvent(new Event('focusout')) })
    act(() => { vi.advanceTimersByTime(800) })
    expect(result.current).toBe(0)
  })
})

/* «Einsatzdaten bearbeiten» opened in the upper half of the iPad and stayed there (10.09.), while
 * the same narrow window on a desktop was fine: only iOS takes the visual-viewport branch, and
 * there `innerHeight - vv.height` reads like a keyboard for two things that are not one. */
describe('useKeyboardInset — what only LOOKS like a keyboard on iOS', () => {
  afterEach(() => { vi.useRealTimers() })

  it('does not commit a keyboard that is closing while the dialog mounts', () => {
    vi.useFakeTimers()
    const vv = stubViewport()
    // the sheet opens out of a surface whose field had focus: the keyboard is on its way out, the
    // viewport is still short, and the `focusout` that would correct it fired before this mount
    vv.height = SCREEN - 340
    const { result } = renderHook(() => useKeyboardInset(true))
    settle()
    expect(result.current).toBe(0)
  })

  it('reads a pinch-zoomed page as no keyboard at all', () => {
    vi.useFakeTimers()
    const vv = stubViewport()
    focusField()
    const { result } = renderHook(() => useKeyboardInset(true))
    // scale 2 halves `vv.height` — in VISUAL pixels the viewport still covers the whole screen
    vv.scale = 2
    act(() => vv.resizeTo(SCREEN / 2)); settle()
    expect(result.current).toBe(0)
    // …and a real keyboard is still seen while zoomed: 170 visual px = 340 layout px of screen
    act(() => vv.resizeTo((SCREEN - 340) / 2)); settle()
    expect(result.current).toBe(340)
  })

  it('measures a keyboard that was already up when the field took focus', () => {
    vi.useFakeTimers()
    const vv = stubViewport()
    const { result } = renderHook(() => useKeyboardInset(true))
    settle()
    // a second sheet opens over the first one: nothing resizes, the caret simply moves
    vv.height = SCREEN - 340
    act(() => { focusField(); window.dispatchEvent(new Event('focusin')) })
    settle()
    expect(result.current).toBe(340)
  })
})

/* 30.09.2026, staging phone pass («check this strange gap»): iOS PANS the visual viewport by
 * `offsetTop` to reveal a caret, and a sheet lifted by the keyboard's whole height then stood that
 * pan above the keys. The lift is the hidden FOOT of the layout viewport — the keyboard less the
 * pan — and it reaches the sheet as `--vv-foot` (lib/useViewportPan), the committed height only
 * as the fallback. */
describe('keyboardFootNow / keyboardLift — the sheet stands ON the keys', () => {
  it('is the keyboard less the pan, and 0 without a caret', () => {
    const vv = stubViewport()
    vv.height = SCREEN - 300
    vv.offsetTop = 200
    expect(keyboardFootNow()).toBe(0) // no text field focused, no keyboard
    focusField()
    expect(keyboardFootNow()).toBe(100)
    expect(keyboardInsetNow()).toBe(300) // the height caps keep the whole keyboard
    vv.offsetTop = 0
    expect(keyboardFootNow()).toBe(300)
  })

  it('falls back to the keyboard height on a pinch-zoomed page', () => {
    const vv = stubViewport()
    focusField()
    vv.scale = 2
    vv.height = (SCREEN - 340) / 2
    vv.offsetTop = 120
    expect(keyboardFootNow()).toBe(340)
  })

  it('lifts by --vv-foot, with the measured height where nothing publishes it', () => {
    expect(keyboardLift(0)).toBeUndefined()
    expect(keyboardLift(300)).toEqual({ marginBottom: 'var(--vv-foot, 300px)', '--kb-inset': '300px' })
    expect(keyboardMargin(300)).toBe('var(--vv-foot, 300px)')
  })
})

/* The installed iPhone app (18.10.2026, the Karte's review rounds 9–10): with the keys up a touch
 * collapses `innerHeight` to the visual viewport and scrolls the window by the rest, while the frame
 * `position: fixed` is laid out in (the root's client height) stays full. Measured from the live
 * `innerHeight` that read «no keyboard» and the Einsatz sheets left the keys (e2e/einsatz-keyboard.mjs). */
describe('the installed app collapses innerHeight', () => {
  afterEach(() => { Reflect.deleteProperty(document.documentElement, 'clientHeight') })

  it('still reads the keyboard and the foot from the full height', () => {
    const vv = stubViewport()
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: SCREEN })
    focusField()
    vv.height = SCREEN - 369
    window.innerHeight = SCREEN - 369
    vv.offsetTop = 369 // iOS kept its scroll: the sheet stands at the frame's foot
    expect(keyboardInsetNow()).toBe(369)
    expect(keyboardFootNow()).toBe(0)
    vv.offsetTop = 0 // …and after a scrollTo(0, 0) it honours, innerHeight still collapsed
    expect(keyboardFootNow()).toBe(369)
  })
})

/* Safari follows `interactive-widget` since iOS 27.3 (23.12.2026): with `overlays-content` its visual
 * viewport keeps its height, every reading above says 0, and the keyboard covered the sheets. */
describe('index.html — who gets overlays-content', () => {
  const html = readFileSync('index.html', 'utf8')
  const boot = () => {
    // in this order: a script above the meta would find nothing to change
    const [, meta, script] = html.match(/(<meta name="viewport"[^>]*>)[\s\S]*?<script id="keyboard-viewport">([\s\S]*?)<\/script>/)!
    document.head.innerHTML = meta
    new Function(script)()
    return document.querySelector<HTMLMetaElement>('meta[name=viewport]')!.content
  }
  afterEach(() => {
    document.head.replaceChildren()
    delete (navigator as Navigator & { virtualKeyboard?: unknown }).virtualKeyboard
  })

  it('takes it away where nothing can say how tall the keyboard is (iOS)', () => {
    expect(boot()).toBe('width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover')
  })

  it('leaves it where the VirtualKeyboard API can (Android)', () => {
    Object.defineProperty(navigator, 'virtualKeyboard', { configurable: true, value: {} })
    expect(boot()).toContain('interactive-widget=overlays-content')
  })
})
