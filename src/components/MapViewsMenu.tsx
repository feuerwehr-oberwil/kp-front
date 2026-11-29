import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { CameraView, MapCamera } from '../types'
import { Icon } from '../lib/icons'
import { appConfig } from '../config/appConfig'
import { cx } from '../lib/cx'
import { InfoToggle } from './InfoToggle'
import { LONG_PRESS_MS, useLongPress } from '../lib/useLongPress'
import { HoldChargeRing } from './HoldTargets'
import { useIsPhone } from '../lib/useIsPhone'
import { useLayer } from '../lib/overlays/layer'
import { attachMenuSlide } from '../lib/overlays/menuSlide'
import { keyboardMargin, useKeyboardInset } from '../lib/useKeyboardInset'
import { useMapBearing } from '../lib/liveBearing'
import { useLiveValue, type LiveValue } from '../lib/liveValue'
import { useFieldDraft } from '../lib/useFieldDraft'
import s from './MapViewsMenu.module.css'

/** Everything the saved-views control needs from App — the synced list plus the camera ops. */
export interface ViewsApi {
  list: CameraView[]
  /** where the map looks, as of its last settled move – the open menu follows it (the north row,
   *  the saved view it sits on) without its host rendering for every pan */
  camera: LiveValue<MapCamera>
  onGo: (v: CameraView) => void
  onSave: () => void
  onRename: (id: string, name: string) => void
  onDelete: (id: string) => void
  onResetNorth: () => void
  /** fit the incident + all placed/drawn content into view (the old scope/locate button) */
  onFit: () => void
  /** take a single GPS fix and fly to it (the on-demand «Mein Standort» blue dot) */
  onLocate: () => void
  /** what holding the compass does, and the ⓘ that says so – absent: fit (`onFit`) with the
   *  views hint. The Karte home holds to the user's own position (owner, Karte Haus round 2). */
  hold?: { run: () => void; hint: string }
  /**
   * «Standort teilen» — reporting your own position to the command post for this Einsatz.
   *
   * It lives here, one row under «Mein Standort», because it is the same subject (where am I)
   * and because it has to be an ACT: switched on deliberately per Einsatz and off again by the
   * same tap.
   *
   * The row always renders. `note` carries the sub-line — why it cannot be used, or, while it
   * IS sharing, that tapping ends it. A control that vanishes is indistinguishable from one
   * that was never built, which is exactly how this feature read as missing for an hour of
   * hunting in production (2026-08-05); and a device broadcasting somebody's location must
   * say how to stop as plainly as it said how to start.
   */
  share?: {
    on: boolean
    label: string
    /** sub-line under the label. Rendered, never a `title=`: this is a touch surface, and a
     *  tooltip nobody can hover is the same as no explanation. */
    note?: string | null
    /** dimmed and inert, but still readable — see above */
    disabled?: boolean
    /** true when the action opened a child sheet and this menu should stay suspended beneath it */
    onToggle: () => boolean
  }
}

// Is the live camera (roughly) sitting on a saved view? Lets us highlight the one we're on so
// the operator recognises where they are. Loose tolerances — flyTo lands close, not exact, and
// a hand-nudge of a few metres shouldn't drop the highlight.
function isOnView(v: CameraView, c: MapCamera): boolean {
  const dLng = Math.abs(v.center[0] - c.center[0])
  const dLat = Math.abs(v.center[1] - c.center[1])
  const dBear = Math.abs(((v.bearing - c.bearing + 540) % 360) - 180) // shortest angular gap
  return dLng < 1e-4 && dLat < 1e-4 && Math.abs(v.zoom - c.zoom) < 0.15 && dBear < 2
}

/** A saved view the menu can list and fly to: a centre as the app stores one (`LngLat`, a pair;
 *  the map throws on a latitude outside ±90) and a zoom. The load gate keeps a stored view whose
 *  camera is missing or broken (lib/workspace · isCameraViewRow – the next save would delete a
 *  dropped row), so the menu leaves it out here. */
const hasCamera = (v: CameraView) =>
  Array.isArray(v.center) && v.center.length === 2 && Number.isFinite(v.center[0])
  && Number.isFinite(v.center[1]) && Math.abs(v.center[1]) <= 90 && Number.isFinite(v.zoom)

/** Is the map turned away from north? «Nach Norden» only stands in the menu then (owner's
 *  iPhone, 24.11.2026: on a north-up map the row does nothing). Half a degree, not zero: a
 *  keyboard turn back or a flyTo lands near 0, not exactly on it. */
const isTurned = (bearing: number) => Math.abs(((bearing + 540) % 360) - 180) >= 0.5

/** A saved view's name, being renamed. Return commits and puts the keys down, Esc KEEPS what was
 *  typed and leaves the field (owner, 17.11.2026 – like tapping away; a typo is fixed with ↶). The
 *  name writes when the field is left – also when the menu closes around it without a blur, a tap
 *  on the map (lib/useFieldDraft, UX pattern sweep 29.11.2026). */
function RenameField({ name, label, onRename, onDone }: {
  name: string
  label: string
  onRename: (name: string) => void
  /** the field was left: the row goes back to the view */
  onDone: () => void
}) {
  const draft = useFieldDraft(name, onRename)
  return (
    <input
      className={cx('ip-input', s.input)} autoFocus value={draft.value} aria-label={label} enterKeyHint="done"
      onChange={(e) => draft.change(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.currentTarget.blur() } }}
      onBlur={() => { draft.commit(); onDone() }}
    />
  )
}

function ViewsPopover({ api, readOnly, coordsOn, onToggleCoords, onClose, dockRef }: {
  dockRef: RefObject<HTMLDivElement | null>
  api: ViewsApi
  readOnly: boolean
  coordsOn?: boolean
  onToggleCoords?: () => void
  onClose: () => void
}) {
  const cp = appConfig.copy.mapViews
  const hint = api.hold?.hint ?? cp.hint
  const current = useLiveValue(api.camera)
  const [editingId, setEditingId] = useState<string | null>(null)
  const isPhone = useIsPhone()
  const views = api.list.filter(hasCamera)
  // the rename field joins the Einsatz sheets' keyboard model (lib/useKeyboardInset, CONT.9): on a
  // phone the dock stands on the bars, where the keys would cover the field – it rides up onto them
  const kb = useKeyboardInset(editingId != null && isPhone)
  // the ⓘ at the end of the last row (or a locked device's foot) opens its sentence under it – the
  // menu has the room, a floating tip would land on the map – and keeps it in view
  const [help, setHelp] = useState(false)
  const helpRef = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => { if (help) helpRef.current?.scrollIntoView?.({ block: 'nearest' }) }, [help])
  // a finger slides through the rows the iOS way (lib/overlays/menuSlide; round 18.11.2026) – the
  // rows that act, never a view's ✎ / 🗑 or the ⓘ
  useEffect(() => {
    const el = dockRef.current
    return el ? attachMenuSlide(el, `.${s.north},.${s.go},.${s.save}`) : undefined
  }, [dockRef])
  // THE ⓘ (InfoToggle): 36px to the eye, 44px to the finger, the blue wash while open
  const helpBtn = <InfoToggle open={help} onToggle={() => setHelp((v) => !v)} label={hint} className={s.info} />

  // No visible scrim — the dock sits over the map like the measure/draw ToolDock. A tap or a drag
  // beside it only CLOSES it (lib/overlays/layer, owner call 2, 17.11.2026 – on every width; the
  // phone's used to go on to the map and the tablet's did nothing), as do the compass tile, a row,
  // Escape and the native back.
  // ⚠️ No ✕ row (29.09.2026, sweep K14): a menu closes on its own tile or on a row, like the
  // Einsatz menu, which has neither ✕ nor a lone ⓘ tile — the two cost ~120px on a phone.
  return createPortal(
    <>
      {/* same spot as the measure/draw ToolDock, and the same glass: centred just left of
          the right tool rail (see .wb-dock / .wb-dock-map); the ⓘ ends the last row. */}
      <div ref={dockRef} className={cx(s.pop, s.dock, "mv-dock")} role="dialog" aria-label={cp.title}
        style={kb > 0 ? { bottom: `calc(${keyboardMargin(kb)} + var(--float-gap))` } : undefined}>
        {isTurned(current.bearing) && (
          <button className={cx(s.row, s.north)} onClick={() => { api.onResetNorth(); onClose() }}>
            <span className={s.ico}><Icon id="compass" /></span>
            <span className={s.name}>{cp.north}</span>
          </button>
        )}
        <button className={cx(s.row, s.north)} onClick={() => { api.onFit(); onClose() }}>
          <span className={s.ico}><Icon id="cross" /></span>
          <span className={s.name}>{cp.fit}</span>
        </button>
        <button className={cx(s.row, s.north)} onClick={() => { api.onLocate(); onClose() }}>
          <span className={s.ico}><Icon id="locate" /></span>
          <span className={s.name}>{cp.locate}</span>
        </button>
        {/* Standort teilen, directly under «Mein Standort» — same subject, and the one control
            that turns reporting on and off. Closes the menu like every other ACTION row here
            (the coords row below stays open because it is a display toggle you read in place):
            once you have switched sharing on you want the map back, the confirmation is the
            indicator in the top bar, and when the tap opens the name sheet instead this dock
            must be out of the way rather than sitting behind it. */}
        {api.share && (
          <button
            type="button"
            className={cx(s.row, s.north, api.share.on && s.on, api.share.disabled && s.rowOff, api.share.note && s.hasNote)}
            aria-pressed={api.share.on}
            disabled={!!api.share.disabled}
            onClick={() => { if (!api.share!.onToggle()) onClose() }}
          >
            {/* NOT the «locate» crosshair: this row sits directly under «Mein Standort», and
                giving two adjacent rows the same glyph is how an eye slides straight past the
                one it is looking for. «people» also says what the row actually does — it puts
                you on the Personen layer, which is the icon that layer carries. */}
            <span className={s.ico}><Icon id="people" /></span>
            <span className={s.name}>
              {api.share.label}
              {api.share.note && <small className={s.why}>{api.share.note}</small>}
            </span>
          </button>
        )}
        {/* coordinate readout toggle — lives here instead of as its own rail-footer button
            (rarely used; freed the slot for Ebenen). On a tablet/desktop it stays open so the
            state flip is visible in place.
            ⚠️ On a PHONE it closes (05.09.). This dock is nearly the whole screen there, and the
            readout it switches on lands under it — the coordinate the operator asked for, behind
            the menu they asked for it from. Closing in BOTH directions on purpose: nothing of
            the flip is readable behind the dock either way, so «tap the row, see the map» is the
            one rule to remember. */}
        {onToggleCoords && (
          <button className={cx(s.row, s.north, coordsOn && s.on)} aria-pressed={coordsOn}
            onClick={() => { onToggleCoords(); if (isPhone) onClose() }}>
            <span className={s.ico}><Icon id="coords" /></span>
            <span className={s.name}>{appConfig.copy.nav.coords}</span>
          </button>
        )}
        {/* No empty state: an operator who has saved no view is told nothing by a paragraph
            saying so — the «Ansicht speichern» row below IS the instruction, and the ⓘ carries
            the explanation. (18.09.2026) */}
        {views.length > 0 && <div className={s.sep} />}
        {views.map((v) => editingId === v.id ? (
          <div key={v.id} className={cx(s.row, s.editing)}>
            <span className={s.ico} style={{ transform: `rotate(${-v.bearing}deg)` }}><Icon id="compass" /></span>
            <RenameField name={v.name} label={cp.rename} onRename={(name) => api.onRename(v.id, name.trim())}
              onDone={() => setEditingId(null)} />
          </div>
        ) : (
          <div key={v.id} className={cx(s.row, isOnView(v, current) && s.on)}>
            <button className={s.go} onClick={() => { api.onGo(v); onClose() }}>
              <span className={s.ico} style={{ transform: `rotate(${-v.bearing}deg)` }}><Icon id="compass" /></span>
              <span className={s.name}>{v.name}</span>
            </button>
            {!readOnly && (
              <>
                <button className={s.mini} aria-label={cp.rename} title={cp.rename} onClick={() => setEditingId(v.id)}><Icon id="pen" /></button>
                <button className={s.mini} aria-label={cp.delete} title={cp.delete} onClick={() => api.onDelete(v.id)}><Icon id="trash" /></button>
              </>
            )}
          </div>
        ))}
        {!readOnly && (
          <>
            <div className={s.sep} />
            {/* the last row carries the ⓘ at its end (K14) — a row of its own for one icon was
                44px of menu for nothing */}
            <div className={s.row}>
              <button className={s.save} onClick={() => api.onSave()}>
                <span className={s.ico}><Icon id="plus" /></span>
                <span className={s.name}>{cp.save}</span>
              </button>
              {helpBtn}
            </div>
          </>
        )}
        {/* a locked device has no «Ansicht speichern» row to end with, and the views hint teaches
            saving, which it cannot do (RBAC audit 22.10.2026) — so no ⓘ, unless the surface states
            its own hold (Karte home: `hold.hint`), which is not about saving */}
        {readOnly && api.hold && <div className={s.foot}>{helpBtn}</div>}
        {/* the ⓘ's sentence, under whichever row carries it */}
        {help && (!readOnly || api.hold) && <p ref={helpRef} className={s.help}>{hint}</p>}
      </div>
    </>,
    document.body,
  )
}

/** The compass needle. It turns WITH the finger while the Karte is being rotated (03.10.2026,
 *  owner: «live-update the compass while rotating similar to the wind direction») — the same
 *  per-frame store the wind arrow reads (lib/liveBearing), so only this span re-renders per
 *  frame, never the button, its menu or IncidentWorkspace. While no Karte is mounted it shows the
 *  settled bearing (`camera`, the host's last move end). NO transition on it (07-toolrail · .vrail-compass,
 *  KarteApp · utilGlyph): per frame it would only trail the finger, and at the ±180°
 *  seam MapLibre's bearing flips sign, which a transition spins the long way round. */
function CompassGlyph({ camera, className }: { camera: LiveValue<MapCamera>; className: string }) {
  const live = useMapBearing(camera)
  return <span className={className} style={{ transform: `rotate(${-live}deg)` }}><Icon id="compass" /></span>
}

/**
 * The multi-purpose compass: always visible (it rotates to the live bearing as an indicator),
 * and tapping it opens the saved-views popover — `Nach Norden`, the team's saved framings, and
 * `Aktuelle Ansicht speichern`. The trigger styling is supplied by the caller so it sits
 * natively in either the tool rail's view bar (`rail`) or the top-right map HUD (`util`).
 */
export function MapViewsButton({ api, readOnly, variant, btnClassName, activeClassName, glyphClassName, label, open, onOpenChange, coordsOn, onToggleCoords }: {
  api: ViewsApi
  readOnly: boolean
  variant: 'rail' | 'util'
  btnClassName: string
  /** applied when open, so the compass lights up like any other active tool button */
  activeClassName?: string
  glyphClassName: string
  /** the word: under the glyph in the rail variant; in the HUD variant only when given (the Karte's
   *  phone tile – the Einsatz's HUD compass is icon-only) */
  label?: string
  /** controlled by App so the popover is mutually exclusive with the drawing/measure tool docks */
  open: boolean
  onOpenChange: (open: boolean) => void
  /** coordinate-readout toggle row in the popover (replaces the old rail-footer button) */
  coordsOn?: boolean
  onToggleCoords?: () => void
}) {
  const cp = appConfig.copy.mapViews
  const glyph = <CompassGlyph camera={api.camera} className={glyphClassName} />

  // Hold the compass to fit the incident into view (or what `api.hold` says), without going through the menu. A quiet
  // shortcut for the one row that gets used over and over — deliberately undiscoverable by
  // accident (the OFFER hold, lib/holdTimings, with its ring; cancels on any movement, so a pan or
  // a scroll of the rail never trips it) and never the ONLY way there: «Einpassen» stays a plain
  // row one tap in. In an Einsatz the hold fits; peacetime's Karte finds Mein Standort (`api.hold`).
  const triggerRef = useRef<HTMLButtonElement>(null)
  const dockRef = useRef<HTMLDivElement>(null)
  // the way out is every layer's (lib/overlays/layer): a tap beside the dock only closes it, on
  // every width; Escape closes it alone (a field – the rename input – leaves itself first) and
  // focus goes back to the compass; the native back closes it
  useLayer({ open, onClose: () => onOpenChange(false), inside: [dockRef, triggerRef], returnFocus: triggerRef })
  const hold = useLongPress()
  // A fired hold must not also open the menu: the browser still delivers the click on release.
  // Cleared at the START of every press, not only when that click arrives — a hold whose click
  // never lands (pointercancel, a finger that slid off) would otherwise leave the flag set and
  // silently swallow the NEXT tap, turning the compass dead for one press.
  const fired = useRef(false)
  const holdProps = hold.press(() => { fired.current = true; if (api.hold) api.hold.run(); else api.onFit() })
  // the hold's charge ring haloes the needle, so the fit never fires without a warning
  const ring = hold.held && <HoldChargeRing since={hold.held.since} ms={LONG_PRESS_MS} />

  return (
    <>
      <button
        ref={triggerRef}
        className={cx(btnClassName, open && activeClassName)}
        title={cp.title}
        aria-label={cp.title}
        aria-expanded={open}
        aria-haspopup="dialog"
        // `data-holdaction` (from the hold's props): the HUD compass is icon-only, so the
        // hold-tooltip would pop «Ansichten» at the same 350 ms as the fit
        {...holdProps}
        onPointerDown={(e) => { fired.current = false; holdProps.onPointerDown(e) }}
        onClick={() => {
          if (fired.current) { fired.current = false; return }
          onOpenChange(!open)
        }}
      >
        {variant === 'rail'
          ? <><span className="vrail-glyph"><span className="tb-act-ic">{glyph}{ring}</span></span><span className="vrail-label">{label ?? cp.title}</span></>
          : <><span className="tb-act-ic">{glyph}{ring}</span>{label && <span>{label}</span>}</>}
      </button>
      {open && <ViewsPopover dockRef={dockRef} api={api} readOnly={readOnly} coordsOn={coordsOn} onToggleCoords={onToggleCoords} onClose={() => onOpenChange(false)} />}
    </>
  )
}
