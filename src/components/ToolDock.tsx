import { Fragment, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { Icon } from '../lib/icons'
import { appConfig } from '../config/appConfig'
import { DockInfo } from './DockInfo'
import { useIsPhone } from '../lib/useIsPhone'
import { useRailLabels } from '../lib/useDevicePrefs'
import type { ArmedReadout } from '../lib/armedTool'
import { dockWidth } from '../lib/laneVars'
import { useScreenBack } from '../lib/useScreenBack'

/**
 * One declarative description of every control that can sit in a tool dock. The Lage map and the
 * Plan/Gebäude whiteboard both build their docks out of these — same code, same look; any
 * surface-specific difference is expressed as a different group/item list, never a fork of the
 * markup. (Both surfaces share the `.wb-dock` CSS, so this stays purely a renderer.)
 *
 * Every item has a WORD (ToolDock · `worded`). The colour swatches, width steps and lettered
 * S/M/L toggles the dock once carried left it with «D pur» (09.09.2026: styling happens after the
 * draw, in the editor) and are gone from this list (round 15.11.2026) – a new item brings its word.
 *
 * A control's `label` is its title and accessible name. Where that is longer than a tile's word
 * room (the tablet column's ≈74px: «Mehrere platzieren»; round 15.11.2026 r2, owner:
 * «check some of the widths of words») the item brings a `short` – its own `…Short` copy key – and
 * the tile wears that; the long form stays the title / aria-label / long-press tip.
 */
export type DockItem =
  /** Listed first by every caller, but the dock draws it at the END: «X on the right everywhere»
   *  (owner, sweep 27.10.2026 #3) — the phone's bar reads [name · options · ⓘ | ✕], and since the
   *  button round's T2 (owner pick 15, 17.11.2026) the tablet's column does too, top to bottom
   *  ([Unfall · Mehrere · Abbrechen]). It stays put: `.wb-dock-x` is sticky at the trailing end
   *  of the scrolling bar / column, so the way out of a tool never scrolls away with a busy
   *  tool's options. */
  | { type: 'close'; onClick: () => void; title?: string }
  | { type: 'toggle'; icon: string; label: string; short?: string; on: boolean; onClick: () => void; disabled?: boolean }
  /** «✓ Fertig» — commits the draft being drawn (a Punkte-Linie, -Fläche, a Wand). The one FILLED
   *  tile (M7 C, 13.11.2026): the control that commits, not a ✕ look-alike; the ✕ beside it closes,
   *  and a committable draft is asked about, never thrown away (useMapDrawing · settleDraft). */
  | { type: 'go'; onClick: () => void; disabled?: boolean; title?: string }
  | { type: 'action'; icon: string; label: string; short?: string; onClick: () => void; disabled?: boolean; cls?: string }
  /** `open`: the card stands by itself and the dock draws no ⓘ tile for it (DockInfo · `open`) */
  | { type: 'info'; text: string; open?: boolean }

/** a dock tile's word under its glyph, the rail tile's `.vrail-label` look (09-whiteboard) */
const word = (w: string, on: boolean) => on ? <span className="wb-dock-word">{w}</span> : null

/** One dock tile, rendered from its DockItem. */
function DockTile({ item, worded }: { item: DockItem; worded: boolean }): ReactNode {
  switch (item.type) {
    case 'close':
      return <button className="wb-dock-x" title={item.title ?? appConfig.copy.cancel} aria-label={item.title ?? appConfig.copy.cancel} onClick={item.onClick}><Icon id="close" />{word(appConfig.copy.cancel, worded)}</button>
    case 'toggle':
      return <button className={`wb-dock-tog ${item.on ? 'on' : ''}`} title={item.label} aria-label={item.label} aria-pressed={item.on} disabled={item.disabled} onClick={item.onClick}><Icon id={item.icon} />{word(item.short ?? item.label, worded)}</button>
    case 'go':
      return <button className="wb-dock-go" disabled={item.disabled} title={item.title ?? appConfig.copy.done} aria-label={item.title ?? appConfig.copy.done} onClick={item.onClick}><Icon id="check" />{word(item.title ?? appConfig.copy.done, worded)}</button>
    case 'action':
      return <button className={item.cls ?? 'wb-dock-tog'} disabled={item.disabled} title={item.label} aria-label={item.label} onClick={item.onClick}><Icon id={item.icon} />{word(item.short ?? item.label, worded)}</button>
    case 'info':
      return <DockInfo text={item.text} open={item.open} word={worded ? appConfig.copy.toolDock.infoWord : undefined} />
  }
}

/** The armed tool's readout as the dock's FIRST tile (owner picks 14 + 15, 17.11.2026): its glyph
 *  (a symbol: its own drawing) over its short name – the dock tile's anatomy with no fill and no
 *  press look, because it is a readout, not a control. Its name is its accessible name, so a bare
 *  tile («Beschriftung» off) still says it; the lit mode toggle beside it says the input mode. */
function ArmedTile({ armed, worded }: { armed: ArmedReadout; worded: boolean }) {
  return (
    <div className="wb-dock-name" role="img" aria-label={armed.name} title={armed.name}>
      <span className="wb-dock-glyph" aria-hidden>{armed.glyph}</span>{word(armed.name, worded)}
    </div>
  )
}

/**
 * The tool option dock: a column beside the tool rail on a tablet, a bar above the tool bar on a
 * phone. `groups` are rendered in order with a wider gap between them
 * (`wb-dock-gap`) – no divider line (M8 rework, 21.10.2026, owner: the lines add nothing); empty
 * groups are dropped so an absent control (e.g. the ✓ that only shows in node mode) leaves no
 * stray gap.
 *
 * Controls only — no line of text (20.10.2026, owner: «Remove the line. I don't think they add
 * any value.»). The phone's one-line hint row (3am test r3, 25.09.2026) is gone on every surface;
 * what an armed tool expects is its ⓘ (`info` item). One exception: a tool whose use is a fixed
 * sequence of steps opens its ⓘ card by itself (`open`) – calibrating the plan's scale (rare-user
 * r4, 17.11.2026) – and then draws no ⓘ tile.
 *
 * The dock follows the rails (round 2b, 13.11.2026; round 15.11.2026 #2, owner: «adding the
 * subtitles there too when enabled in settings»): with «Beschriftung der Werkzeugleisten» on,
 * EVERY item wears its word under its glyph like a rail tile («Abbrechen», the mode names,
 * «Fertig», «Info») – on the tablet's column and on the phone's row alike; off, every item is a
 * bare glyph. Never a mix, so the dock reads as one family.
 *
 * `armed` LEADS the dock (owner picks 14 + 15, 17.11.2026; the owner's phone WIP of 16.11.: «ideally
 * we don't need a 4th line»): the armed tool's readout tile, then its options, the ✕ last – ONE bar
 * on the phone, as wide as its tiles, and the first tile of the column beside the tablet's rail.
 * The bottom-centre pill that named the tool until then is gone on every size. A symbol has a dock
 * of its own for it ([Unfall · Mehrere · Abbrechen]); Messen passes none (its results panel names it).
 */
export function ToolDock({ groups, armed = null }: { groups: DockItem[][]; armed?: ArmedReadout | null }) {
  // the ✕ leaves its group for the dock's end (see DockItem · close); it carries its own group gap.
  // A standing ⓘ card draws no tile, so it leaves its group too (no stray gap where it would be).
  const isClose = (item: DockItem): item is Extract<DockItem, { type: 'close' }> => item.type === 'close'
  const isStanding = (item: DockItem) => item.type === 'info' && item.open !== undefined
  const close = groups.flat().filter(isClose)
  // Android Back (native app) is the dock's ✕: it disarms the tool, never leaves the screen
  useScreenBack(close[0]?.onClick)
  const standing = groups.flat().filter(isStanding)
  const visible = groups.map((g) => g.filter((item) => !isClose(item) && !isStanding(item))).filter((g) => g.length)
  const ref = useRef<HTMLDivElement>(null)
  const phone = useIsPhone()
  useRailLevel(ref, !phone)
  const worded = useRailLabels() === 'short'
  return (
    <div ref={ref} className={`wb-dock wb-dock-map${worded ? ' wb-dock-worded' : ''}`}>
      {armed && <ArmedTile armed={armed} worded={worded} />}
      {visible.map((g, gi) => (
        <Fragment key={gi}>
          {gi > 0 && <span className="wb-dock-gap" aria-hidden />}
          {g.map((item, ii) => <DockTile key={`${gi}-${ii}`} item={item} worded={worded} />)}
        </Fragment>
      ))}
      {close.map((item, i) => <DockTile key={`x-${i}`} item={item} worded={worded} />)}
      {standing.map((item, i) => <DockTile key={`i-${i}`} item={item} worded={worded} />)}
    </div>
  )
}

/** The tablet column dock stands level with the tool rail beside it: same top edge, and never
 *  past the rail band's foot (owner 20.10.2026: centred on the screen, the shorter dock stood
 *  higher than the rail). The rail is centred in the band under the top bar and its height
 *  follows its tools, so the dock reads the rail's top rather than guessing it. The foot is the
 *  view bar's top less the floating gap where the bar stands in the corner (07-toolrail ·
 *  .view-bar), the screen's 16px edge otherwise. Off on a phone, where the dock is a bottom bar
 *  (15-mobile) and the CSS centring is the fallback until measured.
 *  ⚠️ The rail is found by the shared ToolRail class `.vrail`, never a surface's own hook: it read
 *  the Karte's `.tool-rail`, so on every Plan (`.wb-tools`) it found nothing and the dock stood
 *  centred while the Karte's stood at the top (owner, Üben feedback 27.11.2026). One rail is
 *  mounted at a time – the Karte's and a Plan's never stand together.
 *  …and the message lane keeps clear of the column: at the rail's top it stands in the lane's
 *  band, and a Meldeleiste lay on its first tile (same feedback). Its measured width goes out as
 *  `--dock-w` while it stands, onto the lane's pieces (lib/laneVars · dockWidth); the stylesheet
 *  adds its inset (`--vrail-w` + 26px, `.wb-dock-map`), so the lane tracks an expanded rail, and
 *  ends 24px left of it (08-toasts · «an armed tool's column»). Released on unmount. */
function useRailLevel(ref: RefObject<HTMLDivElement | null>, on: boolean) {
  useLayoutEffect(() => {
    const dock = ref.current
    const rail = on ? document.querySelector<HTMLElement>('aside.vrail') : null
    if (!dock || !rail) return
    // ⚠️ Written on the dock itself, not through state: a state set here rendered the dock a
    // second time before the first frame of every tool arm (perf sweep 2, 29.11.2026). Only what
    // changed is written – an unchanged value still restyles the dock.
    const put = (name: 'top' | 'transform' | 'max-height', value: string) => {
      if (dock.style.getPropertyValue(name) !== value) dock.style.setProperty(name, value)
    }
    const read = () => {
      const host = (dock.offsetParent as HTMLElement | null)?.getBoundingClientRect().top ?? 0
      const top = rail.getBoundingClientRect().top
      const bar = document.querySelector('.view-bar')?.getBoundingClientRect()
      const foot = bar?.height ? bar.top - 8 : window.innerHeight - 16
      put('top', `${top - host}px`)
      put('transform', 'none')
      put('max-height', `${foot - top}px`)
    }
    read()
    const ro = new ResizeObserver(read)
    ro.observe(rail)
    window.addEventListener('resize', read)
    // the width goes onto the lane's pieces, never onto <html> (lib/laneVars: there every tool
    // armed or put away restyled the whole page, 556 / 523 elements on a tablet at CPU ÷4)
    const width = () => dockWidth.set(`${dock.offsetWidth}px`)
    width()
    const wo = new ResizeObserver(width)
    wo.observe(dock)
    return () => {
      ro.disconnect(); wo.disconnect(); window.removeEventListener('resize', read)
      dockWidth.set(null)
      for (const name of ['top', 'transform', 'max-height']) dock.style.removeProperty(name)
    }
  }, [ref, on])
}
