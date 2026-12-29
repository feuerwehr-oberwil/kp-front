// The app menu's rows — ONE component for the two places the menu hangs (owner, 17.10.2026):
// the Einsatz menu (IncidentSwitcher, under the active Einsatz's card) and home's «Einsätze ▾»
// sheet on «Karte & Objekte» (App · homeMenu, where there is no card because there is no Einsatz
// open). Same rows, same order, same classes, so the two can never drift apart again — the sheet
// used to be the old launcher card with big launch buttons, and the owner read it as a second app.
//
// What it renders, top to bottom: the «Einsätze» group (the running ones as rows, the alarms
// waiting to be opened, a hidden «Alarm aktualisiert» – `FoldedRow` –,
// «Einsatz verlassen», «Alle Einsätze», «Einsatz eröffnen»),
// the «App» group («Meine Seite» on a member's phone, Objektbesuche, «Geräte», «Dieses Gerät», Hilfe, «Videoanleitungen» – a link to the
// Lern-Clips site in a new tab, absent when the station switched it off (lib/lernen) –,
// Installieren, in the phone apps «Station wechseln»), who is signed in with
// «Abmelden» – or «Anmelden» for a view-link guest without a login –, the build label and a
// waiting update. Every row is drawn only when its handler is
// handed in — a door the session cannot go through is not drawn (docs/roles-and-access.md) — and
// the callers decide whether a row closes the menu, so this file never needs to know.

import { useEffect, useState, type ReactNode } from 'react'
import { ShellLoader } from '../ShellLoader'
import { Button } from '../Button'
import { Icon } from '../../lib/icons'
import { initials, roleLabel, fillTemplate, fmtSpanShort } from '../../lib/format'
import { buildLabel } from '../../lib/buildInfo'
import { applyUpdateNow, onUpdateAvailable, updateIsInStore } from '../../lib/swUpdate'
import { hasOfflineScreen } from '../../lib/openOfflineScreen'
import { isNativeApp } from '../../lib/nativePlatform'
import { canApplyInPlace } from '../../lib/updatePolicy'
import { getInstallPlatform } from '../../lib/installPrompt'
import { appConfig } from '../../config/appConfig'
import { isMemberPhone, openMyPage } from '../../crew/start'
import { getDeploymentConfig, shortAddress } from '../../lib/deploymentConfig'
import { runningOthers } from '../../lib/switcherLists'
import { foreignMark } from '../../lib/foreignAlarm'
import { loadKarteView } from '../../lib/karte/session'
import { useDeviceName } from '../../lib/deviceName'
import { clipsBase, clipsHref } from '../../lib/lernen'
import { PHONE_APP } from '../../lib/appOrigin'
import { PRIVACY_URL, stationCopy } from '../../config/copy/de/station'
import { useInventory } from '../../lib/inventory'
import type { DiveraAlarm, IncidentMeta } from '../../lib/incidents'
import { loadHelpOverlay, prefetchOn } from '../../workspace/lazySurfaces'

export interface AppMenuAlarms {
  /** the alarms waiting to be opened (lib/diveraDismiss · waitingAlarms – the banner's ✕ hides none) */
  list: DiveraAlarm[]
  /** divera_id mid-take: that row says «Öffne …», every take is locked meanwhile */
  taking: number | null
  onTake: (a: DiveraAlarm) => void
}

/** The open Einsatz's «Alarm aktualisiert», hidden with ✕ for every device, as it can still come
 *  back. App builds the row; `onShow` may be async – the row's «Zeigen» waits for it. */
export interface FoldedMenuRow {
  key: string
  /** «Alarm aktualisiert» */
  title: string
  onShow: () => void | Promise<unknown>
}

/** A hidden «Alarm aktualisiert» as one quiet row, the way back after ✕ (rare-user round F7,
 *  17.11.2026): bell-off · the title, dimmed · «Zeigen». */
export function FoldedRow({ row }: { row: FoldedMenuRow }) {
  const ci = appConfig.copy.intake
  const [busy, setBusy] = useState(false)
  const show = async () => {
    setBusy(true)
    try { await row.onShow() } finally { setBusy(false) }
  }
  return (
    <div className="ip-alarm-folded" data-folded={row.key}>
      <Icon id="bell-off" />
      <span className="ip-alarm-folded-t">
        <span className="ip-alarm-folded-title">{row.title}</span>
      </span>
      <Button disabled={busy} onClick={() => void show()} aria-label={`${ci.showAlarm}: ${row.title}`}>{ci.showAlarm}</Button>
    </div>
  )
}

/** A menu row's word. It needs an element of its own for ONE reason: a row centres its children,
 *  and centring a line box is not the same as centring the letters in it (`.ip-menu-actlabel`,
 *  13-incident.css — owner, review 7: «feels like it's a little bit above center»). As a bare
 *  text node it was also an anonymous flex item, whose leading space the engine drops, so the
 *  `<Icon /> {label}` spacing was never the space it looked like — it was the row's `gap`. */
const ActLabel = ({ children }: { children: ReactNode }) => <span className="ip-menu-actlabel">{children}</span>

/** «Geräte»: where a tool lies on which vehicle – only on a station that has loaded its lists. */
function InventoryRow({ onOpen }: { onOpen: () => void }) {
  if (!useInventory().length) return null
  return (
    <button type="button" className="ip-menu-act" onClick={onOpen}>
      <Icon id="box" /><ActLabel>{appConfig.copy.inventory.launcher}</ActLabel>
    </button>
  )
}

export function AppMenuRows({
  activeId, closed = false, incidents, isEditor, user, opening = null, alarms, listNote = null, onSwitch, onLeave, onHistory, onCreate,
  onObjectVisits, onInventory, onRing, onDevice, onOffline, onHelp, onInstall, onLogout, onLogin, folded = [],
}: {
  /** the Einsatz the menu's card names (IncidentSwitcher); null on home's sheet, which has no card
   *  — so the Einsatz a «Karte & Objekte» covers is listed there as a row, the way back into it */
  activeId: string | null
  /** that Einsatz is closed: nothing «läuft weiter» behind the Karte */
  closed?: boolean
  incidents: IncidentMeta[]
  isEditor: boolean
  user: { display_name: string; color: string | null; role: string }
  /** the Einsatz a human is opening right now: its row spins and every row locks (App · opening) */
  opening?: string | null
  /** the alarms waiting to be opened – home's sheet and the Einsatz menu alike */
  alarms?: AppMenuAlarms
  /** home only: why the list may not be the server's (it failed to load / it is the device's
   *  copy, offline) – said at the head of the group, never «Keine offenen Einsätze» over a list
   *  that failed (App · listNote; toast diet, 17.11.2026) */
  listNote?: string | null
  onSwitch: (i: IncidentMeta) => void
  /** «Einsatz verlassen» — to «Karte & Objekte», the Einsatz keeps running behind it. Only inside
   *  an Einsatz, never for a link session (App passes no `onOpenKarte` there). */
  onLeave?: () => void
  /** «Alle Einsätze» — absent for an Einsatz-Link session, which may only ever see its own */
  onHistory?: () => void
  /** «Einsatz eröffnen» — editors only */
  onCreate?: () => void
  onObjectVisits?: () => void
  /** «Geräte» — absent for an Einsatz-Link session; the row draws itself only where the station has
   *  tool lists (lib/inventory) */
  onInventory?: () => void
  /** «Mannschaft alarmieren» (crew/RingSheet) — absent for an Einsatz-Link session; the row draws
   *  itself only for editors of a station with the crew module */
  onRing?: () => void
  /** «Dieses Gerät» (SettingsSheet) — ONE row and ONE word in both menus (M9, 13.11.2026): the
   *  Einsatz menu used to say «Einstellungen» + «Offline-Bereitschaft», home «Einstellungen» +
   *  «Auf diesem Gerät». */
  onOffline?: () => void
  onDevice?: () => void
  onHelp: () => void
  onInstall?: () => void
  onLogout?: () => void
  /** «Anmelden» in the identity row's button slot – a view-link guest whose browser holds no
   *  login (C8, 17.11.2026); never together with `onLogout` */
  onLogin?: () => void
  /** a hidden «Alarm aktualisiert», under the alarm rows (`FoldedRow`) */
  folded?: FoldedMenuRow[]
}) {
  const cp = appConfig.copy.incidentSwitcher
  // which tablet this is, beside who holds it – «Führungsunterstützung · Tablet 2» (B3·47)
  const { name: device } = useDeviceName()
  const cu = appConfig.copy.update
  const ci = appConfig.copy.intake
  const hasCard = activeId != null
  const clips = clipsBase()
  // A waiting build, and whether this device may take it in place (iOS wedges — updatePolicy).
  // `onUpdateAvailable` answers at once when a build is already waiting, so subscribing while the
  // menu is open is enough; it also flips the moment a deploy lands with the menu standing open.
  const [updateWaiting, setUpdateWaiting] = useState(false)
  const [applyingUpdate, setApplyingUpdate] = useState(false)
  useEffect(() => onUpdateAvailable(setUpdateWaiting), [])
  const updateReady = updateWaiting && canApplyInPlace(getInstallPlatform(), isNativeApp())
  // the laufende Zeit on each row — mounted only while the menu is open, so tick only then
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  // Only the RUNNING Einsätze are listed. Everything that is over lives behind «Alle Einsätze»,
  // where it can be searched and grouped — a handful of recent ones in the menu turned out to be
  // neither (feedback 2026-08-26): you either switch to something that is running, or you go
  // looking for a specific old Einsatz, and the second one is not a four-row list.
  const running = runningOthers(incidents, activeId)
  const alarmList = alarms?.list ?? []
  // where «Karte & Objekte» was left — the sub line of «Einsatz verlassen» (a sessionStorage read)
  const karteBack = onLeave ? loadKarteView()?.label ?? null : null
  // The Einsätze group is about moving BETWEEN Einsätze. When nothing in it can render — no other
  // incident, no alarm, no «Einsatz verlassen», no «Einsatz eröffnen», no «Alle Einsätze» — none of
  // it shows, which is what an Einsatz-Link sees: it is bound to one Einsatz and switching is
  // neither offered nor permitted. Derived rather than passed, so the menu never has to know why
  // the rows are missing.
  const showIncidents = running.length > 0 || alarmList.length > 0 || folded.length > 0 || !!onLeave || !!onHistory || (isEditor && !!onCreate) || !hasCard
  const exerciseBadge = <span className="ip-badge ip-badge-exercise">{appConfig.copy.exerciseBadge}</span>
  return (
    <>
      {showIncidents && (
        <div className="ip-rows">
          {/* No label over the laufende rows under a card: they sit directly under the Einsatz
              they are the alternatives to. Without a card (home) there is no such context, so the
              group says what it is — and, with nothing running and nothing to take, says that in
              one quiet line (no intro paragraph: the rows below are what to do). */}
          {!hasCard && <div className="ip-menu-label">{cp.incidents}</div>}
          {!hasCard && listNote ? (
            <p className="form-warn form-warn-amber form-warn-compact" role="status"><Icon id="warn" /><span className="form-warn-text">{listNote}</span></p>
          ) : !hasCard && running.length === 0 && alarmList.length === 0 && folded.length === 0 && <div className="ip-menu-empty">{cp.noOpenIncidents}</div>}
          {running.map((i) => {
            // a Trupp of THAT Einsatz at the alarm tier: a red word under its name, and nothing more
            // here (FLOW.1, 13.11.2026 — what else it may do is lib/foreignAlarm's rule)
            const mark = foreignMark(i)
            return (
            <button key={i.id} type="button" className="ip-menu-row" disabled={opening != null} onClick={() => onSwitch(i)}>
              <span className="ip-menu-when">{opening === i.id ? <ShellLoader /> : fmtSpanShort(now - Date.parse(i.started_at))}</span>
              <span className="ip-menu-rowmain">
                <span className="ip-menu-titleline">
                  <span className="ip-menu-title" title={i.title}>{i.title}</span>
                  {/* beside the title, not inside it: a long Einsatzname ellipsises, and the
                      marker that says «Übung» must not be the part that gets cut off */}
                  {i.is_exercise && exerciseBadge}
                </span>
                {/* WHERE it is, the way the card says it for the active Einsatz — «Ölspur» is
                    not an Einsatz you can tell apart from another «Ölspur» without it. Same
                    shortened form as everywhere else: the own Gemeinde is left off. */}
                {shortAddress(i.address) && <span className="ip-menu-rowsub">{shortAddress(i.address)}</span>}
                {/* UNDER the name and the place (owner, 13.11.2026): the row is read name first,
                    the alarm is what it says about that Einsatz */}
                {mark && <span className="ip-menu-kicker ip-menu-az" title={mark.names}><Icon id="warn" />{mark.word}</span>}
              </span>
            </button>
            )
          })}
          {alarms && alarmList.map((a) => {
            // An alarm nobody opened (owner, 17.11.2026: «Just list it, no hidden state»): a running
            // row's shape and weights, the bell in the action rows' glyph slot – a tap on the row opens it,
            // like every row of this list (owner, 17.11.2026: no «Öffnen» word, «it's pretty obvious
            // that you should open it»; the word stays as the row's accessible name). No ✕: the
            // banner's ✕ puts only the banner away.
            const opening = alarms.taking === a.divera_id
            return (
              <button key={a.id} type="button" className="ip-menu-row ip-menu-alarm" disabled={alarms.taking != null}
                aria-label={`${opening ? ci.alarmOpening : ci.alarmOpen}: ${a.title}`} onClick={() => alarms.onTake(a)}>
                <span className="ip-menu-alarm-mark">{opening ? <ShellLoader /> : <Icon id="bell" />}</span>
                <span className="ip-menu-rowmain">
                  <span className="ip-menu-titleline"><span className="ip-menu-title" title={a.title}>{a.title}</span></span>
                  <span className="ip-menu-rowsub">{shortAddress(a.address) ?? ci.addressUnknown}</span>
                </span>
                {/* only while the take runs: the tap's answer («Öffne …»), beside the loader */}
                {opening && <span className="ip-menu-alarm-go">{ci.alarmOpening}</span>}
              </button>
            )
          })}
          {folded.map((r) => <FoldedRow key={r.key} row={r} />)}
          {/* «Einsatz verlassen» (owner, 17.10.2026 — it was «Karte & Objekte» in the App group):
              it is about THIS Einsatz, so it heads the doors out of it. «verlassen» must never read
              as closing or archiving, so the sub line says the Einsatz runs on, and where the
              viewer picks up again (lib/karte/session · KarteView.label). The map glyph, not the
              Abmelden one: it says where you go. A closed Einsatz does not run on, so there the row
              is only the way: «Zurück zur Karte». */}
          {onLeave && closed && (
            <button type="button" className="ip-menu-act" onClick={onLeave}><Icon id="map" /><ActLabel>{appConfig.copy.karte.leaveClosed}</ActLabel></button>
          )}
          {onLeave && !closed && (
            <button type="button" className="ip-menu-act ip-menu-act-two" onClick={onLeave}>
              <Icon id="map" />
              <span className="ip-menu-rowmain">
                <span className="ip-menu-title">{appConfig.copy.karte.leave}</span>
                <span className="ip-menu-rowsub">{karteBack ? fillTemplate(appConfig.copy.karte.leaveBack, { where: karteBack }) : appConfig.copy.karte.leaveSub}</span>
              </span>
            </button>
          )}
          {/* History and creation are the two doors OUT of the running list. They are peers:
              one opens an earlier Einsatz, one opens a new one. */}
          {onHistory && (
            <button type="button" className="ip-menu-act" onClick={onHistory}>
              <Icon id="list" /><ActLabel>{cp.allIncidents}</ActLabel>
            </button>
          )}
          {isEditor && onCreate && <button type="button" className="ip-menu-act" onClick={onCreate}><Icon id="plus" /><ActLabel>{ci.titleNew}</ActLabel></button>}
          {isEditor && onRing && getDeploymentConfig().crew?.enabled && <button type="button" className="ip-menu-act" onClick={() => onRing()}><Icon id="bell" /><ActLabel>{cp.ring}</ActLabel></button>}
        </div>
      )}
      {/* «App»: device + installation, not an Einsatz. It always has rows — Hilfe is
          unconditional — so the label never heads an empty group the way «Einsätze» can. */}
      <div className="ip-menu-label">{cp.app}</div>
      {/* Objektbesuche is no Einsatz, so it is not under «Einsätze»: it is the app's other job. */}
      {isMemberPhone() && getDeploymentConfig().crew?.enabled && (
        <button type="button" className="ip-menu-act" onClick={openMyPage}><Icon id="person" /><ActLabel>{cp.myPage}</ActLabel></button>
      )}
      {onObjectVisits && (
        <button type="button" className="ip-menu-act" onClick={onObjectVisits}>
          <Icon id="clipboard" /><ActLabel>{appConfig.copy.objectVisits.launcher}</ActLabel>
        </button>
      )}
      {onInventory && <InventoryRow onOpen={onInventory} />}
      {hasOfflineScreen() && onOffline && <button type="button" className="ip-menu-act" onClick={onOffline}><Icon id="device" /><ActLabel>{appConfig.copy.settings.deviceGroup}</ActLabel></button>}
      {onDevice && <button type="button" className="ip-menu-act" onClick={onDevice}><Icon id="gear" /><ActLabel>{appConfig.copy.settings.sheetTitle}</ActLabel></button>}
      <button type="button" className="ip-menu-act" {...prefetchOn(loadHelpOverlay)} onClick={onHelp}><Icon id="info" /><ActLabel>{appConfig.copy.help.menu}</ActLabel></button>
      {clips && (
        <a className="ip-menu-act ip-menu-ext" href={clipsHref(clips)} target="_blank" rel="noopener">
          <Icon id="play-circle" /><ActLabel>{appConfig.copy.help.videos}</ActLabel><Icon id="external" />
        </a>
      )}
      {onInstall && <button type="button" className="ip-menu-act" onClick={onInstall}><Icon id="share-ios" /><ActLabel>{appConfig.copy.install.menu}</ActLabel></button>}
      {/* the phone apps only: which station's server the app speaks to. Not for a link session (no
          `onLogout`): it is bound to its Einsatz. */}
      {PHONE_APP && onLogout && (
        <button type="button" className="ip-menu-act" onClick={() => void import('../../native/changeStation').then((m) => m.changeStation())}>
          <Icon id="swap" /><ActLabel>{stationCopy.change}</ActLabel>
        </button>
      )}
      {/* ONE hairline in this menu, above the identity row (22.09.2026): the small-caps label
          heads «App» on its own, but the row under the actions is not an action — it is who
          is signed in, and the rule is what says «the list ends here». */}
      <div className="ip-menu-sep" />
      <div className="ip-menu-user">
        <span className="ip-menu-av" style={{ background: user.color ?? 'var(--ink-faint)' }}>{initials(user.display_name)}</span>
        <span className="ip-menu-userinfo">
          <span className="ip-menu-username">{user.display_name}</span>
          <span className="ip-menu-userrole">{roleLabel(user.role)}{device ? ` · ${device}` : ''}</span>
        </span>
        {onLogout && <button type="button" className="ip-menu-logout" onClick={onLogout}><Icon id="logout" /> {cp.logout}</button>}
        {onLogin && <button type="button" className="ip-menu-logout ip-menu-login" onClick={onLogin}>{cp.login}</button>}
      </div>
      <div className="ip-menu-foot">
        {/* No manual "check for updates" — a fresh deploy surfaces itself (the 5-min poll and
            the visibility-resume check). What IS here is the apply, and only while a build is
            actually waiting: the menu is where somebody looks when an app feels stale, which
            is exactly the state a dismissed banner leaves behind (16.09.2026). */}
        <span className="ip-menu-ver" title={cp.appVersion}>{buildLabel()}</span>
        {PHONE_APP && <a className="ip-menu-ver ip-menu-privacy" href={PRIVACY_URL} target="_blank" rel="noopener">{stationCopy.privacy}</a>}
        {PHONE_APP && <button type="button" className="ip-menu-ver ip-menu-privacy" onClick={() => void import('../../native/reportMail').then((m) => m.reportContent())}>{stationCopy.report}</button>}
        {updateReady && (
          <button type="button" className="ip-menu-update" disabled={applyingUpdate}
            onClick={() => { setApplyingUpdate(!updateIsInStore()); void applyUpdateNow() }}>
            {applyingUpdate ? <ShellLoader /> : <Icon id="rotate" />}
            {applyingUpdate ? cu.applying : cu.apply}
          </button>
        )}
      </div>
    </>
  )
}
