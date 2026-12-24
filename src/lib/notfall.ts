import { appConfig } from '../config/appConfig'
import { fillTemplate, formatTime } from './format'
import { notfallFacts, truppInNotfall, truppLogName } from './atemschutz'
import type { Trupp } from '../types'

// The words of an Atemschutznotfall (F1, 08.10.2026) — pure, so the Tafel's banner, the
// Meldeleiste row and their tests agree by construction (components/AtemschutzNotfall).

/** «vor 4 min» — how old a reported value is, in the shortest honest unit. */
export function ageWords(sec: number): string {
  if (sec < 60) return `${Math.max(0, Math.round(sec))} s`
  if (sec < 3600) return `${Math.round(sec / 60)} min`
  const h = Math.floor(sec / 3600)
  const m = Math.round((sec % 3600) / 60)
  return m ? `${h} h ${m} min` : `${h} h`
}

/** «Trupp 2 (Meier Anna / Huber Beat)» — the crew as the radio and the Verlauf name it. */
export function notfallWho(t: Trupp): string {
  return fillTemplate(appConfig.copy.atemschutz.notfall.who, { name: truppLogName(t) })
}

/** The words a sentence uses for the Trupps in Notfall right now – «Trupp 2», «Trupp Weber
 *  Fabian» (the term before 12.09.) and the Gruppenführer's name. «Neuer Eintrag» offers no
 *  Pendenz on a sentence that names one (lib/reminders · suggestPendenzen, owner pick UX journeys
 *  B2·45, 25.11.2026). */
export function notfallTerms(trupps: readonly Trupp[]): string[] {
  const term = appConfig.copy.atemschutz.truppTerm
  return trupps.filter(truppInNotfall).flatMap((t) => {
    const lead = (t.name ?? '').trim()
    return [
      ...(typeof t.no === 'number' ? [fillTemplate(term, { name: String(t.no) })] : []),
      ...(lead ? [fillTemplate(term, { name: lead }), lead] : []),
    ]
  })
}

/**
 * The facts of one Notfall as short phrases, in the order they are read out on the radio: since
 * when, where, how much air (and how old that number is), which channel. Pure, so the banner, the
 * Meldeleiste row and their tests agree by construction. `place` is the caller's
 * (useTruppActions · truppPlace). `spoken` leaves out how old the number is: it grows every second,
 * and a screen reader reads every change (Meldeleiste · SpokenRows).
 */
export function notfallFactLine(t: Trupp, now: number, place?: string, spoken = false): string[] {
  const nf = appConfig.copy.atemschutz.notfall
  const f = notfallFacts(t, now)
  // ONE fact, its source in brackets — «300 bar · Eingangsdruck» read as two (owner, 10.10.2026)
  const value = fillTemplate(nf.bar, { bar: f.bar })
  const bar = f.bar > 0
    ? spoken && f.barAgeSec != null ? value : fillTemplate(nf.barWith, {
      bar: value,
      when: f.barAgeSec != null ? fillTemplate(nf.barAge, { age: ageWords(f.barAgeSec) }) : nf.barEntry,
    })
    : ''
  return [
    t.notfallAt ? fillTemplate(nf.since, { time: formatTime(new Date(t.notfallAt)) }) : '',
    place ?? '',
    bar,
    f.funkkanal != null ? fillTemplate(nf.kanal, { n: f.funkkanal }) : '',
  ].filter(Boolean)
}

/**
 * Which running Notfälle a device has not MET yet — each arms a muted bell once
 * (IncidentWorkspace · useAtemschutzMute · arm). `met` is the device's own memory and is updated
 * in place; `running` the `${id}:${notfallAt}` of every Notfall on the board now.
 *
 * ⚠️ An ended Notfall is FORGOTTEN (review of #300): ↶ on «Notfall beendet», or on the «Raus»
 * that ended it, brings it back with its ORIGINAL trigger — the same key. Remembered, it armed
 * nothing, and a bell muted at «Zum Trupp» stayed silent over a crew that is in distress again
 * (the bell gates the tone and the OS notification alike). Its return is a fresh one.
 */
export function freshNotfallKeys(met: Set<string>, running: readonly string[]): string[] {
  const now = new Set(running)
  for (const k of [...met]) if (!now.has(k)) met.delete(k)
  const fresh = running.filter((k) => !met.has(k))
  for (const k of fresh) met.add(k)
  return fresh
}

/**
 * The red strips the handed-over phone board stands under its header while a Notfall runs on a
 * Trupp whose tab is NOT the open one (Atemschutz-Link redesign R1, 30.10.2026): one strip per
 * such Trupp up to two, from three on ONE strip «3 Notfälle» that goes to the first. The open
 * Trupp's own Notfall is its page, never a strip. Pure; `inNotfall` in the board's order.
 */
export type NotfallStrip = { kind: 'one'; t: Trupp } | { kind: 'many'; count: number; goTo: string }
export function notfallStrips(inNotfall: readonly Trupp[], openId: string | null): NotfallStrip[] {
  const elsewhere = inNotfall.filter((t) => t.id !== openId)
  if (elsewhere.length <= 2) return elsewhere.map((t) => ({ kind: 'one', t }))
  return [{ kind: 'many', count: elsewhere.length, goTo: elsewhere[0].id }]
}
