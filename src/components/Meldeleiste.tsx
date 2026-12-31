import { ShellLoader } from './ShellLoader'
import { Button } from './Button'
import { useLayoutEffect, useState, useSyncExternalStore, type ComponentPropsWithRef, type MouseEvent, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { getMeldeleisteHost, subscribeMeldeleisteHost } from '../lib/meldeleisteHost'
import { readsDock, stripFoot, stripHeight, useReaderRef } from '../lib/laneVars'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import { Menu } from '../lib/overlays'
import { appConfig } from '../config/appConfig'
import { rankMeldungen, type Meldung, type MeldungAction, type MeldungText } from '../lib/meldungen'
import { splitMapLeft, useStripPlace } from '../lib/stripPlace'
import { useIsPhone, useMediaQuery } from '../lib/useIsPhone'
import { WIDE_QUERY } from '../lib/breakpoints'
import { useLate } from '../lib/useLate'
import { canFold, foldMeldungen, getFolded, getMeldungen, liveMeldung, subscribeMeldungen } from '../lib/useMeldung'
import { foldAway, handFocus, useSwipeFold } from '../lib/useSwipeFold'

// ══ Die Meldeleiste ══════════════════════════════════════════════════════════════════════
// ONE strip under the top bar, spanned between the two rails, for every message that has no
// place of its own and stays until somebody acts. It replaces five floating banners anchored 4px
// apart on one axis with no stacking rule, four bottom cards sharing one coordinate, five
// z-indexes and four simultaneous role="alert" regions.
//
// Every pending message is a row, and every row is the same row: no lead, no queue, no
// disclosure. That is a decision, taken 23.08. on the numbers — the strip almost always holds
// zero or one message, two is plausible (a due Wiedervorlage plus an alarm), and three needs a
// pile-up that a real Einsatz produced once in sixteen Pendenzen. A permanent mechanism was
// being paid for to fold away a case that hardly occurs, and it cost the buried message a tap.
//
// Two things it deliberately does NOT do:
//  · it does not exist when nothing is pending — `null`, not an empty 52px band. A strip that
//    costs height on a quiet Einsatz is a bad trade, and that is the property that won it the
//    argument against a badge on the nav rail (0px always, but a digit where the 3am rule wants
//    a sentence).
//  · a row BODY does nothing. Until 23.08. it ran the message's own move, so a tap landing
//    anywhere on the strip could take an alarm or confirm dispatch data nobody had read. What
//    acts is the labelled buttons, the ✕ — and, where the message has somewhere to go, the row's
//    TITLE (`Meldung.onOpen`), which is narrower than «the body is a target» on purpose: the
//    words the operator is reading are what they can follow, while the sub-line, the glyph and
//    the empty space beside them stay dead. A link inside a sentence, not a sentence that is a
//    button. That distinction is the whole point — a tap meant to READ still does nothing, but
//    the one message with a destination no longer needs a third button to name it.
//
// There is no cap on the number of rows: four at once make a tall strip for a moment. Adding a
// max-height or a collapse rule would bring back exactly the disclosure this deleted — do it
// only if the field shows the pile-up is real.
// ⚠️ …ONE exception, and it is the field's (staging r3, 25.09.2026): on the Trupp-Tafel two rows
// («wieder geöffnet» + «abgesucht?») took 207px at 360 and sat on the first crew's contact clock,
// and at 820 one row covered the page title. There, and only there, the strip shows the most
// urgent row and a COUNT that opens the rest (08-toasts · `.az-tafel`). And every full page — not
// only the Tafel (staging r4, W1: an alarm row over the Anwesenheit's tabs) — moves down by the
// strip's height instead of being painted over; the strip publishes it as `--ml-h` onto what
// reads it (lib/laneVars). On the handed-over Tafel the missing Sicherungstrupp stays visible
// under the handover question, as one line (`asLine`).
//
// ⚠️ Every row can be put ASIDE on this device since 24.12.2026 (owner: «no message is persistently
// there … in the heat of battle you just need a couple of seconds where you have an empty screen»):
// the arrow on the first row, or a swipe towards the bar (up, left beside it), and all rows of the moment go into ONE sign in the top
// bar (MeldungenSign), the Atemschutz alarm and the Notfall with them. That is no disclosure by
// default: rows arrive open, and one that gets worse comes back alone (lib/meldungenFold). The ✕ is
// something else, it ends a message.
//
// On a WIDE screen the strip stands beside the top bar where it fits, the further rows hanging under
// the first (lib/stripPlace); a strip of one row then covers nothing and moves no page.
//
// A message that has a PLACE stays out of here: ShiftConflictNotice sits inside the Zeitplan it
// is about, CaptureUsageChip inside the capture surface. Both are uncoverable by construction —
// this strip is the answer for everything that cannot be.

/** Mount ONCE, next to the top bar. Shows nothing while nothing is pending. `only` narrows what
 *  this screen shows — the Atemschutz-Link keeps just the rows that block work (meldungen ·
 *  linkShowsMeldung); the rest stay published, unpainted. */
export function Meldeleiste({ only }: { only?: (m: Meldung) => boolean } = {}) {
  const items = useSyncExternalStore(subscribeMeldungen, getMeldungen, getMeldungen)
  const C = appConfig.copy.meldeleiste

  // the `.app` in front, so the strip stacks UNDER its top bar and menus (lib/meldeleisteHost)
  const host = useSyncExternalStore(subscribeMeldeleisteHost, getMeldeleisteHost, () => null)
  const pending = rankMeldungen(only ? items.filter(only) : items)
  const aside = useSyncExternalStore(subscribeMeldungen, getFolded, getFolded)
  const foldable = useSyncExternalStore(subscribeMeldungen, canFold, () => false)
  const rows = pending.filter((m) => !aside.has(m.id))
  const shown = rows.length > 0
  const [all, setAll] = useState(false)
  // the strip reads the width of an armed tool's column (ToolDock · useRailLevel)
  const [box, attachBox] = useReaderRef<HTMLDivElement>(readsDock)
  // a wide screen: beside the bar where it fits, and over the Karte where that stands beside a page (lib/stripPlace)
  const wide = useMediaQuery(WIDE_QUERY)
  const phone = useIsPhone()
  useStripPlace(wide, box, host, `${all ? 'all' : ''}${rows.map((m) => m.id + sentence(m) + (m.actions ?? []).map((a) => a.label).join()).join('|')}`)
  // the strip's height, for what must stand BELOW it rather than under it (the pages, the toasts,
  // the controls under the top bar …) – published onto those readers, never onto <html>
  // (lib/laneVars: on <html> a Meldung arriving restyled the whole page, 29.11.2026)
  // …and its foot, for a plan's fit. `offset*`, not the rect: the strip slides in over 8px, and the
  // plan must not follow that.
  useLayoutEffect(() => {
    const el = box.current
    const gone = () => { stripHeight.set(null); stripFoot.set(null) }
    if (!el) { gone(); return }
    const put = () => {
      // beside the bar only what hangs below the strip's usual top counts: the readers add 92px to
      // it. −8 takes back the gap they keep under a strip.
      const { beside } = el.dataset
      stripHeight.set(`${beside ? Math.max(-8, el.offsetTop + el.offsetHeight - 92) : Math.ceil(el.getBoundingClientRect().height)}px`)
      // (beside a page the strip hangs over the Karte only: no plan stands under it)
      stripFoot.set(beside === 'row' || splitMapLeft() ? null : el.offsetTop + el.offsetHeight)
    }
    put()
    if (typeof ResizeObserver === 'undefined') return gone
    const ro = new ResizeObserver(put)
    ro.observe(el)
    // …and the bar it hangs under: its foot moves with the bar's height («Karte verknüpfen» on a phone)
    const bar = el.parentElement?.querySelector('.topbar')
    if (bar) ro.observe(bar)
    // …and its place, which can change while its height does not (lib/stripPlace)
    const moved = new MutationObserver(put)
    moved.observe(el, { attributeFilter: ['data-beside'] })
    return () => { ro.disconnect(); moved.disconnect(); gone() }
  }, [shown, host, box])
  // the rows as they stood when the press began: one that came during the swipe is not read yet, so it stays
  const fold = () => foldMeldungen(rows)
  const swipe = useSwipeFold(foldable ? fold : null)
  // all of them, those put aside too: a row that is opened again is no news to a screen reader
  const spoken = <SpokenRows rows={pending} />
  if (rows.length === 0) return spoken
  // The ✕ column is held open only when a ✕ exists to hold it open FOR. Reserving it
  // unconditionally straightened the right edge but left every row of a strip that carries no
  // dismissible message ending 44px short of its own border — empty space with nothing in it.
  // The first row's arrow stands in it too, unless that row has a ✕ of its own.
  const column = foldable || rows.some((m) => m.dismiss != null)
  const line = asLine(rows)
  const brief = (m: Meldung) => phone && !!m.brief && (rows[0].kind === 'atemschutz' || rows[0].kind === 'notfall')
  // what the Tafel folds away: every row but the first, and but those that stand as a line
  const folded = rows.length - 1 - (line ? 1 : 0) - rows.filter(brief).length

  const strip = (
    <div ref={attachBox} className={all ? 'ml ml-all' : 'ml'} data-msg-lane="" role="region" aria-label={C.region} {...swipe}>
      {rows.map((m, i) => m === line?.m ? <MeldungLine key={m.id} {...line} /> : brief(m) ? <MeldungBrief key={m.id} m={m} /> : (
        <div key={m.id} className={`ml-row t-${m.tone}${m.wrap ? ' wrap' : ''}${m.subLines === 2 ? ' sub2' : ''}${m.quote ? ' quote' : ''}${m.short ? ' short' : ''}${m.kind === 'handover' ? ' ask' : ''}`}>
          {m.icon && <Icon id={m.icon} className="ml-ic" />}
          <span className="ml-txt">
            <MeldungTitle m={m} />
            {m.sub && <span className="ml-sub"><MeldungSpans text={m.sub} /></span>}
            {m.sub2 && <span className="ml-sub"><MeldungSpans text={m.sub2} /></span>}
            {/* read-only text from outside, in full (lib/meldungen · quote) – inert like the sub-lines */}
            {m.quote && (
              <span className="ml-quote">
                <span className="ml-quote-head">{m.quote.head}</span>
                {m.quote.text && <span className="ml-quote-text ui-selectable">{m.quote.text}</span>}
              </span>
            )}
          </span>
          <MeldungActions m={m} />
          {foldable && i === 0 && <FoldArrow onFold={(e) => foldAway(box.current, () => { fold(); handFocus(e, '.tb-sign') })} />}
          {(m.dismiss || !foldable || i > 0) && <MeldungDismiss m={m} column={column} />}
        </div>
      ))}
      {/* the count the Tafel folds the rest into — drawn only there (08-toasts · .ml-more) */}
      {folded > 0 && (
        <button type="button" className="ml-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? C.less : fillTemplate(folded === 1 ? C.more : C.moreMany, { n: String(folded) })}
        </button>
      )}
      {wide && <span className="ml-lane" aria-hidden="true" />}
    </div>
  )
  return <>{spoken}{host ? createPortal(strip, host) : strip}</>
}

/** Puts every row aside (lib/meldungenFold) – the swipe for a mouse, a keyboard and a glove. It
 *  points at the bar: up, and left where the strip stands beside it (08-toasts · `.ml-fold`). */
function FoldArrow({ onFold }: { onFold: (e: MouseEvent) => void }) {
  const label = appConfig.copy.meldeleiste.fold
  return (
    <button type="button" className="ml-x ml-fold" aria-label={label} title={label} onClick={onFold}>
      <Icon id="chevron-up" />
    </button>
  )
}

/** The strip, said to a screen reader: each row when it comes, and again when its words change. ONE
 *  polite region for the whole layer (four assertive ones talked over each other). It stands apart
 *  from the strip because a live region speaks only what changes INSIDE it: the strip arrives with its
 *  first message, and that one – often the Atemschutz alarm – was not read out. So this one is always
 *  mounted, and empty for a moment first (as SpokenWarning). */
function SpokenRows({ rows }: { rows: readonly Meldung[] }) {
  const standing = useLate(rows.length > 0, 100)
  return (
    // not atomic: a second message does not read the first again
    <div className="sr-only" role="status" aria-live="polite" aria-atomic="false">
      {standing && rows.map((m) => <p key={m.id}>{sentence(m)}</p>)}
    </div>
  )
}

/** A row's words in the order they stand, as one line. */
const sentence = (m: Meldung) => (m.said ? [m.said] : [m.title, m.sub, m.sub2, m.quote?.head, m.quote?.text])
  .filter((t) => t != null && t !== '').map((t) => `${plainText(t)}.`).join(' ')
const plainText = (t: MeldungText | undefined) => typeof t === 'string' ? t
  : (t ?? []).map((s) => (typeof s === 'string' ? s : Object.values(s).join(''))).join('')

/** «Kein Sicherungstrupp» right under the open handover question («Übernimmst du die Überwachung?»)
 *  stands as ONE line, its whole width opening the choice «Bestimmen» opens: the question keeps the
 *  strip's only button, and the warning never leaves the screen (owner pick 23.12.2026, #1060). */
const asLine = ([first, m]: readonly Meldung[]): { m: Meldung; a: MeldungAction } | null => {
  const a = m?.actions?.[0]
  return first?.kind === 'handover' && m?.kind === 'safety' && a?.menu ? { m, a } : null
}

function MeldungLine({ m, a }: { m: Meldung; a: MeldungAction }) {
  return <ActionMenu m={m} a={a} trigger={<LineButton m={m} title={m.title} end={m.lineEnd} does={a.label} />} />
}

/** the one line itself: glyph, words, › (08-toasts · .ml-line) */
function LineButton({ m, title, end, does, ...rest }: Omit<ComponentPropsWithRef<'button'>, 'title'> & { m: Meldung; title: string; end?: string; does?: string }) {
  return (
    <button type="button" className={`ml-line t-${m.tone}`} aria-label={[title, end, does].filter(Boolean).join(' · ')} {...rest}>
      {m.icon && <Icon id={m.icon} className="ml-ic" />}
      <span className="ml-title">{title}</span>
      <span className="ml-line-end">{end}</span>
      <Icon id="chevron" className="ml-line-go" />
    </button>
  )
}

/** A row about the map while somebody's air or radio contact is at stake: its short title, and the
 *  whole line is its first action. */
function MeldungBrief({ m }: { m: Meldung }) {
  return <LineButton m={m} title={m.brief ?? m.title} does={m.actions?.[0]?.label} onClick={tap(m, (x) => x.actions?.[0]?.onClick)} />
}

/** A button that opens the row's own choice (MeldungAction · menu) – the app's menu skin. */
function ActionMenu({ m, a, trigger }: { m: Meldung; a: MeldungAction; trigger: ReactElement }) {
  return (
    <Menu trigger={trigger} popupClassName="rp-print-menu" itemClassName={() => 'rp-print-menu-item'}
      items={(a.menu ?? []).map((it, k) => ('onClick' in it ? { ...it, onClick: tap(m, (x) => {
        const live = x.actions?.find((b) => b.label === a.label)?.menu?.[k]
        return live && 'onClick' in live ? live.onClick : undefined
      }) } : it))} />
  )
}

/** A tap on a painted row runs the handler of the row as its publisher LAST wrote it (useMeldung ·
 *  liveMeldung): the painted one can be a render old. `pick` finds the same control on it. */
const tap = (m: Meldung, pick: (live: Meldung) => (() => void) | undefined) => () => pick(liveMeldung(m))?.()

/** The row's title — plain text, or the message's own way in where it has one (`onOpen`).
 *
 *  It is a LINK, not a button: the row's own type, no chrome, and an underline as the whole
 *  signal (08-toasts · `.ml-open`). A title first and a destination second, which is why the
 *  labelled button it replaced is gone: three buttons on the busiest row read as three equal
 *  moves, and «öffnen» is not equal to «erledigt».
 *
 *  The accessible name is the visible title PLUS the full sentence («Erinnerung fällig · In
 *  Verlauf öffnen»). Both halves are needed: the label alone loses which message this is, and
 *  the title alone never says what following it does — and a name that drops the visible words
 *  breaks voice control, which is spoken against what is on the screen (WCAG 2.5.3). */
function MeldungTitle({ m }: { m: Meldung }) {
  if (!m.onOpen) return <span className="ml-title">{m.title}</span>
  // ⚠️ …and a title whose way in IS the row's filled button (the Atemschutz alarm: «Zum Trupp»
  // both) stays tappable but loses the underline (29.09.2026, sweep 3 T13): the button already
  // says «this goes somewhere», and the link look on the loudest words drew one door twice
  const twin = m.actions?.some((a) => a.primary && a.label === m.onOpen!.label)
  return (
    <button
      type="button"
      className={twin ? 'ml-open plain' : 'ml-open'}
      aria-label={`${m.title} · ${m.onOpen.label}`}
      title={m.onOpen.label}
      onClick={tap(m, (x) => x.onOpen?.onClick)}
    >
      <span className="ml-title">{m.title}</span>
    </button>
  )
}

/** A sub-line's text with its emphasis (lib/meldungen · MeldungSpan) – `<ins>` new, `<del>`
 *  replaced, `<b>` a value; 08-toasts styles them inside `.ml-sub`. The Einsatzdaten's «Alarm neu»
 *  hint (EinsatzWizard · AlarmNew) writes the same spans. */
export function MeldungSpans({ text }: { text: MeldungText }) {
  if (typeof text === 'string') return text
  return text.map((s, i) => (typeof s === 'string' ? s
    : 'ins' in s ? <ins key={i}>{s.ins}</ins>
    : 'del' in s ? <del key={i}>{s.del}</del>
    : <b key={i}>{s.b}</b>))
}

/** The message's own buttons, at most two — THE button (`.ml-btn` is their handle and placement).
 *  `min-width` on them (08-toasts) is what keeps the right edge straight now that the rows are
 *  read as a column. */
function MeldungActions({ m }: { m: Meldung }) {
  if (!m.actions?.length) return null
  return (
    <span className="ml-act">
      {/* a tap finds its action by LABEL, not place: actions come and go on a live row («Rückgängig»
          on a fresh take), and a painted index could name its neighbour (Sol review, 03.12.2026) */}
      {m.actions.map((a) => {
        const btn = (
          <Button
            key={a.label}
            variant={a.primary ? (a.go ? 'go' : 'primary') : a.quiet ? 'quiet' : 'secondary'}
            className="ml-btn"
            disabled={a.disabled}
            onClick={a.menu ? undefined : tap(m, (x) => x.actions?.find((b) => b.label === a.label)?.onClick)}
            icon={a.busy ? <ShellLoader /> : undefined}
          >
            {a.label}
          </Button>
        )
        return a.menu ? <ActionMenu key={a.label} m={m} a={a} trigger={btn} /> : btn
      })}
    </span>
  )
}

/** The ✕, where waving the message away is legitimate at all (lib/meldungen · dismiss) — and an
 *  invisible stand-in where it is not, so every row's buttons end on the same vertical line.
 *  `column` is false when NO row in the strip is dismissible: then there is no column to align
 *  to and reserving one only pads the strip's right edge. */
function MeldungDismiss({ m, column }: { m: Meldung; column: boolean }) {
  if (!m.dismiss) return column ? <span className="ml-x ghost" aria-hidden="true" /> : null
  return (
    <button type="button" className="ml-x" aria-label={m.dismiss.label} onClick={tap(m, (x) => x.dismiss?.onClick)}>
      <Icon id="close" />
    </button>
  )
}
