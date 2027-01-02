// Alarm-created incident awareness: which incident a cold start should land on, and which
// newly appeared incident deserves the «Neuer Einsatz» banner. Pure logic — the polling
// hook lives in useIncidentWatch.ts.

import type { IncidentMeta } from './incidents'
import type { TimelineEvent } from '../types'
import { isLooping, readCrash, type CrashRecord } from './crashLoop'

// Everything that is not human-created counts as alarm-created: 'divera' (taken OR
// auto-opened) and any generic-intake source slug.
const HUMAN_SOURCES = new Set(['manual', 'migrated'])
export const isAlarmCreated = (i: IncidentMeta): boolean => !HUMAN_SOURCES.has(i.source)

// Same freshness window as the Divera pool banner: don't announce stale alarms.
export const INCIDENT_ALERT_MAX_AGE_MS = 3 * 60 * 60 * 1000

const ts = (iso: string): number => {
  const n = new Date(iso).getTime()
  return Number.isFinite(n) ? n : 0
}

/** The sender slug of a KP Rück hand-over (KP Rück's backend/app/services/kp_front_handoff.py · SOURCE). */
const HANDOVER_SOURCE = 'kp-rueck'

/**
 * When an Einsatz became NEWS on this deployment — what every freshness window and «newest» rule
 * below compares. The alarm time (`started_at`) for everything but a KP Rück hand-over, which
 * carries the CARD's creation as its start: a card created four hours ago and handed over now is
 * new here, and the windows read it as stale — no banner, no intake review (Astra hunt
 * kp-front-X1, 12.12.2026). For a hand-over it is our receipt (`created_at`); the Rapport keeps
 * the alarm time.
 */
export const newsAt = (i: IncidentMeta): number => ts(i.source === HANDOVER_SOURCE ? i.created_at : i.started_at)

/**
 * Cold-start incident selection. The remembered incident normally wins, but a NEWER
 * alarm-created incident takes precedence — a killed app reopens onto the live alarm,
 * not onto yesterday's Einsatz. Archived incidents are never picked (an all-archived
 * deployment boots to the clean landing screen).
 *
 * ⚠️ That override is BOUNDED, twice, and both bounds were missing until 23.08. — where the
 * other two rules in this file each carry a freshness window AND a per-device «I have seen
 * this» memory, this one had neither, so:
 *   - `now`: an alarm older than the window has stopped being the reason you picked up the
 *     tablet. Without this the comparison was against a fixed `started_at`, so an open alarm
 *     Einsatz kept winning next week, not just tonight.
 *   - `chosenAt`: an alarm that already existed when the operator DELIBERATELY opened something
 *     else does not get to drag them back on every reload. It is the same signal a dismissed
 *     banner carries, read from the cookie rather than a set (lib/prefs · incidentChosenAt).
 * A genuinely new alarm still wins, which is the case the rule exists for.
 *
 * An incident whose crash record is LOOPING (lib/crashLoop) is never picked: after «Einsatz
 * schliessen» on the boundary card the poisoned Einsatz used to come straight back on the next
 * launch whenever it was the only open one, so the escape led back into the crash. `crash` is
 * injectable for tests and defaults to the device's own record.
 *
 * `landedAt` (lib/prefs) — the operator closed an Einsatz here and was put on the launcher. With
 * no remembered Einsatz the boot then stays there instead of falling back to the first open one;
 * only a fresh alarm that arrived after the close opens by itself (05.10.2026: after every
 * Abschluss the next launch stood inside another open Einsatz).
 */
export function pickBootIncident(
  list: IncidentMeta[],
  savedId: string | null | undefined,
  opts: { now: number; chosenAt?: number; landedAt?: number; crash?: CrashRecord | null } = { now: Date.now() },
): IncidentMeta | undefined {
  const crash = opts.crash === undefined ? readCrash() : opts.crash
  const open = list.filter((i) => !i.is_archived && !isLooping(crash, i.id, opts.now))
  const saved = savedId ? open.find((i) => i.id === savedId) : undefined
  const newestAlarm = open
    .filter(isAlarmCreated)
    .reduce<IncidentMeta | undefined>((best, i) => (!best || newsAt(i) > newsAt(best) ? i : best), undefined)
  if (opts.landedAt != null && !saved) {
    const fresh = newestAlarm != null
      && opts.now - newsAt(newestAlarm) < INCIDENT_ALERT_MAX_AGE_MS
      && newsAt(newestAlarm) > opts.landedAt
    return fresh ? newestAlarm : undefined
  }
  const overrides = newestAlarm != null
    && opts.now - newsAt(newestAlarm) < INCIDENT_ALERT_MAX_AGE_MS
    && (opts.chosenAt == null || newsAt(newestAlarm) > opts.chosenAt)
    && (!saved || newsAt(newestAlarm) > newsAt(saved))
  if (overrides) return newestAlarm
  return saved ?? open[0]
}

/** How long a reload (never a fresh launch) still returns to an Einsatz that is ABGESCHLOSSEN — longer than the alarm
 *  window, because it has to span the Einsatz you just closed plus the Rapport-Nacharbeit that
 *  follows it, and shorter than «für immer», because the next day's launch belongs on the clean
 *  launcher (see `shouldReopenClosed`). */
export const CLOSED_RETURN_MAX_AGE_MS = 12 * 60 * 60 * 1000

/**
 * Boot's SECOND door, for the Einsatz that is not in the open list at all because it is
 * abgeschlossen. `pickBootIncident` deliberately never picks an archived Einsatz, and the list
 * boot works from is the non-archived one — so an Einsatz being viewed read-only out of «Alle
 * Einsätze», and one a colleague closed while it was on screen, both vanished on reload and left
 * the operator on the launch card. With its Brand and its Anmelde-Untertitel that card reads as
 * «ich bin abgemeldet worden», which is the worst possible answer to a reload at 3am.
 *
 * The caller fetches the remembered Einsatz by id (it is not in the list to look up) and opens it
 * read-only when this says so. Bounded like every other rule in this file, on either half of
 * «I was actually there»:
 *   - `chosenAt` — the operator opened this Einsatz BY HAND recently (the Verlauf case: the
 *     Einsatz itself may be months old, the decision to look at it is minutes old), and
 *   - the Abschluss itself is recent (the mid-Einsatz case: an Einsatz that auto-opened never
 *     stamps `chosenAt`, so it has no hand-chosen moment to point at).
 * Neither → the clean launcher, unchanged. A crash-looping Einsatz is never returned to either:
 * the boundary's «Einsatz schliessen» escape must not lead back in through this door.
 *
 * And only on a RELOAD (`reload`, App · the navigation entry's type). A fresh launch – the app
 * closed and opened again – never comes back to a closed Einsatz: it put the owner back on the
 * Einsatz they had just left (20.10.2026).
 */
export function shouldReopenClosed(
  inc: IncidentMeta,
  opts: { now: number; reload: boolean; chosenAt?: number; crash?: CrashRecord | null },
): boolean {
  if (!opts.reload) return false
  const crash = opts.crash === undefined ? readCrash() : opts.crash
  if (isLooping(crash, inc.id, opts.now)) return false
  const chosenRecently = opts.chosenAt != null && opts.now - opts.chosenAt < CLOSED_RETURN_MAX_AGE_MS
  const ended = ts(inc.closed_at ?? inc.report_done_at ?? inc.updated_at)
  return chosenRecently || (ended > 0 && opts.now - ended < CLOSED_RETURN_MAX_AGE_MS)
}

/**
 * The incident (if any) the «Neuer Einsatz» banner should announce: alarm-created, fresh,
 * not the one already active, appeared AFTER this session's baseline poll, and not yet
 * dismissed on this device. Newest first when several qualify.
 */
export function freshAlarmCandidate(
  list: IncidentMeta[],
  opts: { activeId: string | null; baselineIds: ReadonlySet<string>; dismissed: ReadonlySet<string>; now: number },
): IncidentMeta | null {
  return (
    list
      .filter(
        (i) =>
          !i.is_archived &&
          isAlarmCreated(i) &&
          i.id !== opts.activeId &&
          !opts.baselineIds.has(i.id) &&
          !opts.dismissed.has(i.id) &&
          opts.now - newsAt(i) < INCIDENT_ALERT_MAX_AGE_MS,
      )
      .reduce<IncidentMeta | null>((best, i) => (!best || newsAt(i) > newsAt(best) ? i : best), null)
  )
}

/** Cheap change check so the 30 s poll doesn't re-render an unchanged list. capture_writes
 *  is compared explicitly: a QR journal append bumps only the counter (updated_at is pinned
 *  — bookkeeping, not a content change), and the QR-usage chip must still refresh. So are the
 *  Trupps at the alarm tier (lib/foreignAlarm): a Trupp goes overdue by time passing, with
 *  nothing saved. So is the link to KP Rück: it moves without a save here, and its `as_of` is what
 *  tells the workspace to read KP Rück's values again. */
export function sameIncidentList(a: IncidentMeta[] | null, b: IncidentMeta[]): boolean {
  if (!a || a.length !== b.length) return false
  return a.every((x, n) => x.id === b[n].id && x.updated_at === b[n].updated_at && x.capture_writes === b[n].capture_writes
    && dueKey(x) === dueKey(b[n]) && linkKey(x) === linkKey(b[n]))
}
const linkKey = (i: IncidentMeta) => JSON.stringify(i.kp_rueck_link ?? null)
const dueKey = (i: IncidentMeta) => (i.atemschutz_due ?? []).map((t) => `${t.id}:${t.reason}`).join('|')

/** The list as the OPEN Einsatz's workspace sees it (App · useKept): every field of every row,
 *  except the open Einsatz's own save stamps. Its own saves move its `updated_at`, the 30 s watch
 *  hands App a new list after every one of them, and nothing in the workspace reads that stamp
 *  (it reads its row's QR counts, the other rows whole) – a new list then rendered all of it
 *  (perf sweep 2, KP phone 29.11.2026: ~290 components on the Karte per answer, at CPU ÷4). */
export function sameForWorkspace(a: IncidentMeta[], b: IncidentMeta[], activeId: string | null): boolean {
  if (a.length !== b.length) return false
  const key = (i: IncidentMeta) => JSON.stringify(i.id === activeId ? { ...i, updated_at: null, workspace_rev: null } : i)
  return a.every((x, n) => x === b[n] || key(x) === key(b[n]))
}

// Per-device dismissal (same pattern as the Divera pool banner's kp.divera.dismissed):
// a given incident only nags once on this device, across reloads. Capped so the tiny
// localStorage entry can't grow unbounded.
const DISMISS_KEY = 'kp.incident.dismissed'
const DISMISS_CAP = 50

export function loadDismissedIncidents(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(DISMISS_KEY) ?? '[]') as string[])
  } catch {
    return new Set()
  }
}

export function saveDismissedIncident(id: string): void {
  try {
    const ids = [...loadDismissedIncidents().add(id)].slice(-DISMISS_CAP)
    localStorage.setItem(DISMISS_KEY, JSON.stringify(ids))
  } catch {
    /* private mode */
  }
}

// --- intake review (what the take wizard used to be) ---------------------------------
// An alarm opens its own Einsatz now, so the dispatch's guesses — Stichwort, Kategorie,
// Priorität, Ort — reach the live map uncorrected. The review banner is where the EL fixes
// them: on the surface they are already looking at, with the Lage running behind it, rather
// than in a wizard that has to be got through before anyone can work.
//
// ⚠️ Unlike every other banner in this file, this one retires ACROSS DEVICES (25.08.): the
// dispatch's guesses are checked once by whoever gets there first, and until then every tablet
// and phone that opened the Einsatz put the same question up again — the crew's report was that
// the banner kept coming back on device after device, long after it had been answered at the
// desk. Tapping «Passt» (or saving a correction) stamps `intakeReviewedAt` on the incident's
// workspace blob (lib/workspace), and the other devices drop the banner on their next poll.
// The per-device set below stays as the local half: it retires the banner INSTANTLY on the
// tapping device (no waiting for a save + poll round trip) and keeps an offline device that
// reviewed on its own from re-nagging after a reload.
const REVIEWED_KEY = 'kp.incident.reviewed'

export function loadReviewedIncidents(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(REVIEWED_KEY) ?? '[]') as string[])
  } catch {
    return new Set()
  }
}

export function saveReviewedIncident(id: string): void {
  try {
    const ids = [...loadReviewedIncidents().add(id)].slice(-DISMISS_CAP)
    localStorage.setItem(REVIEWED_KEY, JSON.stringify(ids))
  } catch {
    /* private mode */
  }
}

/**
 * Should the correct-in-place review banner show for this incident? Only for an EDITOR (a
 * viewer can't correct anything), only for an incident an alarm opened by itself
 * (`auto_opened` — a human-created one was already reviewed while it was typed), only while
 * it is fresh, and only until it has been reviewed ANYWHERE: `reviewedAt` is the incident
 * workspace's shared stamp (someone else already confirmed it), `reviewed` this device's own
 * memory of having done so.
 */
export function needsIntakeReview(
  inc: IncidentMeta | null | undefined,
  opts: { isEditor: boolean; reviewed: ReadonlySet<string>; reviewedAt?: string | null; now: number },
): boolean {
  if (!inc || !opts.isEditor || !inc.auto_opened || inc.is_archived) return false
  if (opts.reviewedAt || opts.reviewed.has(inc.id)) return false
  return opts.now - newsAt(inc) < INCIDENT_ALERT_MAX_AGE_MS
}

/**
 * A late «no_fit» took back the pin this app had guessed AFTER the crew confirmed the
 * Einsatzdaten (backend · Incident.address_pin_removed_at, later than `reviewedAt`, the shared
 * stamp): the pin they confirmed is gone, so «Einsatzdaten prüfen» stands again and names why
 * (Sol S6, 13.12.2026). «Passt» moves the stamp past the removal; a pin set by anyone ends it.
 */
export function pinTakenBackAfterReview(inc: IncidentMeta, reviewedAt: string | undefined): boolean {
  const removed = inc.address_pin_removed_at
  return inc.address_pin === 'no_fit' && inc.lat == null && inc.lng == null && !!removed && !!reviewedAt &&
    ts(removed) > ts(reviewedAt)
}

/**
 * The open Einsatz's meta with the Einsatzdaten of its row in the list. The open one is read once,
 * so a correction made on another device – and a guessed pin the server took back (backend ·
 * Incident.address_pin_removed_at, Sol r2, 13.12.2026) – comes only with the list watch. App
 * reflects it like a correction made here (lib/openEinsatz); until 23.12.2026 only the pin
 * came, and this device printed Rapporte with the old address. The same `open` back when the row is
 * older or says nothing new.
 */
export function withListedFacts(open: IncidentMeta, listed: IncidentMeta): IncidentMeta {
  if (ts(listed.updated_at) < ts(open.updated_at)) return open
  const { title, type, priority, address, lat, lng, address_pin, address_pin_removed_at, started_at, is_exercise } = listed
  const facts = { title, type, priority, address, lat, lng, address_pin, address_pin_removed_at, started_at, is_exercise }
  const news = (Object.keys(facts) as (keyof typeof facts)[]).some((k) => (open[k] ?? null) !== (facts[k] ?? null))
  return news ? { ...open, ...facts, updated_at: listed.updated_at } : open
}

/** Where «Rückgängig» on a one-tap take returns to: the Einsatz that was open BEFORE the take, if
 *  it is still in the open list — otherwise null, which is home. Never «the first one in the
 *  list»: with an Übung and a real Einsatz open that was the other one, silently (sweep
 *  09.11.2026, UX.7 — the rule the close flow has had since 25.09.2026). */
export function undoTakeReturn(open: IncidentMeta[], previousId: string | null): IncidentMeta | null {
  return (previousId && open.find((i) => i.id === previousId)) || null
}

/**
 * Has anybody put work into this Einsatz's Verlauf? Every row a person makes carries a `kind`
 * (Eintrag, Foto, Sprachmemo, Symbol, Trupp …) or an `entryType`; the server's 🔔 rows record a
 * decision about the alarm (another alarm attached, an «Alarm aktualisiert» taken). The rows that
 * write themselves – a wind reading, a GPS time, a Präsentation – are none of these. While this is
 * false, «Rückgängig» on a fresh take may archive the Einsatz without losing anything
 * (IncidentWorkspace · takeUndoable, App · undoTake).
 */
export function hasCrewRows(rows: readonly TimelineEvent[]): boolean {
  return rows.some((r) => r.kind != null || r.entryType != null || r.icon === 'bell')
}
