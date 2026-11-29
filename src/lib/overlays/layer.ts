/*
 * **The way out of a layer** (duck sweep 17.11.2026, owner calls 2 + 3) – ONE mechanism for every
 * container that opens over or beside the work:
 *
 * - **A tap beside it only closes it.** The whole gesture is swallowed – it never reaches the map,
 *   the board or a list underneath, so it cannot place, select or deselect anything (CONT.1). The
 *   Base UI `Menu` and `Popover` get the same from their modal backdrop; a hand-rolled container
 *   gets it here (`useLayer`).
 * - **…except on a «Bedienleiste»** (`BARS`: the rails, the tool bar, the head) for a layer that
 *   opts in with `throughBars` – the Gebäude-Karte (owner pick UX journeys M·2, 25.11.2026; it
 *   narrows call 2 of 17.11.2026). A tap there closes the layer AND does what it says: a rail tile
 *   has nothing under it to protect, and a button that does nothing on the first tap reads as a
 *   frozen app at 3am. A tap on the map beside the layer still only closes it.
 * - **One Esc closes one thing.** The key is taken in the CAPTURE phase on `window` and stopped, so
 *   no surface ladder (Lage, Plan, Karte) peels a second layer with the same press (CONT.2). A
 *   field keeps its own Esc (it leaves the field first), a dialog or menu with the focus keeps its.
 * - **The native back closes the top layer** (Android's back, the iOS edge swipe), one per press;
 *   with nothing open it does what it did before (CONT.4, `useBackLayer`). Every primitive – Sheet,
 *   Overlay, ConfirmCard, Menu, Popover – and every `useLayer` container registers; so does every
 *   hand-rolled thing that closes on Esc by itself (UX pattern sweep 29.11.2026: the `.ctx` editors,
 *   the Karte's sheets and plan reader, the Passung dock, the admin drawer, the time wheel, the ⓘ
 *   tips, the admin select), each with the very close its Esc runs – back = Esc.
 * - **Focus goes back to the opener** when a hand-rolled layer closes with the focus inside it, so
 *   the next key press after Esc lands somewhere (CONT.8).
 *
 * Only the TOPMOST hand-rolled layer answers a tap or a key – a second one open under it waits for
 * its own turn. A press on something that opened ABOVE it (a sheet, a confirm, a toast) is not
 * «outside»: that surface owns it.
 */

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { appHistoryDepth, isWalkPop, navigateTo, onAppNavigate, pushAppEntry, walkBack, whenSettled } from '../../objectVisits/route'
import { isTextField } from './fieldFirst'

// ── the native back (CONT.4) ────────────────────────────────────────────────────────────────────

/*
 * THE ENTRY MODEL (UX pattern sweep 29.11.2026 – after the lead's Sol check of #905; it replaced
 * one shared entry that a back spent and pushed again a task later: a quick double back left the
 * app with a layer still open, and Chromium skips back over an entry pushed without a tap).
 *
 * - ONE history entry per open layer. `entries` of them stand above `base`; the layer at
 *   backStack[i] owns entry base+i+1, and the history stands on ours when its depth is base+entries
 *   (objectVisits/route · appHistoryDepth – counted, so `leaveAppEntries` walks over them too).
 * - OPEN: the layers that register in one commit are pushed together in a microtask – still inside
 *   the tap's user activation – and stacked in tree order: React runs a child's effect before its
 *   parent's, so the batch is ordered by the sequence each layer took when it first RENDERED
 *   (parent before child, sibling before sibling) and the parent ends up under the child. `rank` lifts a layer over the others whatever its age (the Karte's tablet Gefahrgut
 *   card over the object panel – the Esc ladder's order). The entries are anonymous, so this order
 *   costs no history writes.
 * - BACK consumes one entry and closes the layer that owned it; nothing is pushed again. A quick
 *   double back closes two layers; a jump of n entries closes n.
 * - CLOSE BY HAND (✕, Esc, a tap beside, an unmount) walks the surplus entries off AT ONCE, in the
 *   clean-up: route's walk counter is up before any other history writer of that commit runs, and
 *   they wait for it (route · whenSettled – the Checkliste's restored levels, navigateTo's pushes).
 *   A hand-over (close A, open B in one commit) walks off, then pushes for B once it has landed.
 * - A PUSH ON TOP by someone else (an Objektbesuch opened from the Karte's sheet, before the sheet
 *   is gone) leaves our entries standing under it: they are given up, and a back that lands on one
 *   steps over it to the screen below.
 * - THE ADDRESS on our top entry is the screen's: a replace there (the Karte's `?objekt=` follows
 *   the selection) keeps the entry's flag and goes down onto the entry under it, whichever way the
 *   layers go – a one-step back, a walk off, a step over a stale entry.
 */
const ENTRY = 'kpLayer'
type BackLayer = { close: () => void; rank: number; seq: number }
const backStack: BackLayer[] = []
/** our entries above `base` – one per layer in backStack once pushed */
let entries = 0
let base = 0
/** the screen's address on our top entry – what a replace made it since the push */
let entryHref = ''
/** the depth of a top entry being walked off (0: none): a replace landing there is the screen's */
let leavingTop = 0
/** where this commit's registrations go in (tree order – see above); -1: no batch open */
let batchAt = -1
let renderSeq = 0
/** the next layer's place in tree order – taken once, when it first renders (pre-order) */
const nextSeq = () => ++renderSeq

const layerState = () => (window.history.state ?? {}) as Record<string, unknown>
const onTop = () => entries > 0 && appHistoryDepth() === base + entries
/** an entry this page pushed for a layer (the flag survives a replace – onNavigate) */
const onLayerEntry = () => appHistoryDepth() > 0 && !!layerState()[ENTRY]
/** stand on `href` – the address our top entry carried, given down to the entry under it */
const carry = (href: string) => { if (href && window.location.href !== href) navigateTo(href, { replace: true }) }

function onNavigate(): void {
  if (leavingTop ? appHistoryDepth() !== leavingTop : !onTop()) return
  entryHref = window.location.href
  if (!leavingTop && !layerState()[ENTRY]) window.history.replaceState({ ...layerState(), [ENTRY]: true }, '', entryHref)
}
onAppNavigate(onNavigate)

/** our entries are no longer on top (someone pushed over them): give them up */
function giveUp(): void {
  if (entries && appHistoryDepth() !== base + entries) entries = 0
}

/** push an entry for every open layer that has none */
function pushMissing(): void {
  whenSettled(() => {
    giveUp()
    if (!entries) base = appHistoryDepth()
    if (entries >= backStack.length) return
    for (; entries < backStack.length; entries++) pushAppEntry(window.location.href, { [ENTRY]: true })
    entryHref = window.location.href
  })
}

/** walk off the entries no open layer owns any more – now, unless another walk is under way */
function trim(): void {
  whenSettled(() => {
    giveUp()
    const surplus = entries - backStack.length
    if (surplus <= 0) { if (surplus < 0) pushMissing(); return }
    leavingTop = base + entries
    entries = backStack.length
    walkBack(surplus, () => {
      leavingTop = 0
      carry(entryHref)
      // a layer that opened while the walk was under way gets its entry now
      if (backStack.length > entries) pushMissing()
    })
  })
}

function register(layer: BackLayer): void {
  if (batchAt < 0) {
    batchAt = backStack.length
    queueMicrotask(() => { batchAt = -1; pushMissing() })
  }
  // in the batch by tree order, the batches by age; the rank goes over both (stable sorts)
  let at = backStack.length
  while (at > batchAt && backStack[at - 1].seq > layer.seq) at--
  backStack.splice(at, 0, layer)
  backStack.sort((a, b) => a.rank - b.rank)
}

function unregister(layer: BackLayer): void {
  const i = backStack.indexOf(layer)
  // gone already: a back took its entry and closed it
  if (i < 0) return
  backStack.splice(i, 1)
  if (batchAt > i) batchAt--
  trim()
}

function onPop(e: PopStateEvent): void {
  // a walk is someone leaving (or our own clean-up), not the user's back
  if (isWalkPop(e)) return
  const d = appHistoryDepth()
  if (entries && d < base + entries) {
    // back over k of our entries (one, or a jump): their owners close, the newest first
    const k = Math.min(base + entries - d, entries)
    if (d === base + entries - 1) carry(entryHref)
    const owners = backStack.splice(entries - k, k)
    entries -= k
    if (batchAt > entries) batchAt = Math.max(0, batchAt - k)
    for (const l of owners.reverse()) l.close()
    return
  }
  // a stale layer entry (a push went on top of it): one more step, to the screen it stood on
  if (!entries && !backStack.length && onLayerEntry()) {
    const href = window.location.href
    walkBack(1, () => carry(href))
  }
}
// after objectVisits/route's own listener (imported above), which turns a FORWARD step around first
if (typeof window !== 'undefined') window.addEventListener('popstate', onPop)

/**
 * Is a layer open right now – a sheet, the composer, a dialog, a confirm, a menu, a popover, a
 * hand-rolled container? Every one of them joins the back stack while it is open. For a message
 * that must not show over somebody's work (lib/useArmOnAnyTap · «Alarmton an»).
 */
export function layerOpen(): boolean {
  return backStack.length > 0
}

/**
 * Does the history stand on the open layers' top entry right now? A page change made FROM a layer
 * that closes with it (a section picked in the admin drawer) replaces this entry instead of
 * pushing over it – pushed over, it would stand between the two pages for back and forward.
 */
export function onLayersEntry(): boolean {
  return onTop()
}

/** Test seam – the stack is module state. */
export function resetBackLayers(): void {
  backStack.length = 0
  entries = 0
  base = 0
  entryHref = ''
  leavingTop = 0
  batchAt = -1
}

/**
 * The native back closes this layer while `open` – one layer per press, the newest first (the
 * entry model above). Every overlay primitive calls it; a hand-rolled container gets it through
 * `useLayer`. `rank` > 0 puts it over the open layers of a lower rank, whenever it opened.
 */
export function useBackLayer(open: boolean, close: () => void, rank = 0): void {
  const [seq] = useState(nextSeq)
  const latest = useRef(close)
  useEffect(() => { latest.current = close })
  useEffect(() => {
    if (!open) return
    const layer: BackLayer = { close: () => latest.current(), rank, seq }
    register(layer)
    return () => unregister(layer)
  }, [open, rank, seq])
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
 *  surface rail (`.navrail`), the tool rail and the Plan's tools (`.vrail`), the head (`.topbar`). */
const BARS = '.navrail, .vrail, .topbar'

type HandLayer = { inside: (t: Node) => boolean }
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
    const layer: HandLayer = { inside: (t) => latest.current.inside.some((r) => !!r.current?.contains(t)) }
    handStack.push(layer)
    const top = () => handStack[handStack.length - 1] === layer
    const onDown = (e: PointerEvent) => {
      const t = e.target instanceof Element ? e.target : null
      if (!outside || !t || !top() || layer.inside(t)) return
      // a surface above us owns its press – unless it is the sheet this layer itself sits IN (a
      // ComboMenu's own sheet: a tap on the next field there is «beside» the list)
      const host = t.closest(ABOVE)
      if (host && !inHandLayer(t) && !latest.current.inside.some((r) => !!r.current && host.contains(r.current))) return
      // a Bedienleiste's tile: close, and let the press go on to the tile
      if (throughBars && t.closest(BARS)) { latest.current.onClose(); return }
      swallowGesture(e)
      latest.current.onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (!escape || e.key !== 'Escape' || !top() || e.defaultPrevented) return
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

/** Test seam – the stacks are module state. */
export function resetLayers(): void {
  endSwallow?.()
  handStack.length = 0
  resetBackLayers()
}
