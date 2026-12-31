import { memo, useEffect, useRef, useState, type MouseEvent } from 'react'
import { MeldungenSign } from './MeldungenSign'
import { BAR_POP_OFFSET, OVERLAY_GAP, Popover, PopoverClose } from '../lib/overlays'
import { fmtMMSS } from '../lib/format'
import { formatTime, fmtWhen, fillTemplate, timeOfDay } from '../lib/format'
import { EntryGlyph, Icon } from '../lib/icons'
import { fmtClock, type AtemschutzAlarmState } from '../lib/atemschutz'
import { serverNow } from '../lib/serverClock'
import type { Incident, MapCamera, WeatherData } from '../types'
import { condition } from '../lib/weatherCondition'
import { appConfig } from '../config/appConfig'
import { useEinsatzuhr } from '../lib/einsatzuhr'
import { surnameOf } from '../lib/personnel'
import { useIsPhone } from '../lib/useIsPhone'
import { PANEL_KEY } from '../lib/hotkeys'
import { useHoldEntry } from '../lib/useHoldEntry'
import { useRailLabels } from '../lib/useDevicePrefs'
import { useMapBearing } from '../lib/liveBearing'
import type { LiveValue } from '../lib/liveValue'
import { useLateText } from '../lib/useLateText'
import { HoldChargeRing, HoldTargets } from './HoldTargets'
import { useHeadFit } from '../lib/useHeadFit'
import { parseWeatherTime } from '../lib/weatherTime'
import { readsStrip, useReaderRef } from '../lib/laneVars'
import { rapportWords, type ShownRapport } from '../lib/nextRapport'

/* ── Weather helpers ───────────────────────────────────────────────────────────────────────────
 * The wind/condition maths, kept beside its only reader. It used to live in a `WindBadge`
 * component that nothing has rendered since the readout moved into this bar (and into the
 * phone's `.phone-wx` float); the file was deleted on 05.09. and these came with it. */

const cardinalIndex = (deg: number) => Math.round((((deg % 360) + 360) % 360) / 45) % 8

/** German cardinal for a FROM bearing, e.g. 225° → «aus SW». */
export function fromLabel(deg: number): string {
  const w = appConfig.copy.weather
  return `${w.from} ${w.cardinals[cardinalIndex(deg)]}`
}

/** Spelled-out German cardinal for a FROM bearing, e.g. 225° → «aus Südwest». */
export function fromLabelLong(deg: number): string {
  const w = appConfig.copy.weather
  return `${w.from} ${w.cardinalsLong[cardinalIndex(deg)]}`
}

/** CSS rotation (deg) for the wind arrow. The arrow's SVG points DOWN at rest (bearing 180°),
 *  and we want it pointing where the wind blows TOWARD = the FROM bearing + 180. toward − 180 =
 *  dir, so rotating by `dir` aims the arrow downwind on a north-up map. When the map is rotated
 *  to a bearing, a compass direction θ appears on screen at θ − bearing, so the arrow follows the
 *  map's rotation (like the compass needle) by subtracting it. */
export function windArrowRotation(dir: number, bearing = 0): number {
  return dir - bearing
}

interface Props {
  incident: Incident
  /** ISO incident start — drives the running Einsatzuhr next to the wall clock */
  startedAt?: string | null
  /** ISO end of the Einsatz (declared Einsatzende, else the server's closure). Present ⇒ the
   *  Einsatzdauer is FINAL and stops there instead of counting on from `now`. */
  endedAt?: string | null
  /** the time of the next Rapport (lib/nextRapport), beside the Einsatzuhr while the bar has room
   *  left for it; null: no time is set, or the Einsatz is closed */
  nextRapport?: ShownRapport | null
  recording: boolean
  recStartedAt: number | null
  journalOpen: boolean
  onToggleJournal: () => void
  /** count of open Wiedervorlagen — shown as a small badge on the Verlauf button */
  reminderCount?: number
  /** quick tap on "Eintrag" — open the composer. Omitted hides the button entirely: a
      session that may not write the Verlauf (an Einsatz-Link) must not be offered it. */
  onAddEntry?: () => void
  /** the hold was released over «Sprachnotiz» (or released without moving) — start the memo */
  onHoldStart?: () => void
  /** tap the recording button — stop + save the voice memo */
  onHoldEnd?: () => void
  /** the hold was released over «Foto» — straight to the camera (see useHoldEntry) */
  onHoldPhoto?: () => void
  /** replaces the static incident title/address (e.g. the incident switcher) */
  titleSlot?: React.ReactNode
  /** ONE undo/redo pair for the whole Einsatz — re-homed here from the old left Rail, and since
   *  08.09.2026 driving the one global timeline rather than whichever surface is showing.
   *  ⚠️ It is handed the EVENT, because the confirmation is anchored at the button that was
   *  pressed (lib/undoFlash): a step taken on another surface is otherwise invisible. */
  onUndo: (e: MouseEvent<HTMLButtonElement>) => void
  onRedo: (e: MouseEvent<HTMLButtonElement>) => void
  canUndo: boolean
  canRedo: boolean
  /** what ↶ would take back, in the operator's words («Kontakt Trupp 2») — the hold-tooltip reads
   *  it off `aria-label`, so naming the action here is all the promise needs. */
  undoLabel?: string | null
  redoLabel?: string | null
  /** viewers (read-only) get inspection but not the editing history controls */
  showHistory?: boolean
  /** phone-only surface controls folded into the bar: a primary view action (locate →
   *  centre on incident on the map; fit → fit-to-view on the plan). Null on desktop,
   *  where these live in the tool rail's view bar. */
  mapNav?: { action: { icon: string; label: string; onClick: () => void } } | null
  /** map weather reading, rendered as a readout next to "Eintrag" (replaces the floating
   *  corner badge). Null off the map / while loading. */
  weather?: WeatherData | null
  /** the last refresh failed: the readout says from when its reading is */
  weatherStale?: boolean
  /** a reading may still come: until then the bar holds its room, as the Karte home's does */
  weatherRoom?: boolean
  /** the count of open Wiedervorlagen came after the bar was on screen: it stands in the button's
   *  corner, where it moves nothing, instead of in the row */
  countLate?: boolean
  /** open the MeteoSwiss details for the incident location */
  onOpenWeather?: () => void
  /** where the Karte looks (IncidentWorkspace · camera) — the wind arrow follows the map rotation
   *  like the compass, and keeps the last bearing while no Karte is mounted */
  camera: LiveValue<MapCamera>
  /** app-wide Atemschutz alarm state — drives the conditional chip (only shown when a Trupp is
   *  fällig/überfällig, so it never crowds the bar in the normal case) */
  azAlarm?: AtemschutzAlarmState
  /** the chip's alarm already has its door on screen — the Trupps board's head badge, or a
   *  Meldeleiste row naming the same Trupp (AtemschutzAlarmMeldung · azChipRedundant, T1) */
  azChipHidden?: boolean
  /** Live GPS feed has gone silent — the vehicles on the map are frozen. */
  gpsStale?: boolean
  /** Age of the last successful GPS poll, for the chip's readout. */
  gpsAgeMs?: number | null
  /** jump to the Atemschutz surface (chip tap) — carries the urgent Trupp's id so the board
   *  can land ON the card the chip names, not merely near it */
  onOpenAtemschutz?: (truppId?: string) => void
  /** «Standort teilen» indicator, when THIS device is reporting its holder's position. It
   *  belongs in the bar rather than behind a menu: a device sharing somebody's location has to
   *  say so on the screen they are already looking at, and it is the only such control a
   *  link-scoped session gets (Einstellungen is hidden for those). */
  shareSlot?: React.ReactNode
}

/** Whole seconds since `since` (server ms), as `format` prints them – a leaf that ticks once a
 *  second while it is mounted, so the bar around it does not (perf sweep 26.11.2026). The
 *  deployment's clock (lib/serverClock), not the device's: the Atemschutz chip ticks off
 *  `contactAt`, which the alarm fold expresses in server time, and has to show the board's second. */
function SecondsSince({ since, format }: { since: number; format: (sec: number) => string }) {
  const [now, setNow] = useState(() => serverNow())
  useEffect(() => {
    const t = setInterval(() => setNow(serverNow()), 1000)
    return () => clearInterval(t)
  }, [])
  return <>{format(Math.round((now - since) / 1000))}</>
}

// Single-line top bar: incident identity + clock on the left, global journal +
// undo/redo on the right (the surface switch moved to the left NavRail). It holds no ticking
// state: the Einsatzuhr renders it once a minute, and the two second-clocks (the voice memo, the
// Atemschutz chip) are `SecondsSince` leaves. `memo`: it renders when a prop changes – its parent
// hands it steady handlers and slots (workspace/WorkspaceTopBar).
export const TopBar = memo(function TopBar({ incident, startedAt, endedAt, nextRapport = null, recording, recStartedAt, journalOpen, onToggleJournal, reminderCount = 0, onAddEntry, onHoldStart, onHoldEnd, onHoldPhoto, titleSlot, onUndo, onRedo, canUndo, canRedo, undoLabel, redoLabel, showHistory, mapNav, weather, weatherStale = false, weatherRoom = false, countLate = false, onOpenWeather, camera, azAlarm, azChipHidden = false, onOpenAtemschutz, gpsStale, gpsAgeMs, shareSlot }: Props) {
  useLateText()
  const hasWind = weather?.wind_dir_deg != null
  // ⚠️ The pair's word IS its promise. Both buttons are icon-only, so the app-wide hold-tooltip
  // reads exactly this off `aria-label` (lib/holdTooltip · labelOf) — and since ↶ now reaches
  // every surface, a bare «Rückgängig» would be the app declining to say what it is about to do
  // on a surface the operator is not even looking at. Falls back to the bare word when there is
  // nothing to take back, where the button is disabled anyway.
  const undoWord = undoLabel ? fillTemplate(appConfig.copy.undoNamed, { action: undoLabel }) : appConfig.copy.undo
  const redoWord = redoLabel ? fillTemplate(appConfig.copy.redoNamed, { action: redoLabel }) : appConfig.copy.redo

  // Einsatzuhr: the running Einsatzdauer, nothing else (lib/einsatzuhr, owner pick 13.11.2026) —
  // a read-out, not a control. It's the only clock in the bar (the OS status bar covers wall time,
  // the Einsatz card the Beginn).
  // ⚠️ Not on a PHONE (07.10.2026, UI sweep · owner pick B3 D): there it is the Einsatz pill's
  // second line, under the Stichwort (panels/IncidentSwitcher).
  const isPhone = useIsPhone()
  const E = appConfig.copy.einsatzuhr
  const clockText = useEinsatzuhr(startedAt, endedAt, isPhone)
  // «Beschriftung der Werkzeugleisten: Aus» takes the actions' WORDS too, not only the rails'
  // (Üben feedback, owner 27.11.2026): ↶ ↷ «Verlauf» «Eintrag» «Standort» stand as their glyphs
  // (`data-bare`, 10-journal · «bare»). The word is not rendered at all – the hold-tooltip names a
  // button only when it shows no text (lib/holdTooltip · labelOf) – and every button keeps it as
  // `aria-label` / `title`.
  const worded = useRailLabels() === 'short'

  // Verlauf (J) and Eintrag (E) wear their letter like the rails' tiles do (staging review
  // 06.11.2026, S6): the same `.rail-key` badge, in CSS only with a mouse and keyboard
  // (10-journal.css · .tb-key) – in the row after the word, or in the tile's corner when the bar
  // is bare, as a rail tile wears it. Not on a phone, whose bar is icons only. The tooltip names
  // the key either way.
  const keyHint = (k: string) => (!isPhone ? <span className="rail-key tb-key" aria-hidden>{k}</span> : null)
  const keyTitle = (label: string, key: string) => fillTemplate(appConfig.copy.journal.keyTitle, { label, key })

  // Eintrag gesture (shared with the mobile FAB so they behave identically). The hook runs
  // unconditionally — hooks can't be skipped — but with the button unrendered nothing ever
  // reaches these handlers, so the no-op fallbacks are only there to satisfy the signature.
  const noop = () => {}
  const { pressing, pressedSince, latched, anchor, pick, handlers } = useHoldEntry({
    recording,
    onTap: onAddEntry ?? noop,
    onHoldStart: onHoldStart ?? noop,
    onHoldStop: onHoldEnd ?? noop,
    onHoldPhoto,
  })

  // the bar's priority ladder (lib/useHeadFit): measured, one step at a time, until it fits
  const barRef = useRef<HTMLDivElement>(null)
  // the GPS caveat chip is shorter than the bar's 44px controls, so BAR_POP_OFFSET (which assumes
  // a control filling the bar) left its popover on the bar's edge: measure the bar instead
  // the chip stands under the Meldeleiste on a phone (15-mobile · --under-alert): it reads its height
  const [gpsRef, attachGps] = useReaderRef<HTMLButtonElement>(readsStrip)
  const underBar = () => {
    const bar = barRef.current?.getBoundingClientRect(), chip = gpsRef.current?.getBoundingClientRect()
    return bar && chip ? bar.bottom - chip.bottom + OVERLAY_GAP : BAR_POP_OFFSET
  }
  const rapport = nextRapport && rapportWords(nextRapport)
  useHeadFit(barRef, [
    incident.title, incident.address, clockText.length, rapport?.label ?? '', hasWind || weatherRoom, weatherStale, gpsStale ? 1 : 0,
    azAlarm?.urgent && !azChipHidden ? `${azAlarm.peak}:${azAlarm.urgent.reason}` : '', recording ? 1 : 0, reminderCount,
    worded ? 1 : 0,
  ].join('|'))

  // the Verlauf button's name: the word, plus what its number counts while Pendenzen are open
  const J = appConfig.copy.journal
  const journalDoor = reminderCount === 1 ? J.openCountDoorOne
    : reminderCount > 1 ? fillTemplate(J.openCountDoor, { n: reminderCount }) : J.open

  return (
    // `data-tiles`: a phone's actions are always tiles, glyph OVER word – the tablet's fold
    // (`fit-7`, lib/useHeadFit · 'action-words') worn from the start (10-journal · «the fold»).
    // An attribute, not a class: the ladder owns the bar's `fit-N` classes on the DOM.
    <div className="topbar" data-tiles={isPhone || undefined} data-bare={!worded || undefined} data-count-corner={countLate || undefined} ref={barRef}>
      {titleSlot ?? (
        <>
          <div className="ename">{incident.title}</div>
          <span className="eaddr">{incident.address}</span>
        </>
      )}
      {/* No fixed wall clock in the bar — the OS status bar (iPad navbar) already shows the time. */}
      {/* Einsatzuhr: the long-incident awareness anchor — the Einsatzdauer. Hourglass + digits, no
          label (round 2b, owner 13.11.2026: «the hourglass is understandable enough … less
          text»); a TAP says what it is, «Einsatzdauer · seit 14:02 Uhr», in the house popover
          (a time of day says «Uhr»: lib/format · timeOfDay, B2·43). */}
      {startedAt && !isPhone && (
        <Popover side="bottom" align="start" popupClassName="tb-gps-pop tb-uhr-pop" ariaLabel={E.label} zIndex={201} sideOffset={BAR_POP_OFFSET}
          trigger={
            <button type="button" className="stat tb-einsatzuhr" aria-label={`${E.label}: ${clockText}`} data-einsatzuhr="">
              <Icon id="hourglass" /><b>{clockText}</b>
            </button>
          }
        >
          <p className="tb-gps-hint">{fillTemplate(E.tap, { t: timeOfDay(formatTime(new Date(startedAt))) })}</p>
        </Popover>
      )}
      {/* The time of the next Rapport (owner picks 24.12.2026): the two-persons glyph and the
          bare «02:30» – a head stays wordless, like the Einsatzuhr and the save stamp (owner,
          sign-off 24.12.2026: no «Uhr» here); the tap and the card say «Uhr». A value only: a tap says what it is and where it comes from, and opens nothing else. It is the
          FIRST thing the bar's ladder folds (lib/useHeadFit · 'next-rapport'); the Einsatz card
          always has it in words. Passed, it stays in grey (18-audio · .tb-rapport). Not on a
          phone: there it rides the pill's clock line (panels/IncidentSwitcher). */}
      {nextRapport && rapport && !isPhone && (
        <Popover side="bottom" align="start" popupClassName="tb-gps-pop" ariaLabel={rapport.label} zIndex={201} sideOffset={BAR_POP_OFFSET}
          trigger={
            <button type="button" className="stat tb-einsatzuhr tb-rapport" aria-label={rapport.label} data-passed={nextRapport.passed || undefined}>
              <Icon id="people" /><b>{nextRapport.time}</b>
            </button>
          }
        >
          <p className="tb-gps-hint">{rapport.tap}<small className="tb-rapport-src">{rapport.source}</small></p>
        </Popover>
      )}

      {/* Journal + undo/redo, reachable from both surfaces. Do not open this comment with the
          word "global" — ESLint reads such a block as a globals declaration and then reports
          every word in it as an unused variable. */}
      <div className="tb-actions">
        {/* the messages put aside on this device – the way back to them (lib/meldungenFold) */}
        <MeldungenSign />
        {mapNav && (
          <button className="tb-act quiet" title={mapNav.action.label} aria-label={mapNav.action.label} onClick={mapNav.action.onClick}><Icon id={mapNav.action.icon} />{worded && <span>{mapNav.action.label}</span>}</button>
        )}
        {showHistory && (
          // ONE pair (hill climb r20, Opus 8): ↶ ↷ stand 4px apart inside the bar's 8px, so the bar
          // reads title → time → log → weather instead of two loose 52px slots (10-journal ·
          // .tb-history; a phone keeps its own spacing, 15-mobile)
          <span className="tb-history">
            {/* tb-act-history: a name the stylesheet can aim at. On a phone with an
                überfällig chip in the bar these two are what steps aside — see app.css. Positional
                selectors would have picked the wrong buttons, because the mapNav action ahead of
                them is a quiet .tb-act too and comes and goes with the surface.
                …each with its word (button sweep audit, owner pick 24a, 17.11.2026): a bare ↶ ↷
                beside «Verlauf» and «Eintrag» was the one wordless pair in a worded row. */}
            <button className="tb-act quiet tb-act-history" title={undoWord} aria-label={undoWord} disabled={!canUndo} onClick={onUndo}><Icon id="undo" />{worded && <span>{appConfig.copy.undo}</span>}</button>
            <button className="tb-act quiet tb-act-history tb-act-redo" title={redoWord} aria-label={redoWord} disabled={!canRedo} onClick={onRedo}><Icon id="redo" />{worded && <span>{appConfig.copy.redo}</span>}</button>
          </span>
        )}
        {/* ⚠️ `has-rem` tints the BUTTON, not just its corner. The count badge alone is 17px of amber
            hanging off a 44px icon — and on a phone the next thing in the bar is the Atemschutz
            chip, which is painted after it and simply covered it up. What «12 offen» has to do is
            be noticed from across a Schadenplatz, so the control it belongs to carries the colour
            and the number rides along (see .tb-act.has-rem). */}
        {/* bare, a hold names it and opens nothing (`data-holdname`, lib/holdTooltip) – its glyph
            alone does not say «Verlauf» to a touch user (owner, Üben feedback 27.11.2026) */}
        <button className={`tb-act ${journalOpen ? 'on' : ''} ${reminderCount > 0 ? 'has-rem' : ''}`} aria-expanded={journalOpen} onClick={onToggleJournal}
          aria-label={journalDoor} title={keyTitle(journalDoor, PANEL_KEY.journal)} data-holdname={!worded || undefined}>
          <Icon id="verlauf" />{worded && <span>{appConfig.copy.journal.open}</span>}{keyHint(PANEL_KEY.journal)}
          {/* «1 offen», the Pendenzen box's own words, in the row after «Verlauf» (owner pick UX
              journeys B2·35, 25.11.2026 – a bare «1» in the corner read as «not logged» on 7 walks).
              Folded to tiles (fit-7, a phone) or bare (words off) it is the bare number in the corner
              again: a tile has no row for a word (10-journal · .tb-rem-count). */}
          {reminderCount > 0 && (
            <span className="tb-rem-count">
              <span className="tb-rem-word">{fillTemplate(J.openCount, { n: reminderCount })}</span>
              <span className="tb-rem-n" aria-hidden="true">{reminderCount}</span>
            </span>
          )}
        </button>
        {onAddEntry && (
          <button
            className={`tb-act tb-act-add ${recording ? 'rec' : ''} ${latched ? 'cancelling' : ''}`}
            // held at its measured width while it is an ✕, so dropping the label cannot resize it
            style={latched && anchor ? { width: anchor.width } : undefined}
            // named like the FAB: the word may not be on it (`worded`), and the title is a hint
            aria-label={recording ? appConfig.copy.journal.recordStop : appConfig.copy.journal.add}
            title={recording ? appConfig.copy.journal.recordStop : keyTitle(appConfig.copy.journal.addHint, PANEL_KEY.composer)}
            data-hold-target="cancel"
            {...handlers}
          >
            {/* below: this button lives in the TOP bar, so the targets open downward */}
            {latched && <HoldTargets placement="below" anchor={anchor} onPick={pick} />}
            {recording
              ? <><span className="tb-stop" /><span className="tb-act-label">{recStartedAt ? <SecondsSince since={recStartedAt} format={(sec) => fmtMMSS(Math.max(0, sec))} /> : fmtMMSS(0)}</span></>
              : <>
                {/* the charge ring rings the glyph — anchored at the right edge it sat ON the
                    label's last letters and read as clutter over the word it was charging */}
                <span className="tb-act-ic">
                  {/* inline path, not a sprite <use> — same defence as FabEntry (29.08.): the
                      field-logging glyph must never render as an empty button when a sprite
                      fails to resolve across remounts. The journal glyph, not «+» (29.09.2026,
                      sweep K2): the rail's «+ Symbol» stands right beside it. */}
                  <EntryGlyph />
                  {pressing && pressedSince != null && <HoldChargeRing since={pressedSince} />}
                </span>
                {worded && <span className="tb-act-label">{appConfig.copy.journal.add}</span>}
                {keyHint(PANEL_KEY.composer)}
              </>}
          </button>
        )}
        {/* wrapped in a stable class so the phone rule can lift it out of the bar — see
            .tb-share in app.css. The bar's four 44px actions do not fit a 390px screen. */}
        {shareSlot && <span className="tb-share" ref={readsStrip}>{shareSlot}</span>}
        {(hasWind || (weatherRoom && !isPhone)) && <WeatherBadge weather={weather ?? null} stale={weatherStale} onOpenMeteo={onOpenWeather} camera={camera} />}
        {/* GPS feed chip. The Fahrzeuge deliberately stay on the map when the feed dies —
            letting them disappear would read as «abgerückt» rather than as «Feed weg». That
            is exactly why the freeze needs a visible caveat: without one, hours-old positions
            look every bit as binding as a position one minute old. */}
        {/* ⚠️ A BUTTON, and a tap opens its sentence (S6, 20.10.2026, owner: tap-to-open). It was a
            span whose explanation lived in `title=`, which neither a tablet nor the hold-tooltip
            ever shows. The popover is the house one (lib/overlays · Popover): non-modal, so the
            map stays live under it and a press elsewhere closes it. */}
        {gpsStale && (
          // in the bar it hangs 8px under the BAR, measured (`underBar`); on a phone the chip
          // floats under the bar on its own, so the popover hangs the plain 8px under the chip
          <Popover side="bottom" align="start" popupClassName="tb-gps-pop" ariaLabel={appConfig.copy.topBar.gpsFrozen} zIndex={201}
            sideOffset={isPhone ? undefined : underBar}
            trigger={
              <button type="button" className="tb-gps" ref={attachGps}>
                {/* the app's own position glyph — a speedometer (`gauge`) named nothing about a
                    silent position feed. The amber pill carries the caveat; the icon says WHAT. */}
                <Icon id="locate" />
                <span>{appConfig.copy.topBar.gpsFrozen}</span>
                {gpsAgeMs != null && (
                  <span className="tb-gps-age">{Math.round(gpsAgeMs / 60_000)} min</span>
                )}
              </button>
            }
          >
            <p className="tb-gps-hint">{appConfig.copy.topBar.gpsFrozenHint}</p>
          </Popover>
        )}
        {/* Atemschutz chip — last on a tablet, whose bar grows to the right, and first of the actions on
            a phone, whose bar ends there (15-mobile · .tb-az): either way it shifts no other control.
            AMBER from «Kontakt fällig» on (the quiet lead used to stay board-only, so the first
            the top bar said anything was the red alarm), RED once a Trupp is überfällig or at
            its Alarmdruck. Taps through to the Atemschutz surface. */}
        {/* …and not while its alarm already has a door on screen (29.09.2026, T1): two red
            controls with two numbers for one emergency read as two emergencies */}
        {azAlarm && azAlarm.peak >= 1 && azAlarm.urgent && !azChipHidden && (() => {
          // ⚠️ TWO reasons this chip can be red, and it has to say which. Out of contact ticks a
          // clock; at or below the Alarmdruck it shows the bar. A chip that showed a contact
          // clock for a Trupp whose air is gone would name the wrong emergency.
          const u = azAlarm.urgent
          const crit = azAlarm.peak >= 2
          const lowPressure = u.reason === 'pressure'
          // …and the Atemschutznotfall (F1, 08.10.2026): the chip says «Notfall» and ticks the
          // Notfall clock — `contactAt` is the trigger's moment for this reason (peakAtemschutzAlarm)
          const notfall = u.reason === 'notfall'
          const what = notfall ? appConfig.copy.atemschutz.notfall.title
            : lowPressure
            ? fillTemplate(appConfig.copy.atemschutz.alarmNote, { bar: String(u.bar ?? '') })
            : crit ? appConfig.copy.atemschutz.clockOverdue : appConfig.copy.atemschutz.clockWarn
          return (
            <button
              className={`tb-az ${crit ? 'crit' : 'warn'}${u.reason === 'contact' ? ' contact' : ''}`}
              // the chip names ONE Trupp, so the tap lands on that Trupp's card
              onClick={() => onOpenAtemschutz?.(u.id)}
              title={appConfig.copy.atemschutz.chipHint}
              aria-label={`${appConfig.copy.modes.atemschutz}: ${what} — ${u.name}`}
            >
              {/* the Manometer for the Alarmdruck (26.09.2026): the droplet it wore said water */}
              <Icon id={notfall ? 'warn' : lowPressure ? 'manometer' : 'gauge'} />
              {/* a phone has room for the surname, over the time: who to call, and for how long */}
              <span className="tb-az-txt">
              <span className="tb-az-name">{isPhone ? surnameOf(u.name) : notfall ? `${appConfig.copy.atemschutz.notfall.title} · ${u.name}` : u.name}</span>
              {/* the clock ticks in its own leaf — the alarm state object stays reference-stable
                  between tier/Trupp transitions (App must not re-render per second), and the bar
                  does not either. A pressure alarm has no clock to tick: it shows the number. */}
              <span className="tb-az-clock">
                {lowPressure ? `${u.bar} bar` : <SecondsSince since={u.contactAt} format={fmtClock} />}
              </span>
              </span>
            </button>
          )
        })()}
      </div>
    </div>
  )
})

/** The tappable wind/weather readout + its detail popover. Lives in the TopBar on
 *  desktop/tablet; on phones App floats it in the top-right .phone-wx read-out
 *  instead (the bar is too narrow — it clipped at the screen edge).
 *  `weather` null = the reading is still on its way: the chip's room is held, empty, for a bar with
 *  something standing after it (the Karte home's sign for this device and its running-Einsatz chip). */
export function WeatherBadge({ weather, onOpenMeteo, camera, floating = false, covered = false, stale = false }: { weather: WeatherData | null; onOpenMeteo?: () => void
  /** the host's Karte camera (lib/liveBearing · useMapBearing) – the arrow turns with the map */
  camera: LiveValue<MapCamera>
  /** the phone's .phone-wx: the chip IS the visible control (no cluster around it since hill
   *  climb r6), so the popover hangs Popover's own 8px under the chip. In the bar (default) it
   *  hangs BAR_POP_OFFSET under the chip, 8px under the bar's edge. */
  floating?: boolean
  /** something lies over the chip (the Karte's «Offline»): its room stays, its open details close */
  covered?: boolean
  /** the reading could not be refreshed: its time stands in place of sky and temperature, so an old
   *  wind arrow never passes for the present one. Without a time it is not shown at all. */
  stale?: boolean }) {
  const [open, setOpen] = useState(false)
  if (covered && open) setOpen(false)
  const cond = condition(weather?.weather_code ?? null)
  // turns with the finger while the Karte is being rotated, not only once it is let go
  const liveBearing = useMapBearing(camera)
  const observedAt = stale ? parseWeatherTime(weather?.observed_at) : null
  const stamp = observedAt && fillTemplate(appConfig.copy.checklists.manualUpdated, { date: fmtWhen(observedAt.toISOString(), { todayShort: true }) })
  // In the bar the chips after this one may not move when a fresh reading replaces a stamped one:
  // the wider stamp keeps its room under the sky and temperature.
  const [heldStamp, setHeldStamp] = useState<string | null>(null)
  if (!floating && stamp && stamp !== heldStamp) setHeldStamp(stamp)
  // no reading, or one without a wind direction: the chip shows nothing and keeps its room
  if (weather?.wind_dir_deg == null || (stale && !stamp)) {
    return (
      <div className="tb-weather-wrap" aria-hidden>
        <span className="tb-weather waiting"><span className="tb-weather-cond"><Icon id="wx-cloud" /></span>
          <b className="tb-weather-temp">0°</b><span className="tb-wind-arr" /><b><span className="tb-weather-num">0</span> km/h</b></span>
      </div>
    )
  }
  const now = <>
    {cond && <span className="tb-weather-cond" aria-hidden><Icon id={cond.icon} /></span>}
    {weather.temp_c != null && <b className="tb-weather-temp">{Math.round(weather.temp_c)}°</b>}
  </>
  return (
    <div className="tb-weather-wrap">
      <Popover
        popupClassName="tb-weather-pop"
        open={open}
        onOpenChange={setOpen}
        ariaLabel={appConfig.copy.weather.details}
        side="bottom"
        align="end"
        sideOffset={floating ? undefined : BAR_POP_OFFSET}
        zIndex={201}
        trigger={
          <button className="tb-weather"
            title={`${cond ? `${cond.label} · ` : ''}${fillTemplate(appConfig.copy.weather.windTitle, { dir: fromLabel(weather.wind_dir_deg), deg: Math.round(weather.wind_dir_deg) })}${appConfig.copy.weather.detailsHint}`}
            aria-label={stamp ? `${appConfig.copy.weather.label} · ${stamp}` : appConfig.copy.weather.label}>
            {stamp && <b className="tb-weather-stamp">{stamp}</b>}
            {!stamp && (heldStamp
              ? <span className="tb-weather-held"><b className="tb-weather-stamp" aria-hidden>{heldStamp}</b><span className="tb-weather-now">{now}</span></span>
              : now)}
            {/* arrow points DOWNWIND (where the wind/smoke is going); follows the map rotation */}
            <span className="tb-wind-arr" style={{ transform: `rotate(${windArrowRotation(weather.wind_dir_deg, liveBearing)}deg)` }} aria-hidden>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3 L12 21" /><path d="M6 15 L12 21 L18 15" /></svg>
            </span>
            {weather.wind_speed_kmh != null && <b><span className="tb-weather-num">{Math.round(weather.wind_speed_kmh)}</span> km/h</b>}
          </button>
        }
      >
        <WeatherDetails weather={weather} cond={cond} onOpenMeteo={onOpenMeteo} />
      </Popover>
    </div>
  )
}

// Tap-to-open weather detail popover: spells the wind direction out, surfaces the params we
// already fetch but don't fit in the bar (gusts, precip, station, reading time), and is the
// ONLY place the external MeteoSchweiz radar link lives.
// Content of the weather detail popover (the <Popover> primitive supplies the anchored,
// portalled, dismissible shell): spells the wind direction out, surfaces the params we already
// fetch but don't fit in the bar (gusts, precip, station, reading time), and is the ONLY place
// the external MeteoSchweiz radar link lives.
function WeatherDetails({ weather, cond, onOpenMeteo }: {
  weather: WeatherData
  cond: { icon: string; label: string } | null
  onOpenMeteo?: () => void
}) {
  const dir = weather.wind_dir_deg
  // through lib/weatherTime: an Open-Meteo stamp has no zone and is UTC, not device-local
  const observedAt = parseWeatherTime(weather.observed_at)
  const observed = observedAt ? formatTime(observedAt) : null
  const w = appConfig.copy.weather
  return (
    <>
        <div className="wx-pop-head">
          {cond && <span className="wx-pop-cond" aria-hidden><Icon id={cond.icon} /></span>}
          <div className="wx-pop-head-t">
            <b>{cond?.label ?? w.label}</b>
            {weather.temp_c != null && <span>{Math.round(weather.temp_c)} °C</span>}
          </div>
        </div>
        <dl className="wx-pop-rows">
          {dir != null && (
            <div className="wx-pop-row"><dt>{w.windDir}</dt><dd>{fromLabelLong(dir)} · {Math.round(dir)}°</dd></div>
          )}
          {weather.wind_speed_kmh != null && (
            <div className="wx-pop-row"><dt>{w.windSpeed}</dt><dd>{Math.round(weather.wind_speed_kmh)} km/h</dd></div>
          )}
          {weather.wind_gust_kmh != null && (
            <div className="wx-pop-row"><dt>{w.gust}</dt><dd>{Math.round(weather.wind_gust_kmh)} km/h</dd></div>
          )}
          {weather.precip_mm != null && (
            <div className="wx-pop-row"><dt>{w.precip}</dt><dd>{weather.precip_mm} mm/h</dd></div>
          )}
          {weather.station && (
            <div className="wx-pop-row"><dt>{w.station}</dt><dd>{weather.station}</dd></div>
          )}
          {(observed || weather.source) && (
            <div className="wx-pop-row"><dt>{w.source}</dt><dd>{[weather.source, observed].filter(Boolean).join(' · ')}</dd></div>
          )}
        </dl>
        {onOpenMeteo && (
          <PopoverClose className="wx-pop-link" onClick={onOpenMeteo}>
            <Icon id="eye" /><span>{w.meteoRadar}</span>
          </PopoverClose>
        )}
    </>
  )
}
