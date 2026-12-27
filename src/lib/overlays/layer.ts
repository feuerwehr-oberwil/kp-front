/*
 * **The way out of a layer** (duck sweep 17.11.2026, owner calls 2 + 3) – ONE mechanism for every
 * container that opens over or beside the work:
 *
 * - **A tap beside it only closes it.** The whole gesture is swallowed – it never reaches the map,
 *   the board or a list underneath, so it cannot place, select or deselect anything (CONT.1). The
 *   Base UI `Menu` and `Popover` get the same from their modal backdrop; a hand-rolled container
 *   gets it here (`useLayer`).
 * - **…except on a «Bedienleiste»** (`BARS`: the rails, the tool bar, the head, the view bar, the messages, the chips) for a layer that
 *   opts in with `throughBars` – the Gebäude-Karte (owner pick UX journeys M·2, 25.11.2026; it
 *   narrows call 2 of 17.11.2026). A tap there closes the layer AND does what it says: a rail tile
 *   has nothing under it to protect, and a button that does nothing on the first tap reads as a
 *   frozen app at 3am. A tap on the map beside the layer still only closes it. Beside a page (lib/splitView)
 *   a tap on the OTHER side acts and leaves the layer open: the card opens by itself on the Karte, and it
 *   took the first «Kontakt» on the Trupps otherwise. So does a tap on the messages over the Karte, and
 *   Escape goes to the side tapped last.
 * - **One Esc closes one thing.** The key is taken in the CAPTURE phase on `window` and stopped, so
 *   no surface ladder (Lage, Plan, Karte) peels a second layer with the same press (CONT.2). A
 *   field keeps its own Esc (it leaves the field first), a dialog or menu with the focus keeps its.
 * - **The native back closes the top layer** (Android's back, the iOS edge swipe), one per press;
 *   with nothing open it does what it did before (CONT.4, `useBackLayer`). Every primitive – Sheet,
 *   Overlay, ConfirmCard, Menu, Popover – and every `useLayer` container registers; so do the
 *   hand-rolled things that close on Esc by themselves and stand on a surface that never changes
 *   its address while they are open (UX pattern sweep 29.11.2026: the `.ctx` editors, the Passung
 *   dock, the time wheel, the dock ⓘ), each with the very close its Esc
 *   runs – back = Esc. ⚠️ A layer over a surface that REPLACES its address (the Karte's `?objekt=`)
 *   or pushes a page while it is open (the admin) leaves its entry behind on this model.
 * - **Focus goes back to the opener** when a hand-rolled layer closes with the focus inside it, so
 *   the next key press after Esc lands somewhere (CONT.8).
 *
 * Only the TOPMOST hand-rolled layer answers a tap or a key – a second one open under it waits for
 * its own turn. A press on something that opened ABOVE it (a sheet, a confirm, a toast) is not
 * «outside»: that surface owns it. Under a page that covers the whole app the layer is deaf: the
 * first tap there would only close a card that nobody sees.
 */

import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { flatStep, isWalkPop, pushAppEntry, walkBack, whenSettled } from '../../objectVisits/route'
import { isTextField } from './fieldFirst'
import { pictureOfCovered, pictureUnderLayers } from '../swipePicture'
import { besideKarte, keysFor, sideOf } from '../splitView'

// ── the native back (CONT.4) ────────────────────────────────────────────────────────────────────

/*
 * ⚠️ ONE history entry for however many layers are open, not one per layer. A layer closed by its
 * ✕ has to take its entry away again (`walkBack`, async), and a sheet that hands over to the next
 * one (close A, open B in the same tick) would otherwise race its own walk. So: the first layer to
 * open pushes the entry (counted – objectVisits/route · pushAppEntry, so `leaveAppEntries` walks
 * over it like any other), the back gesture that leaves it closes the TOP layer and pushes it again
 * while more stay open, and the last layer to close walks it back – a task later, once a hand-over
 * has had its chance to open the next.
 */
const ENTRY = 'kpLayer'
type BackLayer = { close: () => void; page?: boolean }
const backStack: BackLayer[] = []
let entryPushed = false
let syncQueued = false
/** waiting for the last layer to be gone (`whenNoLayer`) */
const onGone: Array<() => void> = []

const onEntry = () => !!(window.history.state as Record<string, unknown> | null)?.[ENTRY]

function syncEntry(): void {
  // a task later the page can be gone: a test file's last unmount queues this, then its DOM ends
  if (typeof window === 'undefined') return
  whenSettled(() => {
    if (backStack.length && !entryPushed) {
      pushAppEntry(window.location.href, { [ENTRY]: true, ...flatStep })
      entryPushed = true
    } else if (!backStack.length && entryPushed) {
      entryPushed = false
      // re-checked on landing: a layer that opened while the walk was under way needs an entry
      if (onEntry()) { walkBack(1, scheduleSync); return }
    }
    if (!backStack.length) onGone.splice(0).forEach((f) => f())
  })
}

/**
 * Run `f` once no layer is open and their entry is off the history – now, when that is so. For a
 * surface with entries of its own (lib/historyTrail · useBackSteps): pushed over an open layer they
 * would take its back press.
 */
export function whenNoLayer(f: () => void): void {
  if (backStack.length || entryPushed) onGone.push(f)
  else f()
}

function scheduleSync(): void {
  if (syncQueued) return
  syncQueued = true
  setTimeout(() => { syncQueued = false; syncEntry() }, 0)
}

function onPop(e: PopStateEvent): void {
  // a walk is someone leaving (or our own clean-up), not the user's back
  if (isWalkPop(e)) return
  // back out of a page that a menu opened: the menu's own entry still stands under it
  if (!entryPushed && !backStack.length && onEntry()) { walkBack(1); return }
  if (!entryPushed || onEntry()) return
  entryPushed = false
  backStack[backStack.length - 1]?.close()
  scheduleSync()
}
// after objectVisits/route's own listener (imported above), which turns a FORWARD step around first
if (typeof window !== 'undefined') {
  window.addEventListener('popstate', onPop)
  // Android back reaches the newest sheet before the underlying surface can take it.
  window.addEventListener('kp-native-back', event => {
    const top = backStack[backStack.length - 1]
    if (!top || underPage.has(top)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    top.close()
  }, { capture: true })
}

/**
 * Is a layer open right now – a sheet, the composer, a dialog, a confirm, a menu, a popover, a
 * hand-rolled container? Every one of them joins the back stack while it is open.
 */
export function layerOpen(): boolean {
  return backStack.length > 0
}

let underPage: ReadonlySet<BackLayer> = new Set()
/** A page that covers the whole app (the phone apps' karte/OfflineHost): Android's Back belongs to the
 *  page and to what opens over it, not to a sheet that stays open under it. */
export function useCoveringPage(open: boolean): void {
  useEffect(() => {
    if (!open) return
    underPage = new Set(backStack)
    if (underPage.size) pictureOfCovered()
    return () => { underPage = new Set() }
  }, [open])
}

/** The layer the native back closes next. `page`: it covers the screen as a page of its own ·
 *  `overLayers`: a layer is still open under it. */
export function topLayer(): { page: boolean; overLayers: boolean } | null {
  const top = backStack[backStack.length - 1]
  return top ? { page: !!top.page, overLayers: backStack.some((l) => underPage.has(l)) } : null
}

/** Test seam – the stack is module state. */
export function resetBackLayers(): void {
  backStack.length = 0
  entryPushed = false
  syncQueued = false
  onGone.length = 0
}

/**
 * The native back closes this layer while `open` – one layer per press, the newest first. Every
 * overlay primitive calls it; a hand-rolled container gets it through `useLayer`. `page`: it covers
 * the screen as a page of its own, so the iPhone app's swipe moves it (lib/native/swipeBack).
 */
export function useBackLayer(open: boolean, close: () => void, { page = false } = {}): void {
  const latest = useRef(close)
  useEffect(() => { latest.current = close })
  useEffect(() => {
    if (!open) return
    const layer: BackLayer = { close: () => latest.current(), page }
    if (!backStack.length) pictureUnderLayers(true)
    backStack.push(layer)
    scheduleSync()
    return () => {
      const i = backStack.indexOf(layer)
      if (i >= 0) backStack.splice(i, 1)
      if (!backStack.length) pictureUnderLayers(false)
      scheduleSync()
    }
  }, [open, page])
}

// ── the outside tap (CONT.1) ────────────────────────────────────────────────────────────────────

/** The events of one gesture after its `pointerdown`. All of them stop at `window` until it ends. */
const TAIL_EVENTS = ['pointerup', 'pointermove', 'pointercancel', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'touchstart', 'touchmove', 'touchend', 'touchcancel'] as const
/** No click follows a drag; the gesture counts as over this long after the finger lifted. */
const TAIL_MS = 400
/** the swallow under way, so the next gesture can end it */
let endSwallow: (() => void) | null = null

/**
 * Swallow the rest of the gesture whose `pointerdown` is `down`: the finger that closed a layer
 * neither pans, nor taps, nor holds whatever lay under it. `touchstart` is cancelled too – that is
 * what keeps a touch from synthesising the mouse events and the click a map listens to. A click is
 * the gesture's only once its finger has lifted, and the next `pointerdown` is a new gesture.
 */
export function swallowGesture(down: PointerEvent): void {
  endSwallow?.()
  down.preventDefault()
  down.stopPropagation()
  let lifted = false
  let timer = 0
  const stop = (e: Event) => {
    if ((e.type === 'click' || e.type === 'dblclick') && !lifted) return
    e.stopPropagation()
    if (e.cancelable) e.preventDefault()
    if (e.type === 'pointerup' || e.type === 'pointercancel' || e.type === 'touchend' || e.type === 'touchcancel') {
      lifted = true
      clearTimeout(timer)
      timer = window.setTimeout(end, TAIL_MS)
    }
    if (e.type === 'click') end()
  }
  const end = () => {
    clearTimeout(timer)
    for (const t of TAIL_EVENTS) window.removeEventListener(t, stop, true)
    window.removeEventListener('pointerdown', end, true)
    if (endSwallow === end) endSwallow = null
  }
  for (const t of TAIL_EVENTS) window.addEventListener(t, stop, { capture: true, passive: false })
  window.addEventListener('pointerdown', end, true)
  endSwallow = end
  // a gesture whose end never arrives (the element under it went away) still lets go
  timer = window.setTimeout(end, 3000)
}

// ── the hand-rolled layer ───────────────────────────────────────────────────────────────────────

/** Surfaces that open ABOVE a hand-rolled layer and own their presses: a press there is not «outside».
 *  `[data-base-ui-inert]` is the invisible backdrop of a Base UI menu / popover – it takes that tap. */
const ABOVE = '[role="dialog"], [role="alertdialog"], [role="menu"], [data-base-ui-inert], .ui-backdrop, .help-scrim, .confirm-backdrop, .toaster'
/** Where the focus says somebody else owns Escape: a dialog, a menu. */
const KEY_OWNER = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
/** The «Bedienleisten» a `throughBars` layer lets a tap reach (owner pick M·2, 25.11.2026): the
 *  surface rail (`.navrail`), the tool rail and the Plan's tools (`.vrail`), the head (`.topbar`)
 *  and the view bar in the bottom corner (`.view-bar`: Ebenen, Ansichten, zoom) – and the message
 *  strip and the chips beside the card: the card opens by itself, and it would take the first tap on
 *  an alarm's «Zum Trupp». */
const BARS = '.navrail, .vrail, .topbar, .view-bar, .ml, .wb-scale-chip'

type HandLayer = { inside: (t: Node) => boolean; hearsEsc: () => boolean }
const handStack: HandLayer[] = []

/** inside ANY open hand-rolled layer – that one is not «above», it is the next layer down */
const inHandLayer = (t: Node) => handStack.some((l) => l.inside(t))

export interface LayerOptions {
  open: boolean
  onClose: () => void
  /** What counts as inside: the container and the control that toggles it (a press there is its own). */
  inside: ReadonlyArray<RefObject<Element | null>>
  /** Focus goes back here when the layer closes with the focus inside it. Default: whatever had the
   *  focus when the layer opened (the opener), if anything did. */
  returnFocus?: RefObject<HTMLElement | null>
  /** A sheet opened FROM this layer holds the screen: the layer waits under it, deaf to taps and Esc. */
  suspended?: boolean
  /** `false`: the container answers Escape itself (ComboMenu: in its search row the first Esc
   *  empties a query – SearchField's – and the next closes the list; it never merely leaves the
   *  field). It still counts as the top layer for the others. */
  escape?: boolean
  /** `false`: no outside-tap rule (a mode, not a container – the armed ✥ ⟳, a fanned pile). */
  outside?: boolean
  /** `false`: the native back leaves it alone (a mode is not a layer the back gesture closes). */
  back?: boolean
  /** `true`: a tap on a Bedienleiste (`BARS`) closes the layer and is NOT swallowed – the tile
   *  does what it says in the same tap. Only for a layer none of whose toggles sits on a bar
   *  (a bar toggle outside `inside` would close the layer and then open it again). */
  throughBars?: boolean
}

/**
 * Give a hand-rolled container (a menu, a floating card, a dock) the app's one way out – see the
 * file header: a tap beside it only closes it, one Esc closes it alone, the native back closes it,
 * focus returns to its opener.
 *
 *   const card = useRef<HTMLDivElement>(null), chip = useRef<HTMLButtonElement>(null)
 *   useLayer({ open, onClose: close, inside: [card, chip], returnFocus: chip })
 *
 * A transient MODE on a surface (the armed ✥ ⟳, a fanned pile) joins the same Esc stack with
 * `{ inside: [], outside: false, back: false }`: its Esc is taken first and alone, the selection
 * under it stays.
 */
export function useLayer({ open, onClose, inside, returnFocus, suspended = false, escape = true, outside = true, back = true, throughBars = false }: LayerOptions): void {
  const latest = useRef({ onClose, inside, returnFocus })
  useEffect(() => { latest.current = { onClose, inside, returnFocus } })
  useBackLayer(open && back, onClose)
  useEffect(() => {
    if (!open || suspended) return
    const side = () => sideOf(latest.current.inside.find((r) => r.current)?.current)
    const layer: HandLayer = {
      inside: (t) => latest.current.inside.some((r) => !!r.current?.contains(t)),
      // beside a page Escape belongs to the side tapped last (lib/splitView)
      hearsEsc: () => { const at = side(); return !at || keysFor(at) },
    }
    handStack.push(layer)
    // under a page that covers the app (the phone apps' karte/OfflineHost) the layer waits
    const covered = () => latest.current.inside.some((r) => !!r.current?.closest('[data-covered]'))
    const top = () => handStack[handStack.length - 1] === layer && !covered()
    const topForEsc = () => { const hears = handStack.filter((l) => l.hearsEsc()); return hears[hears.length - 1] === layer && !covered() }
    const onDown = (e: PointerEvent) => {
      const t = e.target instanceof Element ? e.target : null
      if (!outside || !t || !top() || layer.inside(t)) return
      // a surface above us owns its press – unless it is the sheet this layer itself sits IN (a
      // ComboMenu's own sheet: a tap on the next field there is «beside» the list)
      const host = t.closest(ABOVE)
      if (host && !inHandLayer(t) && !latest.current.inside.some((r) => !!r.current && host.contains(r.current))) return
      // the other side of a split view: a hand works there, and this layer covers nothing of it
      // (…and the messages, which stand over the Karte)
      if (throughBars && besideKarte() && sideOf(t) !== side() && (sideOf(t) || t.closest('[data-split-edge], .ml'))) return
      // a Bedienleiste's tile: close, and let the press go on to the tile
      if (throughBars && t.closest(BARS)) { latest.current.onClose(); return }
      swallowGesture(e)
      latest.current.onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (!escape || e.key !== 'Escape' || !topForEsc() || e.defaultPrevented) return
      const t = e.target instanceof Element ? e.target : null
      // a field leaves itself first (its own Esc keeps what was typed and blurs)
      if (t && isTextField(t)) return
      // a dialog or a menu with the focus owns the key – unless it is this very layer
      if (t?.closest(KEY_OWNER) && !inHandLayer(t)) return
      if (document.querySelector('.confirm-card')) return
      e.preventDefault()
      e.stopImmediatePropagation()
      latest.current.onClose()
    }
    window.addEventListener('pointerdown', onDown, { capture: true, passive: false })
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      const i = handStack.indexOf(layer)
      if (i >= 0) handStack.splice(i, 1)
    }
  }, [open, suspended, escape, outside, throughBars])
  // closing – or unmounting – with the focus inside (or already dropped to <body>): back to the
  // opener. A LAYOUT effect, so the opener is read before a layer's own effect moves the focus in
  // (Ebenen focuses its first row).
  useLayoutEffect(() => {
    if (!open) return
    const a = document.activeElement
    const opener = a instanceof HTMLElement && a !== document.body ? a : null
    return () => {
      const to = latest.current.returnFocus?.current ?? opener
      const now = document.activeElement
      if (to && to.isConnected && (!now || now === document.body || latest.current.inside.some((r) => r.current?.contains(now)))) to.focus({ preventScroll: true })
    }
  }, [open])
}

/**
 * A surface-wide MODE in the Esc ladder – the Wiedergabe («Zurück zu Live»), «Zeigen» (off): Esc
 * leaves it while `on`. Its turn comes after every layer – it waits while anything is in the back
 * stack (a sheet, a card, the Passung dock, an open object, a tapped ⓘ: their Esc, or the surface
 * ladder's, closes them first) – and after every control with an Esc of its own (those stop the
 * key on its way up); it listens on `document` as the key bubbles, before the surface's ladder
 * (lib/hotkeyRoute, on `window`). A field, a dialog or a menu with the focus keeps the key, as
 * everywhere. The native back leaves a mode alone: it is no layer.
 */
export function useEscapeMode(on: boolean, leave: () => void): void {
  const latest = useRef(leave)
  useEffect(() => { latest.current = leave })
  useEffect(() => {
    if (!on) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || layerOpen()) return
      const t = e.target instanceof Element ? e.target : null
      if (t && (isTextField(t) || t.closest(KEY_OWNER))) return
      if (document.querySelector('.confirm-card')) return
      e.preventDefault()
      e.stopPropagation()
      latest.current()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [on])
}

// ── the layer that stands BESIDE the work ───────────────────────────────────────────────────────

/** Escapes a surface's own ladder has used (lib/hotkeyRoute · routeEscape). A mark, not
 *  `preventDefault`: that would also stop the browser from leaving its full screen. */
const usedEscapes = new WeakSet<Event>()
/** A surface says that this Escape closed something of its own. */
export function markEscapeUsed(e: Event): void { usedEscapes.add(e) }

/** Opened over everything, the beside-layer included: a press there is neither beside it nor in it.
 *  ⚠️ Only a menu's own backdrop: Base UI puts `data-base-ui-inert` on the whole page beside the layer too. */
const OVER = '[role="alertdialog"], [role="menu"], [role="presentation"][data-base-ui-inert], .ui-backdrop, .ui-dialog, .journal-composer, .confirm-backdrop, .toaster'

/**
 * A container that stands beside the work instead of over it (`Overlay · beside`: the Verlauf on a
 * wide screen). No scrim, no focus trap, no entry for the native back; a press outside goes to what
 * it hits and leaves the container open.
 *
 * - `onLeave` runs when the hand goes to the work beside it (a press or the focus outside).
 * - Such a press takes the focus out of the container, so the next key belongs to the work.
 * - Escape goes to the side used last. Inside, the container's own ladder (`escape`) answers. Outside,
 *   the surface peels its own state first; an Escape nobody used closes the container.
 */
export function useBesideLayer({ on, popup, onLeave, escape, close }: {
  on: boolean
  popup: RefObject<HTMLElement | null>
  onLeave?: () => void
  escape: () => void
  close: () => void
}): void {
  const latest = useRef({ onLeave, escape, close })
  useEffect(() => { latest.current = { onLeave, escape, close } })
  useEffect(() => {
    if (!on) return
    let inside = true
    let atEnd: ((e: KeyboardEvent) => void) | null = null
    // a field focused while React commits finds the ref empty for that moment: the last frame stands,
    // and before the first one nothing is known, so the hand stays where it was
    let frame: HTMLElement | null = null
    const within = (t: Element) => { frame = popup.current ?? frame; return frame ? frame.contains(t) : inside }
    const over = (t: Element) => !!t.closest(OVER)
    const onDown = (e: PointerEvent) => {
      const t = e.target instanceof Element ? e.target : null
      if (!t || over(t)) return
      inside = within(t)
      if (inside) return
      latest.current.onLeave?.()
      const a = document.activeElement
      if (a instanceof HTMLElement && within(a)) a.blur()
    }
    const onFocus = (e: FocusEvent) => {
      const t = e.target instanceof Element ? e.target : null
      if (!t || over(t) || t.hasAttribute('data-base-ui-focus-guard')) return
      const was = inside
      inside = within(t)
      if (was && !inside) latest.current.onLeave?.()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      const t = e.target instanceof Element ? e.target : null
      // in the container the key goes its usual way; a field, a menu or a dialog keeps its own
      if (!t || within(t) || isTextField(t) || t.closest(KEY_OWNER) || document.querySelector('.confirm-card')) return
      // the focus fell to <body> while the hand was in the container (its first Esc left a field)
      if (inside) {
        e.preventDefault()
        e.stopImmediatePropagation()
        latest.current.escape()
        return
      }
      // The surface has its turn first: this listener is added while the key is on its way down, so
      // it is the last one on `window` as the key comes up. A control that stopped the key (a tool's
      // ⓘ) used it, and it never gets here.
      forget()
      atEnd = (up) => { atEnd = null; if (up === e && !e.defaultPrevented && !usedEscapes.has(e)) latest.current.close() }
      window.addEventListener('keydown', atEnd, { once: true })
    }
    const forget = () => { if (atEnd) window.removeEventListener('keydown', atEnd); atEnd = null }
    window.addEventListener('pointerdown', onDown, true)
    document.addEventListener('focusin', onFocus)
    window.addEventListener('keydown', onKey, true)
    return () => {
      forget()
      window.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('focusin', onFocus)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [on, popup])
}

/** Test seam – the stacks are module state. */
export function resetLayers(): void {
  endSwallow?.()
  handStack.length = 0
  resetBackLayers()
}
