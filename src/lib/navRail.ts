import { appConfig } from '../config/appConfig'
import type { PlanDocument } from '../types'
import { TAFEL_ID } from './boardForm'
import { GEBAEUDE_PLAN_ID } from './whiteboard'
import { isOtherBuildingSheet } from './sheetHome'

// Pure rail geometry + glyph helpers — no DOM/React, so the snap math and the
// per-document monogram/icon mapping are node-testable in isolation (the live
// drag wiring in lib/useRail.ts just calls these).

/** The travel BOTH rails share — the left NavRail and the right ToolRail are one mechanic in two
 *  mirror images (lib/useRail), so their widths live in one place and cannot drift apart.
 *
 *  ⚠️ They have to be numbers here as well as widths in CSS: everything that sits beside a rail
 *  (the map controls, the docks) is positioned off the published `--rail-w` / `--vrail-w`, so a
 *  rail that got wider only in the stylesheet would be overlapped by them.
 *
 *  RAIL_COMPACT — the icon-only width.
 *  RAIL_LABELLED — ⚠️ the compact width with room for a word UNDER the glyph («Wort unter dem
 *    Zeichen», lib/prefs · railLabels): «Absperrkreis» measures 81px and «Anwesenheit» 80 in the
 *    app's own Sora at 11/700 with their 2px of air a side (08.10.2026, the labels on the type
 *    scale), so 92 is what fits with the rail's border and 4px padding. It was 88, which already
 *    cut «Anwesenheit» at 10.5px.
 *  RAIL_WIDE — the committed expanded width. */
export const RAIL_COMPACT = 60
export const RAIL_LABELLED = 92
export const RAIL_WIDE = 216

/** clamp a live drag width into the rail's [min,max] travel */
export function clampRailWidth(w: number, min = RAIL_COMPACT, max = RAIL_WIDE): number {
  return Math.max(min, Math.min(max, w))
}

/** on release, snap to expanded iff the rail was pulled past the snap point (the midpoint of the
 *  compact→wide travel, which is where both rails have always put it) */
export function snapExpanded(width: number, snap = (RAIL_COMPACT + RAIL_WIDE) / 2): boolean {
  return width > snap
}

/** The ONE name a plan goes by — the rail tile, the phone's «Plan wählen», the Objektbesuch and the
 *  Verknüpfen toggle all say it (the object's sheet on the Karte says the plan's TITLE since the
 *  owner pick UX journeys, 25.11.2026 · B2·61 — KartePanel · PlanTiles) (owner, 27.10.2026: «spelled
 *  out as Wasser, and then with 1 or 2 if there are multiple … the same way as for photovoltaic,
 *  where it's just PV»; on a visit «Modul 1 exactly like on the object»).
 *
 *  The name comes from the module KEY, never from a file title or the catalogue's code: the pull
 *  titles sheets «Migros – modul5-rwa», and a catalogue code like «M4» or «W» said less than the
 *  key does.
 *    • a numbered module says «Modul N»: `modul1` → «Modul 1», `modul4` → «Modul 4»;
 *    • a combined sheet says both numbers: `modul2-3` → «Modul 2/3» (its monogram reads «2/3»);
 *    • a sub-slot says its own word — never «Modul 5-…», never a lone letter. Up to three letters
 *      it is an abbreviation and stays upper case (`modul5-pv` → «PV», `modul5-rwa` → «RWA»), a
 *      longer one is a word (`modul5-wasser` → «Wasser»). A numbered sibling keeps its number,
 *      which is what tells two waterplans apart: `modul5-wasser2` → «Wasser 2», `modul5-pv15` → «PV 15».
 *      Only the TEXT spells it out; the round chip keeps the short form («W», «W2», `planGlyph`).
 *  A key that is no module key (the Tafel, the Gebäude stack, a plan without a module) says
 *  `fallback` — the caller's own word for it — else the id. «Modul» is the copy's (`karte.planRow`).
 *
 *  Takes the CANONICAL key (lib/useObjectPlans · normModule, lib/karte/plans · planDocId); case and
 *  spaces are forgiven, a two-digit run is not guessed at (`modul12` is Modul 12). Pure. */
export function planLabel(id: string, fallback = ''): string {
  const key = id.trim().toLowerCase().replace(/\s+/g, '')
  const say = (m: string) => appConfig.copy.karte.planRow.replace('{m}', m)
  const range = /^modul(\d+)[-_/](\d+)$/.exec(key)
  if (range) return say(`${range[1]}/${range[2]}`)
  const sub = subSlot(key)
  if (sub) {
    const cased = sub.word.length <= 3 ? sub.word.toUpperCase() : sub.word[0].toUpperCase() + sub.word.slice(1)
    return sub.num ? `${cased} ${sub.num}` : cased
  }
  const single = /^modul(\d+)$/.exec(key)
  if (single) return say(single[1])
  return fallback || id
}

/** The Tafel, its photo sheets and the Gebäude under the interface's own names: the bundled catalogue
 *  (data/demoIncident) is German. Every other document is the station's and keeps its name. */
export function namedSurface(p: PlanDocument): PlanDocument {
  const { tafel, building } = appConfig.copy
  if (p.id === TAFEL_ID) return { ...p, code: tafel.name, title: tafel.blank }
  // a Tafel photo page's own sheet (lib/tafelPhoto · photoPlanDocs): the page keeps the title it has
  if (p.photo) return { ...p, code: `${tafel.name} · ${p.title}` }
  if (p.id === GEBAEUDE_PLAN_ID) return { ...p, code: building.title, title: building.title }
  return p
}

/** a sub-slot key's word and sibling number: `modul5-wasser2` → { word: 'wasser', num: '2' } */
function subSlot(key: string): { word: string; num: string } | null {
  const m = /^modul\d+-([a-zäöü]+)(\d*)$/i.exec(key)
  return m ? { word: m[1].toLowerCase(), num: m[2] } : null
}

/** the glyph a plan item renders: a monogram (1…/2/3, PV, W1) for modules,
 *  otherwise an icon (the doc's own, falling back to the easel for the blank Tafel, the doc otherwise). */
export function planGlyph(doc: PlanDocument): { mono: string } | { icon: string } {
  // a combined sheet (e.g. id "modul2-3" / "modul23" from a "Modul 2-3.pdf") shows the
  // fractional "2/3" monogram; a single module shows the bare number ("2" — the M prefix
  // added nothing and crowded the narrow phone bar items).
  const range = /^modul(\d+)[-_/](\d+)/i.exec(doc.id)
  if (range) return { mono: `${range[1]}/${range[2]}` }
  // a Modul-5-style sub-slot: its SHORT form as the chip — NOT the bare «5» the digit rule below
  // would give. An abbreviation stays whole («PV», «RWA»), a word gives its initial («W» for
  // Wasser); a numbered sibling keeps its number («W1», «W2», «PV15»), so the collapsed rail
  // still tells two waterplans apart (owner, 27.10.2026: «keep W1/W2» — only the TEXT spells the
  // word out, `planLabel`).
  const sub = subSlot(doc.id.toLowerCase())
  if (sub) return { mono: `${sub.word.length <= 3 ? sub.word : sub.word[0]}${sub.num}`.toUpperCase() }
  const m = /^modul(\d+)/i.exec(doc.id)
  if (m) return { mono: m[1] }
  // The merged «Gebäude» tile (outline picker ⇄ floor stack) carries its glyph as DATA — the
  // storey icon once a stack exists, the footprint while it does not, which is how the rail says
  // whether there is a stack without being opened. See lib/useObjectPlans · railPlanTiles.
  if (doc.floorStack) return { icon: doc.icon ?? 'floors' } // Gebäude floor-stack: stacked-floors icon, not a bare "G"
  if (doc.id === 'tafel') return { icon: doc.icon ?? 'easel' }
  return { icon: doc.icon ?? 'doc' }
}

/** The letter count of the widest monogram chip a rail holds, for its `data-mono-max` (the
 *  expanded glyph column is sized to it, 05-navrail.css). A fraction («2/3») or an icon does not
 *  count; under 2 letters → undefined, the 26px column an icon needs. Used by the Einsatz's
 *  NavRail and the Karte's rail alike. */
export function railMonoMax(docs: readonly PlanDocument[]): number | undefined {
  const n = docs.reduce((n, d) => { const g = planGlyph(d); return 'mono' in g && !g.mono.includes('/') ? Math.max(n, g.mono.length) : n }, 0)
  return n > 1 ? n : undefined
}

/** the digit(s) that address this plan doc from the keyboard — the numbers in its rail glyph.
 *  A single module ("2") → [2]; a combined sheet ("2/3") → [2, 3] (either digit opens it); a
 *  sub-slot ("PV"), the Tafel and the merged Gebäude tile carry no number → [] (reach them by
 *  stepping the nav with Cmd+[ / Cmd+]). Keeps the digit→module map in lockstep with planGlyph. */
export function moduleNumbers(doc: PlanDocument): number[] {
  // A sub-slot answers to no digit — and a NUMBERED one ("modul5-wasser2") must not answer to
  // its sheet number either: that 2 is the second waterplan, not Modul 2.
  if (/^modul\d+-\D/i.test(doc.id)) return []
  // …and the digit is the SHOWN building's sheet, never another one's that still carries marks
  if (isOtherBuildingSheet(doc.id)) return []
  const g = planGlyph(doc)
  if (!('mono' in g)) return []
  const nums = g.mono.match(/\d+/g)
  return nums ? nums.map(Number) : []
}

/** What the phone bar's ONE folded «Pläne» tile stands for (18.09.2026).
 *
 *  A phone bar has room for a handful of tiles, and a station with four modules plus a Gebäude
 *  had eleven — so the bar scrolled, and the destinations past the fade could not be recognised
 *  at all. The plan documents fold into one tile that WEARS the loaded document's own glyph (the
 *  mono chip «1»/«RWA», the floor stack, the Tafel's easel) and is worded «Pläne»: the glyph
 *  carries the recognition, the word carries the destination.
 *
 *  ⚠️ No sub-label. It used to stack chip + «Pläne» + the document code into a 46px tile, three
 *  lines of type where every other tile has one glyph and one word (field report 18.09.). The
 *  code survives in the tile's aria-label, which is where a reader who cannot see the glyph
 *  needs it. */
export interface FoldedPlans {
  /** the document a first tap opens — the active/last-used one, else the first in the list.
   *  It is also the tile's GLYPH, so `target.code` is all a label ever needs from it. */
  target: PlanDocument
  /** more than one document, so there is something for a chooser to choose BETWEEN. With one
   *  document a second tap and a hold do nothing: a list of one answers no question. */
  many: boolean
}

/** Fold every plan document into the single phone tile. `null` = no documents at all, which is
 *  the rail's existing empty state: no tile and no separator, rather than a tile that opens
 *  nothing. */
export function foldPlanTiles(docs: PlanDocument[], activeId: string): FoldedPlans | null {
  if (docs.length === 0) return null
  // `activeId` is the plan the workspace already tracks, and it survives a trip to the Karte —
  // so «last used» needs no store of its own. An id that no longer resolves (the object was
  // switched) falls back to the first document instead of showing a code for nothing.
  const target = docs.find((d) => d.id === activeId) ?? docs[0]
  return { target, many: docs.length > 1 }
}

/**
 * One stop of ⌘[ / ⌘] — the flat order the rail is read in, top to bottom.
 *
 * Every SURFACE is a stop, on both layouts: Anwesenheit and Material are ordinary separate
 * pages everywhere (they were briefly tabs of the Rapport on a folded phone, 18.09.2026, and
 * that was reverted the same day). What the fold changes is only the ORDER, because it changes
 * what the rail looks like: the phone bar's fifth tile is the Rapport, and it is the door to the
 * group Anwesenheit and Material now hang off — so the step walks Rapport → Anwesenheit →
 * Material, the order of that tile's own chooser (components/GroupChooser). The vertical rail still
 * shows Anwesenheit and Material as tiles above the Rapport, and steps in that order.
 */
export type NavStop =
  | { mode: 'plans'; planId: string }
  | { mode: 'map' | 'checklists' | 'atemschutz' | 'anwesenheit' | 'mittel' | 'rapport' }

export function navStops(planIds: string[], phoneFold: boolean): NavStop[] {
  const group: NavStop[] = phoneFold
    ? [{ mode: 'rapport' }, { mode: 'anwesenheit' }, { mode: 'mittel' }]
    : [{ mode: 'anwesenheit' }, { mode: 'mittel' }, { mode: 'rapport' }]
  return [
    { mode: 'map' },
    ...planIds.map((planId): NavStop => ({ mode: 'plans', planId })),
    { mode: 'checklists' },
    { mode: 'atemschutz' },
    ...group,
  ]
}
