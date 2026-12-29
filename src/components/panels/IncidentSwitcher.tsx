import { openOfflineScreen } from '../../lib/openOfflineScreen'
import { CrewCount } from '../../crew/lazy'
import type { StationAlarm } from '../../crew/ring'
import { getDeploymentConfig } from '../../lib/deploymentConfig'
import { memo, Suspense, useEffect, useRef, useState } from 'react'
import { useLayer } from '../../lib/overlays/layer'
import { appMenuSlide } from '../../lib/overlays/menuSlide'
import { Icon } from '../../lib/icons'
import { einsatzHeadName, fillTemplate, fmtSpanShort, fmtWhen, formatTime } from '../../lib/format'
import { appConfig } from '../../config/appConfig'
import { toast } from '../../lib/ui'
import { SyncGlyph } from '../SyncGlyph'
import { useOnline } from '../../lib/useOnline'
import { offlineAge } from '../../lib/offlineFacts'
import { closeTimeOf, type IncidentMeta, type SyncStatus } from '../../lib/incidents'
import type { ReactivateResult } from '../../types'
import { useIsPhone } from '../../lib/useIsPhone'
import { useEinsatzuhr } from '../../lib/einsatzuhr'
import { useLate } from '../../lib/useLate'
import { useLateText } from '../../lib/useLateText'
import { useLocalDay } from '../../lib/localDay'
import { useAlarmMessage } from '../../lib/useAlarmMessage'
import { AppMenuRows, type AppMenuAlarms, type FoldedMenuRow } from './AppMenuRows'
import { pillDot } from '../../lib/foreignAlarm'
import { runningOthers } from '../../lib/switcherLists'
import type { ViewOnlyReason } from '../../workspace/access'
import { rapportWords, type ShownRapport } from '../../lib/nextRapport'

/** how long «pending» may last before the head says so (IncidentSwitcher · pendingLate) */
const PENDING_GRACE_MS = 10_000

// HH:MM for the positive "gespeichert" trust signal next to the sync badge.
function fmtClock(ms: number): string {
  try {
    return formatTime(new Date(ms))
  } catch {
    return ''
  }
}

// (the SyncGlyph — the shared activity and completion vocabulary — now lives
// in ../SyncGlyph, shared with the Offline-Bereitschaft load and the Anwesenheit reload)

/** The Einsatz's Alarmmeldung in its menu card, as sent (lib/useAlarmMessage): mounted while the
 *  menu is open, so it reads the text then. Nothing when the alarm carried no words of its own. */
function CardAlarmMessage({ id, updatedAt }: { id: string; updatedAt: string }) {
  const msg = useAlarmMessage(id, updatedAt)
  if (!msg) return null
  return (
    <div className="ip-card-alarm" data-card-alarm="">
      <span className="ip-card-alarm-head">{appConfig.copy.intake.alarmMessage}</span>
      <p className="ip-card-alarm-text ui-selectable">{msg}</p>
    </div>
  )
}

/** The Einsatz card's ⚠ «Stationsdaten vom …» + «Für den Abgleich voraussichtlich neu anmelden.»
 *  (lib/offlineFacts · offlineAge); nothing when neither is known. */
function CardOfflineAge({ now }: { now: number }) {
  const lines = Object.values(offlineAge(now, 0)).filter((l): l is string => l != null)
  return lines.length ? <CardWarning lines={lines} /> : null
}

/** A ⚠ in the Einsatz card about how old what it shows is: the first fact in bold, the rest under it. */
function CardWarning({ lines: [head, ...rest] }: { lines: string[] }) {
  return (
    <p className="ip-card-age" role="status">
      <Icon id="warn" />
      <span><strong>{head}</strong>{rest.map((l) => <small key={l}>{l}</small>)}</span>
    </p>
  )
}

// --- TopBar switcher ----------------------------------------------------------------
/** The Einsatz pill in the top bar and its Einsatz-Menü. `memo`: the bar hands it steady
 *  handlers (workspace/WorkspaceTopBar), so a workspace commit renders it only when it shows
 *  something new. */
export const IncidentSwitcher = memo(function IncidentSwitcher({
  active, incidents, isEditor, syncStatus, lastSyncedAt, lageFrom = null, user, startedAt, endedAt, onSettings, onSwitch, onHistory, onObjectVisits, onInventory, onRing, onKarte, onDivera, onEditMeta, onArchive, onShare, archiveOpenCount = 0, onHelp, onInstall, onSyncNow, onLogout, onLogin, onPresent, alarms, folded, navKey, sheetOpen = false, syncDetail,
  onBackFromArchive, onReactivate, viewOnly = null, nextRapport = null, reviewPending = false,
}: {
  active: IncidentMeta | null
  incidents: IncidentMeta[]
  isEditor: boolean
  syncStatus: SyncStatus
  syncDetail?: string
  /** The operator must compare possible duplicates before the first send. */
  reviewPending?: boolean
  lastSyncedAt: number | null
  /** the reads of this Einsatz keep failing: when its Lage last came from the server (saveStatus) */
  lageFrom?: number | null
  user: { display_name: string; color: string | null; role: string }
  /** the Einsatzuhr's start and (for a closed Einsatz) end — the SAME two the top bar's clock gets.
   *  On a phone the clock is the pill's second line (see `twoLine` below). */
  startedAt?: string | null
  endedAt?: string | null
  /** open «Dieses Gerät» (SettingsSheet: Alarm, offline, device prefs); omitted hides the row */
  onSettings?: () => void
  onSwitch: (i: IncidentMeta) => void
  /** «Alle Einsätze» — absent for an Einsatz-Link session, which may only ever see its own */
  onHistory?: () => void
  /** Objektbesuche — set only where the station switched the module on and this is no link session */
  onObjectVisits?: () => void
  /** «Geräte» (App · overlay) — absent for a link session */
  onInventory?: () => void
  /** «Mannschaft alarmieren»; with an alarm, who comes to it */
  onRing?: (alarm?: StationAlarm) => void
  /** «Einsatz verlassen» — to «Karte & Objekte», this Einsatz running on behind it (App ·
   *  enterKarte). Absent for an Einsatz-Link session. */
  onKarte?: () => void
  onDivera: () => void
  /** Einsatzrapport (PDF / Drucken) — absent for an Einsatz-Link session, which may not
   *  generate documents or reach the station printer */
  /** correct the dispatch facts (address, category, Stichwort) — omitted for a viewer */
  onEditMeta?: () => void
  /** «Einsatz abschliessen» for the ACTIVE incident — the SAME confirm the Rapport runs
   *  (IncidentWorkspace · confirmAndComplete); absent for viewers / read-only views / an
   *  already-closed incident */
  onArchive?: () => void
  /** «Teilen» — opens the share sheet (`ShareIncidentSheet`) for the ACTIVE incident, on the
   *  read-only tab; the sheet's tabs are what picks between the two links (03.09.). Since 06.09.
   *  this row is THE door on every width — the bar's own Teilen button is gone. Omitted for
   *  viewers, read-only views and a link session, which may not mint one. */
  onShare?: () => void
  /** how many Mindestangaben are still open, shown as a badge on that row. The check used to
   *  happen only after the press, and only on the other door — see confirmAndComplete. */
  archiveOpenCount?: number
  onHelp: () => void
  /** open the "Als App installieren" guide — App passes it only in a plain browser tab */
  onInstall?: () => void
  /** push edits queued while offline (also auto-fires on reconnect) */
  /** awaited so the button can spin for the round trip and report the outcome */
  onSyncNow: () => void | Promise<void>
  /** End the login on this device. ⚠️ Absent for an Einsatz-Link session (02.09.): a link owns
   *  no login here to end — leaving it is closing the page — and the row used to sign the
   *  device's own account out with it. */
  onLogout?: () => void
  /** «Anmelden» for a view-link guest whose browser holds no login (C8, 17.11.2026) – to the bare
   *  site's sign-in. Never together with `onLogout`. */
  onLogin?: () => void
  /** «Präsentieren» – the card's fourth act, beside «Teilen» (F15, 17.11.2026): starts the
   *  presentation at once (owner pick 29) and closes the menu; editors only (`canShareLink`) –
   *  the one door to it since «Einsatz teilen» lost its card (owner, 18.11.2026) */
  onPresent?: () => void
  /** the alarms waiting to be opened – listed here as on home, a row's tap takes it (AppMenuRows) */
  alarms?: AppMenuAlarms
  /** this Einsatz's hidden «Alarm aktualisiert» (F7, 17.11.2026): a quiet row in the menu's
   *  «Einsätze» group (AppMenuRows · FoldedRow) */
  folded?: FoldedMenuRow[]
  /** changes whenever the app navigates to another surface — closes a menu that was left
   *  open under a sheet (e.g. Rapport → Anwesenheit must not land back in the menu) */
  navKey?: string
  /** A child sheet launched from this menu is visible. The menu stays logically open but is
   *  suspended — unrendered, so its higher z-index cannot overlap the child — on every form
   *  factor. Cancelling the sheet therefore reveals the exact parent state; the rows that
   *  NAVIGATE close the menu deliberately instead (see `navKey`). */
  sheetOpen?: boolean
  /** the ACTIVE Einsatz is closed and open read-only: leave the view — back to the Einsatz that
   *  was open before / «Alle Einsätze». Omitted in a link session. */
  onBackFromArchive?: () => void
  /** editors only: re-open the closed Einsatz (its own confirm lives upstream) */
  onReactivate?: () => Promise<ReactivateResult>
  /** this session writes nothing on the surface on screen, and why (workspace/access ·
   *  viewOnlyReason) — «Nur ansehen» takes the ✓'s place */
  viewOnly?: ViewOnlyReason | null
  /** the time of the next Rapport (lib/nextRapport): the card's pill «Nächster Rapport 02:30 Uhr»,
   *  and on a phone the glyph and the time on the pill's clock line while the bar has room */
  nextRapport?: ShownRapport | null
}) {
  useLateText()
  const cp = appConfig.copy.incidentSwitcher
  // «Jetzt synchronisieren» reports what it did on the button itself: Shell trail runs for the
  // round trip, then gives way to a tick. Success needs no words — a toast for «alles
  // synchronisiert» was a sentence to read for the most boring outcome there is. A failed
  // sync still gets a toast. The Offline chip covers a link lost during the round trip.
  const [syncPhase, setSyncPhase] = useState<'idle' | 'busy' | 'done'>('idle')
  // offline the button is not drawn at all (see `syncButton`), and a saved Einsatz shows «Offline» (`shown`)
  const online = useOnline()
  const doneTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (doneTimer.current) clearTimeout(doneTimer.current) }, [])
  const runSyncNow = async () => {
    if (syncPhase === 'busy') return
    if (doneTimer.current) clearTimeout(doneTimer.current)
    setSyncPhase('busy')
    // a round trip on a fast connection can finish in ~50 ms; without a floor the ring would
    // flick past too quickly to read as anything, and the tick would look like a glitch
    const floor = new Promise((r) => setTimeout(r, 420))
    try {
      await Promise.all([onSyncNow(), floor])
      if (!navigator.onLine) { setSyncPhase('idle'); toast(cp.syncOfflineToast, { icon: 'warn', tone: 'warn', passiveConnectivity: true }); return }
      setSyncPhase('done')
      // 2.5s, not the ~1.5s that feels right when you already know it is coming: the tick is
      // the only confirmation there is now, and someone who taps and then looks up must still
      // find it there. It costs nothing to leave it — the button stays usable throughout.
      doneTimer.current = setTimeout(() => setSyncPhase('idle'), 2500)
    } catch {
      setSyncPhase('idle')
      toast(cp.syncErrorToast, { icon: 'warn', tone: 'fail', passiveConnectivity: true })
    }
  }
  const badgeTitle: Record<Exclude<SyncStatus, 'synced'>, string> = {
    pending: cp.badgePending, offline: cp.badgeOffline, error: cp.badgeError, storage: cp.badgeStorage,
  }
  const [open, setOpen] = useState(false)
  // ⚠️ PHONE: «where over the clock» (07.10.2026, UI sweep · owner pick B3 D). The pill carried a
  // doc glyph and nothing else — the Stichwort was hidden as a useless «C…» — while the bar spent
  // a second control on the Einsatzuhr beside it. Now the pill IS both: the street (owner: «the
  // address is more important than the type»; see below) with an ellipsis, over the Einsatzuhr
  // (the hourglass); the bar's own clock goes (TopBar). The Einsatzdauer and nothing else since
  // 13.11.2026 (lib/einsatzuhr), as on the tablet's bar.
  // 18.11.2026 (round #7, owner: «Clean up header main title to just address»): the title is the
  // street + number alone, else the Einsatz's title (lib/format · einsatzHeadName) – on a phone and
  // a tablet, open and closed; the name stays the menu card's head and the button's name. It was
  // «Stichwort · street» since 12.11., and a squeezed Stichwort left «· Allschwilerstrasse 10…».
  const isPhone = useIsPhone()
  const uhr = useEinsatzuhr(startedAt, endedAt, !isPhone)
  const U = appConfig.copy.einsatzuhr
  const twoLine = isPhone && !!active
  const rapport = active && nextRapport ? { ...nextRapport, ...rapportWords(nextRapport) } : null
  const headName = active ? einsatzHeadName(active.title, active.address) : cp.noIncident
  // the card's Einsatzbeginn/-dauer pill (phones hide the TopBar clocks, so the times live here)
  // — tick while open so the Dauer stays current
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!open) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [open])
  const ref = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  // The way out is every layer's (lib/overlays/layer · useLayer, 17.11.2026): a tap beside the
  // menu ONLY closes it – on the Lage that tap used to go on to the map and place the armed
  // tool's symbol or select one; Escape closes it alone (capture + stop, the workspace's own
  // Escape never peels the map's next layer with the same press) and focus goes back to the pill;
  // the native back closes it. A sheet opened FROM this menu suspends it (`sheetOpen`) rather than
  // closing it, so cancelling that sheet reveals the menu exactly as it was.
  useLayer({ open, onClose: () => setOpen(false), inside: [ref], returnFocus: triggerRef, suspended: sheetOpen })
  // A sheet action that NAVIGATES (Rapport → Anwesenheit/Mittel/Verlauf) must not
  // leave the menu sitting on the new surface — any surface change closes it
  useEffect(() => { setOpen(false) }, [navKey])

  // What the head and the card SHOW. The engine says `offline` only when a save fails, so a device
  // that lost the link with nothing to send stayed «✓ Gespeichert» while the other devices' work
  // stopped arriving (sweep 03.12.2026). The network state (useOnline) turns that `synced` into
  // «Offline»; every other engine status – unsent edits above all – shows as it is. `data-sync`
  // and the pending grace keep the engine's own status. Its words are «Offline» alone, never
  // «… auf diesem Gerät gespeichert»: nothing waits to be sent, and the title keeps the last sync.
  // Child writes wait behind a held create. Only the network can tell us whether
  // this device is offline then. A storage or delivery error still takes priority.
  const held = reviewPending && syncStatus !== 'storage' && syncStatus !== 'error'
  const netOffline = syncStatus === 'synced' && !online && !held
  const shown = held ? (online ? 'pending' : 'offline') : netOffline ? 'offline' : syncStatus
  // Sync state surfaced two ways: a FIXED-WIDTH coloured mark in the header (so the constant
  // saving↔saved flip never shifts the title/chevron — no inline time/label), and the full
  // text + save time in the dropdown the user taps open (hover tooltips don't fire on a tablet).
  const syncedText = lastSyncedAt != null ? fillTemplate(cp.savedAt, { t: fmtClock(lastSyncedAt) }) : cp.saved
  const savedText = held && online ? appConfig.copy.duplicateReview.status
    : netOffline ? `${cp.offlineShort} · ${syncedText}`
      : shown === 'synced' ? syncedText
        : syncDetail ?? badgeTitle[shown]
  // The CARD's pill says «Gespeichert» without the time (27.09.2026, slim sweep · decision D1):
  // one wording for one fact, the same the Trupps head shows; the time stays in the title (it
  // was «Gespeichert um 23:16»). The other states keep their words — they are warnings.
  const savedPill = netOffline ? cp.offlineShort : shown === 'synced' ? cp.saved : savedText
  // «Speicher voll» wears its own glyph (lib/icons · #storage, S1): on a phone the chip is its
  // glyph alone, and the ⚠ it shared with «Sync-Fehler» made the worse state read as the milder.
  // Not yet synced is a cloud in the quiet ink (M2, owner's pick A, 13.11.2026: amber is the open
  // count's alone), Offline the same cloud struck through (round 2b: a plain cloud reads «online»).
  // The ✓ is the CARD's alone (round 2b, owner's pick «Only show problems»): the head shows no mark
  // while all is saved – see `headMark`.
  const statusMark = shown === 'synced'
    ? <Icon id="check" />
    : shown === 'storage'
      ? <Icon id="storage" />
      : shown === 'error'
        ? <Icon id="warn" />
        : <Icon id={shown === 'offline' ? 'cloud-off' : 'wx-cloud'} />
  // «Nicht synchronisiert» in the head only once it outlasts a normal save (the 3 s debounce + the
  // round trip): every edit is «pending» for a moment, and with the ✓ gone that flicker would be
  // the head's only movement
  const pendingLate = useLate(syncStatus === 'pending', PENDING_GRACE_MS)
  const exerciseBadge = <span className="ip-badge ip-badge-exercise">{appConfig.copy.exerciseBadge}</span>
  // ── a CLOSED Einsatz ── the bar says «🔒 Abgeschlossen» in the pill's word slot (`stateWord`), so a
  // sync WARNING in the slot beside the name never takes it away. The card says when, at the CURRENT
  // close (`closeTimeOf`, not the declared Einsatzende), and its exits «Wieder öffnen» / «Zurück»
  // stand open where a running Einsatz has its acts. A session that may not reopen reads «Nur ansehen».
  const C = appConfig.copy.archived
  const closed = !!active?.is_archived
  const closedAt = active ? closeTimeOf(active) : null
  // The time is the bare clock only on its own day; at midnight it gains its date. The switcher does
  // not render with the workspace (memo), so it wakes itself then.
  useLocalDay(!!closedAt || lageFrom != null)
  const closedWord = closedAt ? fillTemplate(C.closedAt, { t: fmtWhen(closedAt, { todayShort: true }) }) : C.title
  // «Wieder öffnen» runs while the card stays up and says so (#6) — the confirm is upstream
  const [reopening, setReopening] = useState(false)
  // ⚠️ a successful reopen flips this very card live (the exits go with `closed`), and the
  // promise settles a tick later — no state write after an unmount
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const reopen = () => {
    if (!onReactivate || reopening) return
    setReopening(true)
    void onReactivate()
      .then((r) => { if (r === 'ok' && alive.current) setOpen(false) })
      // a failure is said by the caller's own toast; a cancelled confirm leaves the card as it was.
      // Caught: an offline list refresh upstream may reject after the reopen went through.
      .catch(() => {})
      .finally(() => { if (alive.current) setReopening(false) })
  }
  // ── «Nur ansehen» (13.11.2026, owner pick M6 A) ── a session that writes nothing here says so
  // in the ✓'s slot (a viewer saw the green ✓ for work it cannot do); the reason (Betrachter ·
  // Einsatzleitung · Einsatz-Link) is the card's pill. Neutral, not amber: it is not a problem.
  // Never beside the closed lock (viewOnlyReason is null then) and never over a sync warning. On
  // a phone it rides the clock line — in the title row it cut the Einsatz name.
  const viewOnlyText = viewOnly ? `${cp.viewOnly} · ${cp.viewOnlyWhy[viewOnly]}` : undefined
  const viewOnlyMark = active && viewOnly && shown === 'synced' && (
    <span className="ip-offline-chip ip-viewonly-chip" title={viewOnlyText}>
      <Icon id="eye" /><span className="ip-chip-word">{cp.viewOnly}</span>
    </span>
  )
  // «Offline» stands under the Einsatz's name whenever the connection is gone, whatever the sync says:
  // a sync warning has its own slot beside the name. The bar turns amber with it (04-topbar ·
  // [data-offline] on the pill)
  const offline = !online || shown === 'offline'
  const offlineText = shown === 'offline' ? savedText : `${cp.offlineShort} · ${syncedText}`
  const offlineMark = active && offline && (
    <span className="ip-offline-chip ip-sync-word" title={offlineText} aria-label={offlineText}>
      <Icon id="cloud-off" />{cp.offlineShort}
    </span>
  )
  // The reads find no server although the device has a network (lib/staleRead): the Lage on screen is
  // old, and the head says from when. Offline has its own word.
  const lageAt = lageFrom != null ? fmtWhen(new Date(lageFrom).toISOString(), { todayShort: true }) : null
  const lageTime = offline ? null : lageAt
  const lageWord = active && lageTime ? fillTemplate(cp.lageShort, { time: lageTime }) : ''
  // THE word under the Einsatz's name, one at a time: «Offline» (`offlineMark`) over an old Lage over
  // «Abgeschlossen» – what makes the picture unreliable goes before what is only a state
  const stateWord = active && lageTime ? (
    <span className="ip-state-word ip-lage-word" title={fillTemplate(cp.lageStale, { time: lageTime })}>
      <Icon id="warn" /><span>{lageWord}</span>
    </span>
  ) : closed && (
    <span className="ip-state-word" title={closedWord} aria-label={closedWord}>
      <Icon id="lock" /><span>{C.closedShort}</span>
    </span>
  )
  // ── the SHUT pill's dot at its chevron, a reason to open the list:
  // another Einsatz's Atemschutz alarm (its row carries the red mark, AppMenuRows · foreignMark),
  // a Divera alarm nobody opened (its bell row in the list), or another REAL Einsatz
  // running – never a parallel Übung alone. Red for the first two, a quiet grey for the last.
  // No tone, no Meldeleiste row (lib/foreignAlarm · pillDot). The alarm goes with the mark: the
  // server's list drops a Trupp once it is acknowledged or out.
  const dot = pillDot(runningOthers(incidents, active?.id ?? null), (alarms?.list.length ?? 0) > 0)
  const dotWord = dot ? { alarm: cp.foreignAlarmDot, waiting: appConfig.copy.intake.newDiveraAlarm, einsatz: cp.otherEinsatzDot }[dot] : ''
  /**
   * «Jetzt synchronisieren» — offered whenever the device has a link, not only on error: it forces a push AND an
   * immediate pull, the "make everything fresh right now" action when things feel stale. It has
   * to LOOK like it ran, because on an already-synced Einsatz — the normal case — the status
   * says the same thing before and after the tap; so Shell trail runs for the round trip and then
   * gives way to a tick on the button itself.
   *
   * It sits in the CARD's title row, at the Einsatzname's right edge: the action belongs to that
   * one Einsatz, so it belongs to the line that names it — not to the app's own header bar
   * (which on a phone has no room to spare anyway, see 15-mobile.css), and not down among
   * «Bearbeiten»/«Abschliessen», which are things you do to the Einsatz rather than to the
   * connection. Same place on every screen width.
   * ⚠️ NOT while offline (owner, 05.10.2026: «pointless when offline»): the tap could only end in
   * «Immer noch offline», and the queue pushes by itself the moment the link is back. The
   * «● Offline» chip says why it is gone.
   */
  const syncButton = online && !reviewPending && (
    <button className={`ip-card-sync sync-${syncPhase}`} disabled={syncPhase === 'busy'}
      aria-busy={syncPhase === 'busy'} onClick={() => { void runSyncNow() }}
      aria-label={cp.syncNow} title={cp.syncNow}>
      {syncPhase === 'idle'
        ? <Icon id="rotate" />
        : <SyncGlyph done={syncPhase === 'done'} label={syncPhase === 'done' ? cp.syncDone : cp.syncNow} />}
    </button>
  )
  return (
    <div className="ip-switch" ref={ref}>
      {/* data-sync: the state for what waits on «saved» (e2e/visual/harness · settled) – the head
          draws no mark for it any more */}
      <button ref={triggerRef} className={`ip-switch-btn${twoLine ? ' ip-switch-two' : ''}`} data-sync={active ? syncStatus : undefined}
        data-offline={offline ? '' : undefined} onClick={() => setOpen((v) => !v)}
        // what the pill says, then the Einsatz's own name where that is not it. This label hides the
        // children's names, so it repeats the word of the chip that shows (storage, offline, error)
        aria-label={active
          ? [headName, headName === active.title.trim() ? '' : active.title, active.is_exercise ? appConfig.copy.exerciseBadge : '', closed ? C.title : '', offline ? cp.offlineShort : lageWord, shown === 'storage' ? cp.storageShort : shown === 'error' ? cp.errorShort : '', viewOnlyMark ? cp.viewOnly : '', twoLine && uhr ? `${U.label} ${uhr}` : '', twoLine && rapport ? rapport.label : '', dotWord].filter(Boolean).join(', ')
          : [cp.noIncident, dotWord].filter(Boolean).join(', ')}
        aria-expanded={open && !sheetOpen}>
        {twoLine ? (
          <span className="ip-switch-lines">
            <span className="ip-switch-title">{headName}</span>
            {(uhr || rapport || viewOnlyMark || offlineMark || stateWord) && (
              // hourglass + digits, no label (round 2b, owner 13.11.2026: «less text»); the tap
              // opens the card, whose «🕓 14:02 · 1 h 54» row says when it began. «Nur ansehen» (M6),
              // «Offline» and the state word ride on the same line: in the title row they cut
              // the Einsatz name. Between them the time of the next Rapport (owner pick 24.12.2026):
              // the first thing the bar folds (lib/useHeadFit · 'next-rapport'), the card has it in words
              <span className="ip-switch-clock">
                {uhr && <><Icon id="hourglass" /><b>{uhr}</b></>}
                {rapport && (
                  <span className="ip-switch-rapport" data-passed={rapport.passed || undefined}>
                    <Icon id="people" /><b>{rapport.time}</b>
                  </span>
                )}
                {offlineMark || stateWord || viewOnlyMark}
                {/* a word took the place of «Nur ansehen»: its eye stays */}
                {stateWord && viewOnlyMark && (
                  <span className="ip-viewonly-eye" title={viewOnlyText} aria-label={cp.viewOnly}><Icon id="eye" /></span>
                )}
              </span>
            )}
          </span>
        ) : (
          <>
            {/* a narrow TABLET bar's last step (fit-10): the title gives way to a doc glyph; the full
                title heads the dropdown instead */}
            <span className="ip-switch-glyph" aria-hidden><Icon id="doc" /></span>
            {stateWord && !offlineMark
              ? <span className="ip-switch-stack"><span className="ip-switch-title">{headName}</span>{stateWord}</span>
              : <span className="ip-switch-title">{headName}</span>}
          </>
        )}
        {/* persistent ÜBUNG marker in the chrome — a training must never read as a real
            Einsatz mid-use (it also survives the phone's CSS-hidden title).
            PHONE (08.10.2026, owner): ONE letter, «Ü», in a square tag (hatched since M2, 13.11.2026). The word ellipsised
            into «ÜBU…» and took the street with it («Sägestrass…») — the street is what the pill
            is for, and the square says «Übung» as well as the word does. The word stays
            the title and is part of the button's accessible name above. */}
        {active?.is_exercise && (twoLine
          ? <span className="ip-badge ip-badge-exercise ip-badge-initial" title={appConfig.copy.exerciseBadge}>{appConfig.copy.exerciseInitial}</span>
          : <span className="ip-badge ip-badge-exercise">{appConfig.copy.exerciseBadge}</span>)}
        {/* Offline and sync-error are said in words (not just the tiny mark) — offline
            blocks switching incidents to the server, and a failing sync means edits are
            stranded on this device; the operator needs to recognise both at a glance
            WITHOUT opening the dropdown. Offline shows from the network state too (`shown`),
            under the name (`offlineMark`), on an amber bar. */}
        {/* Storage-full is the loudest of the three: offline and sync-error both still mean the
            work is safely cached on this device, this one means it is not saved ANYWHERE. */}
        {!twoLine && offlineMark}
        {active && shown === 'storage' ? (
          <span className="ip-offline-chip ip-error-chip" title={savedText} aria-label={savedText}>
            <Icon id="storage" /><span className="ip-chip-word">{cp.storageShort}</span>
          </span>
        ) : active && shown === 'error' ? (
          <span className="ip-offline-chip ip-error-chip" title={savedText} aria-label={savedText}>
            <Icon id="warn" /><span className="ip-chip-word">{cp.errorShort}</span>
          </span>
        ) : viewOnlyMark ? (twoLine ? null : viewOnlyMark) : active && pendingLate && (
          <span className={`ip-status ip-status-${shown}`} title={savedText} aria-label={savedText}>{statusMark}</span>
        )}
        {/* ▾ while the dropdown is shut, ▴ while it stands open (02-base.css · .chev); the dot
            (an alarm elsewhere, or only another real Einsatz) sits on it while the list is shut */}
        <span className="ip-switch-chev">
          <Icon id="chevron-down" className="chev" />
          {dot && !open && <span className={`ip-foreign-dot${dot === 'einsatz' ? ' quiet' : ''}`} title={dotWord} aria-hidden />}
        </span>
      </button>
      {open && !sheetOpen && (
        <div className="ip-menu" ref={appMenuSlide}>
          {/* The menu is about what is RUNNING, in two weights (field feedback: every row carried
              the same one): ① THIS Einsatz as a CARD — Titel, Adresse, zwei
              Status-Pills, the Alarmmeldung — carrying its OWN actions inside it; ② the other running Einsätze as
              rows led by their laufende Zeit. The card needs no label — it names itself.
              Nothing that is OVER is listed here (a «Frühere» section was tried and dropped on
              2026-08-26): you either switch to something that is still running, or you go looking
              for one particular old Einsatz — and that is a search, which «Alle Einsätze» is.
              The round-4 rule was "no destructive actions in this menu" (a stray per-row ✕ closed
              old incidents in one tap); «abschliessen» is the sanctioned exception (field request
              2026-07-12), and only ever for the Einsatz whose card it sits in: it runs the SAME
              confirm as the Rapport — open points named, `report_done_at` stamped — and closing
              stays reversible via «Wieder öffnen». Closing OTHER incidents lives only in «Alle
              Einsätze».
              No «Einsatzrapport» action either: it is a surface in the rail now, and a second
              door to it from here made the menu the place you go to find things that are already
              one tap away. And no «Objekt» row — which Einsatzobjekt is loaded decides which
              PLANS are loaded, so it belongs on the Plan surface above them (Whiteboard). */}
          {active && (
            <div className="ip-card">
              <div className="ip-card-title">
                {/* the name gives way first — it clamps to two lines and then ellipsises, so
                    neither the ÜBUNG marker nor the Sync button is ever what gets cut off */}
                <span className="ip-card-name" title={active.title}>{active.title}</span>
                {active.is_exercise && exerciseBadge}
                {syncButton}
              </div>
              {active.address && <span className="ip-card-sub ui-selectable">{active.address}</span>}
              <div className="ip-card-pills">
                {/* «Gespeichert» is about THIS device's work – a viewer never saves, so its card
                    says nothing while all is well (RBAC audit 22.10.2026); the warnings stay */}
                {viewOnly && !closed && (
                  <span className="ip-card-pill ip-card-viewonly"><Icon id="eye" /><span>{cp.viewOnly} · {cp.viewOnlyWhy[viewOnly]}</span></span>
                )}
                {closed && (
                  <span className="ip-card-pill ip-card-closed" title={C.title}><Icon id="lock" /><span>{closedWord}</span></span>
                )}
                {(closed ? shown !== 'synced' : user.role !== 'viewer' || shown !== 'synced') && (
                  <span className={`ip-card-pill ip-status-${shown}`} title={savedText}>{statusMark}<span>{savedPill}</span></span>
                )}
                {/* «🕓 21:22 · 1 h 54» — the clock glyph is the label; «Einsatzbeginn» is the title */}
                {active.started_at && (() => {
                  // a closed Einsatz stops its clock at the end, as the bar's Einsatzuhr does
                  const until = endedAt ? Date.parse(endedAt) : now
                  const title = fillTemplate(cp.startedFull, { t: fmtClock(Date.parse(active.started_at)), d: fmtSpanShort(until - Date.parse(active.started_at)) })
                  const body = <><Icon id="clock" /><span>{fillTemplate(cp.startedRow, { t: fmtClock(Date.parse(active.started_at)), d: fmtSpanShort(until - Date.parse(active.started_at)) })}</span></>
                  return <span className="ip-card-pill" title={title}>{body}</span>
                })()}
                {/* «Nächster Rapport 02:30 Uhr», in words on every device (owner pick 24.12.2026): the
                    head shows the time only while it has room. Its title says where it comes from. */}
                {rapport && (
                  <span className="ip-card-pill ip-card-rapport" title={rapport.source} data-passed={rapport.passed || undefined}>
                    <Icon id="people" /><span>{rapport.label}</span>
                  </span>
                )}
              </div>
              {/* Offline – the device, or a sync that found no server – whatever else the pill
                  says: how old the station's data is and whether the login has run out (mock pick
                  kpf-08 A, 13.12.2026 – a tablet back after three months said «Offline» and
                  nothing else; the launcher's line says the same, lib/bootWait · offlineLine). */}
              {!online || syncStatus === 'offline' ? <CardOfflineAge now={now} />
                // …and a device with a network whose reads find no server says how old its Lage is:
                // «Synchronisiert» above is about this device's own entries (lib/staleRead)
                : lageAt && <CardWarning lines={[fillTemplate(cp.lageStale, { time: lageAt })]} />}
              {/* the Alarmmeldung, read-only (owner pick UX journeys B3·4, 25.11.2026): one tap on
                  the title answers «is someone in danger?» – also after «Passt» retired the
                  review row that showed it first */}
              {!closed && isEditor && onRing && active.source_ref && getDeploymentConfig().crew?.enabled && (
                <Suspense><CrewCount sourceRef={active.source_ref} onOpen={(alarm) => { setOpen(false); onRing(alarm) }} /></Suspense>
              )}
              <CardAlarmMessage id={active.id} updatedAt={active.updated_at} />
              {/* a closed Einsatz's exits, where a running one has its acts: «Wieder öffnen» first and
                  wider. Offline it stays (useOnline is a hint, never a gate) but says it needs the server. */}
              {closed && (!onReactivate || !online) && <p className="ip-card-closed-say">{onReactivate ? C.reactivateOffline : C.hintViewOnly}</p>}
              {closed && (onReactivate || onBackFromArchive) && (
                <div className="ip-card-acts">
                  {onReactivate && (
                    <button type="button" className="ip-card-act head-tile sm ip-card-reopen"
                      disabled={reopening} aria-busy={reopening} onClick={reopen}>
                      {/* the reopened Einsatz's own glyph (IncidentClosedMeldung: closed 🔒, reopened ✎);
                          while it runs, the loader takes its slot */}
                      {reopening ? <span aria-hidden><SyncGlyph done={false} label={C.reopening} /></span> : <Icon id="pen" />}
                      <span>{reopening ? C.reopening : C.reactivate}</span>
                    </button>
                  )}
                  {onBackFromArchive && (
                    <button type="button" className="ip-card-act head-tile sm" disabled={reopening}
                      onClick={() => { setOpen(false); onBackFromArchive() }}>
                      <Icon id="chevron-left" /><span>{C.back}</span>
                    </button>
                  )}
                </div>
              )}
              {/* The Einsatz's own actions, inside its own card. Short labels: the card names the
                  Einsatz one line above, so «Einsatz abschliessen» would say it twice — the full
                  wording rides along as the button's title/aria-label. Glyph + word on EVERY
                  device, full ink (owner, button sweep SHEETS.11, 17.11.2026 – the phone hid them);
                  «Teilen» wears the app's share glyph.
                  ⚠️ ONE LINE, always (decision 01.09.): three verbs that wrap to a second row
                  stop reading as one set of choices. The label is its own <span> (the badge is
                  the tile's other child) — see .ip-card-acts, which carries the measured widths.
                  Order is Ändern (`editMetaShort`) · Teilen · Präsentieren · Abschliessen (F15, 17.11.2026:
                  «Präsentieren» beside «Teilen», whose card's start it runs at once – four acts break
                  2 × 2 on a phone, two pairs still read as one set). Abschliessen goes LAST because it
                  is the one that ends the Einsatz; a terminal action sitting between two
                  everyday ones is a mis-tap waiting for a gloved thumb.
                  Three tiles of the head's family since 27.09.2026 (slim sweep · mockup 10) —
                  Abschliessen neutral since M2 (13.11.2026: a button is not a state) – only its
                  count on the tile's corner is amber. Content-sized and NEVER
                  truncated since the same evening (owner screenshot r2-6: «Abschliess…» — the
                  equal thirds ellipsised the verb on a 390px phone; .ip-card-acts).
                  A wrong ADDRESS is noticed while looking at the map, long before anybody opens
                  the Rapport — whose «Bearbeiten» link was once the only way into the mask. */}
              {(onEditMeta || onArchive || onShare || onPresent) && (
                <div className="ip-card-acts">
                  {onEditMeta && (
                    <button className="ip-card-act head-tile sm" title={cp.editMeta} aria-label={cp.editMeta}
                      onClick={onEditMeta}>
                      <Icon id="pen" /><span>{cp.editMetaShort}</span>
                    </button>
                  )}
                  {onShare && (
                    <button className="ip-card-act head-tile sm" title={cp.share} aria-label={cp.share}
                      onClick={onShare}>
                      <Icon id="share-ios" /><span>{cp.shareShort}</span>
                    </button>
                  )}
                  {onPresent && (
                    <button className="ip-card-act head-tile sm" onClick={() => { setOpen(false); onPresent() }}>
                      <Icon id="present" /><span>{appConfig.copy.presentation.title}</span>
                    </button>
                  )}
                  {onArchive && (
                    <button className="ip-card-act head-tile sm" title={cp.archive} aria-label={cp.archive}
                      onClick={onArchive}>
                      <Icon id="archive" /><span>{cp.archiveShort}</span>
                      {/* The counter BEFORE the press, not only in the dialog after it. Bare
                          number: «3 offen» cost 50px of a row that has to stay on one line, and
                          the word is the half a glance does not need — the full «{n} offen»
                          rides along as the badge's own title/aria-label. */}
                      {archiveOpenCount > 0 && (
                        <span className="ip-badge ip-badge-todo"
                          title={fillTemplate(cp.archiveOpen, { n: archiveOpenCount })}
                          aria-label={fillTemplate(cp.archiveOpen, { n: archiveOpenCount })}>
                          {archiveOpenCount}
                        </span>
                      )}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          {/* Everything under the card is the app menu's rows — the SAME component home's
              «Einsätze ▾» sheet renders (AppMenuRows; owner, 17.10.2026), so the two never drift.
              The rows that NAVIGATE close the menu here; the ones that open a sheet leave it
              logically open and suspended (`sheetOpen`), so cancelling that sheet reveals it. */}
          <AppMenuRows
            activeId={active?.id ?? null}
            incidents={incidents}
            isEditor={isEditor}
            user={user}
            onSwitch={(i) => { onSwitch(i); setOpen(false) }}
            closed={closed}
            onLeave={onKarte && (() => { setOpen(false); onKarte() })}
            onHistory={onHistory}
            onCreate={onDivera}
            onObjectVisits={onObjectVisits && (() => { setOpen(false); onObjectVisits() })}
            onInventory={onInventory && (() => { setOpen(false); onInventory() })}
            onRing={onRing && (() => { setOpen(false); onRing() })}
            onOffline={() => { setOpen(false); openOfflineScreen() }}
            onDevice={onSettings}
            onHelp={onHelp}
            onInstall={onInstall}
            onLogout={onLogout && (() => { onLogout(); setOpen(false) })}
            onLogin={onLogin}
            alarms={alarms && { ...alarms, onTake: (a) => { setOpen(false); alarms.onTake(a) } }}
            folded={folded}
          />
        </div>
      )}
    </div>
  )
})
