// Search + time-grouping helpers for the «Alle Einsätze» list. The list grows by one row
// per Einsatz forever, so finding an old one to view/reactivate needs more than scrolling.
// Pure — no React/DOM, node-testable; the HistoryPanel maps group keys to localized labels.

import { matchesAnyQuery, searchQuery } from './search'
import { appConfig } from '../config/appConfig'
import { fillTemplate } from './format'
import type { IncidentMeta } from './api/incidents'

type Handover = Partial<Pick<IncidentMeta, 'source' | 'source_number' | 'kp_rueck_numbers'>>

/** A KP Rück hand-over's own number as its card shows it – «KP Rück · Einsatz 14» – or null for
 *  any other Einsatz (mock pick kpf-05 A). The number is the sender's free text: «14» gets the
 *  word, «Einsatz 14» or «E-142» stand as they are. The search reads the same line. */
export function kpRueckRef(i: Handover): string | null {
  const numbers = new Set(i.kp_rueck_numbers)
  if (i.source === 'kp-rueck' && i.source_number) numbers.add(i.source_number)
  if (!numbers.size) return null
  const h = appConfig.copy.history
  return Array.from(numbers, (n) => fillTemplate(/^\d+$/.test(n) ? h.kpRueckNumber : h.kpRueckRef, { n })).join(' · ')
}

/** title/address filter through the one search fold (lib/search: umlauts, one typo); an empty
 *  query passes everything through. The sender's Einsatz number too (Astra hunt kp-front-X5:
 *  the KP says «Einsatz 14», KP Rück's card number), raw and as the card shows it */
export function filterIncidents<T extends Handover & { title: string; address: string | null }>(items: T[], query: string): T[] {
  const q = searchQuery(query)
  if (!q) return items
  return items.filter((i) => matchesAnyQuery(q, i.title, i.address, i.source_number, kpRueckRef(i)))
}

/** The quick filters over «Alle Einsätze» (owner, 27.10.2026): Ernstfall | Übung (one or the
 *  other, or both when neither is chosen), one Einsatzart, and «Rapport offen» — a CLOSED Einsatz
 *  whose Rapport was never marked done (a running one is open by definition, so it would only
 *  be noise). They combine with AND, and with the search. */
export interface HistoryFilter {
  kind: 'real' | 'exercise' | null
  type: string | null
  rapportOpen: boolean
}
export const NO_HISTORY_FILTER: HistoryFilter = { kind: null, type: null, rapportOpen: false }

type Filterable = { is_archived: boolean; is_exercise: boolean; type?: string | null; report_done_at?: string | null }

export function applyHistoryFilter<T extends Filterable>(items: T[], f: HistoryFilter): T[] {
  const type = f.type == null ? null : typeKey(f.type)
  return items.filter((i) =>
    (f.kind == null || i.is_exercise === (f.kind === 'exercise'))
    && (type == null || (i.type != null && typeKey(i.type) === type))
    && (!f.rapportOpen || (i.is_archived && !i.report_done_at)))
}

/** One Einsatzart however it is spelled (Astra hunt kp-front-X4, 12.12.2026): a KP Rück
 *  hand-over stored «BMA / Unechte Alarme» beside our «BMA / unechte Alarme», and choosing one
 *  hid the other. Case and outer spaces do not make another Einsatzart. */
const typeKey = (t: string): string => t.trim().toLocaleLowerCase('de-CH')

/** The Einsatzarten the list actually holds, for the «Einsatzart» chip's choices — sorted, each
 *  once however it is spelled, in the station's own spelling (`labels`, the Kategorie picker's
 *  list) where it has one */
export function historyTypes(items: { type?: string | null }[], labels: readonly string[] = []): string[] {
  const own = new Map(labels.map((l) => [typeKey(l), l]))
  const byKey = new Map<string, string>()
  for (const t of items.map((i) => i.type)) if (t && !byKey.has(typeKey(t))) byKey.set(typeKey(t), own.get(typeKey(t)) ?? t)
  return [...byKey.values()].sort((a, b) => a.localeCompare(b))
}

/** Bucket key for a list row: 'open' · 'today' · 'week' (last 7 days) · 'm:YYYY-M'.
 *  The list is already sorted active-first then newest-first, so emitting a header whenever
 *  the key CHANGES yields the groups in display order with no separate sort. */
export function historyGroupKey(i: { is_archived: boolean; started_at: string }, now: Date): string {
  if (!i.is_archived) return 'open'
  const d = new Date(i.started_at)
  if (Number.isNaN(d.getTime())) return 'm:0-0' // malformed date → the label falls back to '—'
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) return 'today'
  if (now.getTime() - d.getTime() < 7 * 24 * 3600_000 && d.getTime() <= now.getTime()) return 'week'
  return `m:${d.getFullYear()}-${d.getMonth() + 1}`
}

/** One heading of «Alle Einsätze» and its rows. */
export interface HistoryGroup<T> { key: string; rows: T[] }

type Groupable = { id: string; is_archived: boolean; started_at: string; closed_at?: string | null; last_closed_at?: string | null }

/**
 * The list's groups, in display order: 'open', then 'last' – the ONE Einsatz closed (or closed
 * again) last, out of its time group – then the time groups as `historyGroupKey` reads them.
 *
 * ⚠️ 'last' is owner pick UX journeys B3·26 (25.11.2026): a walker corrected the wrong Einsatz.
 * The one to correct is nearly always the one closed last, and by alarm time a second Einsatz the
 * same day pushes it to row two (backend sorts by `started_at`). The rest keeps that order.
 * `items` arrive sorted active-first then newest, so a key never comes back and a group opens on
 * every key change.
 */
export function historyGroups<T extends Groupable>(items: readonly T[], now: Date): HistoryGroup<T>[] {
  const closeOf = (i: T) => Date.parse(i.last_closed_at ?? i.closed_at ?? '')
  const last = items.reduce<T | null>((best, i) => (
    i.is_archived && Number.isFinite(closeOf(i)) && (!best || closeOf(i) > closeOf(best)) ? i : best
  ), null)
  const groups: HistoryGroup<T>[] = []
  for (const i of items) {
    if (i === last) continue
    const key = historyGroupKey(i, now)
    const tail = groups[groups.length - 1]
    if (tail?.key === key) tail.rows.push(i)
    else groups.push({ key, rows: [i] })
  }
  if (last) groups.splice(groups[0]?.key === 'open' ? 1 : 0, 0, { key: 'last', rows: [last] })
  return groups
}

/** Format an 'm:YYYY-M' key as a localized month heading («Juli 2026»); '—' for the
 *  malformed-date bucket. Non-month keys are the caller's to label from copy. */
export function monthLabel(key: string, locale: string): string {
  const m = /^m:(\d+)-(\d+)$/.exec(key)
  if (!m) return key
  const year = Number(m[1]), month = Number(m[2])
  if (year < 1970 || month < 1 || month > 12) return '—'
  try {
    return new Date(year, month - 1, 1).toLocaleDateString(locale, { month: 'long', year: 'numeric' })
  } catch {
    return `${month}/${year}`
  }
}

/** When an Einsatz ran, for its row in «Alle Einsätze» (05.10.2026, owner: «in Verlauf also show
 *  start times of emergencies»). The start time used to trail the address unlabelled
 *  («Hauptstrasse 12 · 05.10., 12:24») and the end was nowhere. Now the row says the day, the
 *  span and how long it took — «Mo., 05.10. · 12:24–13:47 · 1 h 23» — and a running one «seit».
 *
 *  Pure: hands back the pieces, the panel words them. `end` is the RAPPORT's Einsatzende
 *  (`report_ended_at`, what the Rapport and the PDF print), the close only when it has none (owner
 *  pick UX journeys B3·20, 25.11.2026 – it was the LAST close, so a Nachtrag next morning made the
 *  Einsatz «run all night» here while the Rapport kept 14:27); null while it runs or when a closed
 *  row has neither. `endDay` is set only when the end fell on another calendar day than the start. */
export interface HistoryWhen {
  day: string
  start: string
  end: string | null
  endDay: string | null
  /** start → end, or start → now while it runs; null when the start is unreadable */
  durationMs: number | null
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
const pad = (n: number) => String(n).padStart(2, '0')
const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`

export function historyWhen(
  i: { is_archived: boolean; started_at: string; closed_at?: string | null; last_closed_at?: string | null; report_ended_at?: string | null },
  now: Date,
  locale: string,
): HistoryWhen | null {
  const s = new Date(i.started_at)
  if (Number.isNaN(s.getTime())) return null
  // the year only when it is not this one — «Fr., 12.09.2025» for last year's, never for today's
  const dayOf = (d: Date) => {
    try {
      return d.toLocaleDateString(locale, {
        weekday: 'short', day: '2-digit', month: '2-digit',
        ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
      })
    } catch {
      return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.`
    }
  }
  const endIso = i.is_archived ? (i.report_ended_at || i.last_closed_at || i.closed_at || null) : null
  const e = endIso ? new Date(endIso) : null
  const end = e && !Number.isNaN(e.getTime()) && e.getTime() >= s.getTime() ? e : null
  const until = end ?? (i.is_archived ? null : now)
  return {
    day: dayOf(s),
    start: clock(s),
    end: end ? clock(end) : null,
    endDay: end && !sameDay(s, end) ? dayOf(end) : null,
    durationMs: until ? Math.max(0, until.getTime() - s.getTime()) : null,
  }
}
