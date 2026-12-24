import { useEffect, useMemo, useState } from 'react'
import { appConfig } from '../config/appConfig'
import { findForms, pageTitles } from './boardForm'
import { fillTemplate, fmtWhen } from './format'
import { serverNow } from './serverClock'
import { RAPPORT_PAGE_ID } from './tafelPicks'
import { parseTypedTime } from './typedTime'
import { useKept } from './useKept'
import type { BoardAnno } from '../types'

/* ── The time of the next Rapport, outside the Tafel ───────────────────────────────────────────
 * The Tafel page «Rapport» holds the time of the next Rapport in its box «Zeit» (section
 * `naechster-rapport`, field `zeit`). The head and the Einsatz card show it on every session that
 * has a head (owner picks 24.12.2026): the tablet's bar beside the Einsatzuhr (TopBar), the phone
 * pill's second line and the card's pill «Nächster Rapport 02:30 Uhr» (panels/IncidentSwitcher).
 * A value only: no alert, no count-down, and a passed time stays, in grey.
 *
 * ⚠️ Read by the IDS on the page's own snapshot (page `rapport`, section and field below). A
 * station Tafel set that renames one of them shows nothing (docs/board-templates.md). «Datum» is
 * free text and is not read, so the day is inferred from when the cell was written. */

const SECTION = 'naechster-rapport'
const FIELD = 'zeit'
/** the cell's edit stamp in `BoardFormData.t` (lib/boardForm · formAtoms) */
const STAMP = `f|${SECTION}|${FIELD}`
const MINUTE_MS = 60_000

export interface NextRapport {
  /** «02:30», as it stands in the cell */
  time: string
  /** the moment it means (ms): the first HH:MM at or after the minute the cell was written */
  due: number
  /** when the cell was written (server ms); null on a page from before the stamps (the demo seed) */
  writtenAt: number | null
  /** the page's name on the Tafel: «Rapport», «Rapport 2» */
  page: string
}

/**
 * The next Rapport of a Tafel sheet (`board[TAFEL_ID]`), or null when no time is set. Of several
 * «Rapport» pages the «Zeit» cell that was written LAST counts: a page whose cell nobody wrote (a
 * new «Rapport 2») is not looked at, and a cell that was cleared last means «no time».
 */
export function nextRapport(tafel: readonly BoardAnno[] | undefined, locale?: string): NextRapport | null {
  if (!tafel) return null
  const written = findForms(tafel).flatMap((a) => {
    if (a.form.page.id !== RAPPORT_PAGE_ID) return []
    const value = a.form.values[SECTION]?.fields?.[FIELD] ?? ''
    const stamp = a.form.t?.[STAMP] ?? null
    // no stamp: a value from before the stamps counts from the page's creation
    return stamp == null && !value ? [] : [{ a, value, stamp, at: stamp ?? (Date.parse(a.form.at) || 0) }]
  })
  // pages come in the order they were added, so of two equal stamps the later page stands
  const last = written.reduce<(typeof written)[number] | null>((best, w) => (best && best.at > w.at ? best : w), null)
  const hm = last && parseTypedTime(last.value)
  if (!last || !hm) return null
  const from = new Date(last.at)
  from.setSeconds(0, 0)
  const due = new Date(from)
  due.setHours(hm[0], hm[1], 0, 0)
  if (due < from) due.setDate(due.getDate() + 1)
  return { time: last.value.trim(), due: due.getTime(), writtenAt: last.stamp, page: pageTitles(tafel, locale).get(last.a.id) ?? '' }
}

/** Has the time passed at `now`? From the minute after it: at 02:30 the Rapport begins. */
export const rapportPassed = (r: NextRapport, now: number) => now >= r.due + MINUTE_MS

/**
 * What the head and the card say of it: `label` «Nächster Rapport 02:30 Uhr» (the card's pill, the
 * head item's name), `tap` and `source` (the two lines behind a tap on the tablet's item: the
 * words, then where the value comes from and when it was written), and `unit`, the «Uhr» a head
 * sets after the bare figure ('' in a language whose time of day has no word).
 */
export function rapportWords(r: NextRapport) {
  const c = appConfig.copy.nextRapport
  return {
    label: fillTemplate(c.label, { t: r.time }),
    tap: fillTemplate(c.tap, { t: r.time }),
    source: r.writtenAt == null ? fillTemplate(c.source, { page: r.page })
      : fillTemplate(c.sourceAt, { page: r.page, at: fmtWhen(new Date(r.writtenAt).toISOString(), { todayShort: true }) }),
    unit: fillTemplate(appConfig.copy.timeOfDay, { time: '' }).trim(),
  }
}

export type ShownRapport = NextRapport & { passed: boolean }

/**
 * `nextRapport` for a head, with `passed`. The same object while nothing it says changes, so a
 * `memo` bar handed it does not render for every Tafel edit. It turns to «passed» by itself: one
 * timer to that minute, looked at again when the page is shown again. `replayAt`: a replay counts
 * against its own instant and sets no timer.
 */
export function useNextRapport(tafel: readonly BoardAnno[] | undefined, replayAt?: number): ShownRapport | null {
  const found = useMemo(() => nextRapport(tafel), [tafel])
  const [, look] = useState(0)
  const flipAt = found && replayAt == null ? found.due + MINUTE_MS : null
  useEffect(() => {
    if (flipAt == null || serverNow() >= flipAt) return
    let timer: ReturnType<typeof setTimeout>
    const arm = () => {
      clearTimeout(timer)
      const wait = flipAt - serverNow()
      if (wait <= 0) look((n) => n + 1)
      else timer = setTimeout(arm, wait)
    }
    arm()
    const onVisibility = () => { if (document.visibilityState === 'visible') arm() }
    document.addEventListener('visibilitychange', onVisibility)
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', onVisibility) }
  }, [flipAt])
  const shown = found && { ...found, passed: rapportPassed(found, replayAt ?? serverNow()) }
  return useKept(shown, (a, b) => !!a && !!b
    && a.time === b.time && a.due === b.due && a.writtenAt === b.writtenAt && a.page === b.page && a.passed === b.passed)
}
