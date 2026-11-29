// THE contrast floor of the palette (23.10.2026, sweep G.4–G.6). 01-tokens.css is parsed for both
// themes and every pair below is measured with the WCAG 2 formula, so a token tweak that drops a
// text colour under AA fails here instead of in a field report. Three tokens had drifted under it
// unnoticed (--ink-faint in both themes, day --amber-strong, white on amber) – 12 of the 60 most
// common text pairs.
//
// The pairs, and the floor each one is held to:
//   · the three ink tiers on --surface (sheets, cards), --canvas-bg (the stage) and --glass (the
//     bars and panels, composited over --map-bg)                                        4.5
//   · --ink-faint stays a visible step under --ink-dim (≥ 1.25× its contrast)
//   · a word on a fill: --on-btn-primary on --btn-primary, --on-accent-ink on --ink-fill, --on-here
//     on --here-fill (the «on» pill), --on-fill on --blue, --on-amber on --amber, --surface on
//     --ink-faint (a grey badge)                                                             4.5
//   · the «where you are» pill (--here-fill) against the rails' glass                     2
//   · a «strong» hue on its own 16 % tint over --surface (the ÜBUNG badge, the overdue «Kontakt»,
//     the selected chip), and the green one over the Einsatz card's grey tile (13-incident ·
//     .ip-card: its «Gespeichert» pill, 4.05:1 by day until hill climb r35)                   4.5
//   · a «strong» hue as plain text on --surface, --canvas-bg and --glass, and on its own 12 % tint
//     (the «Kontakt fällig» clock, the GPS table's «veraltet», the Checkliste's timing tag – they
//     wore the plain hue at 2.3–4.0:1 by day until the sweep of 09.11.2026, UI.2)             4.5
//   · --on-fill on --green-fill and --red-fill – the green «go» button, the red rec buttons, the
//     running chip (24.10.2026, sweep Q1: white on the day --green / --red was 4.4 and 4.2)  4.5
// It also holds the ONE primary (sweep G.2): a control is never filled with --ink – the near-white
// glare at night that --btn-primary exists to avoid. A filled control with a label uses
// --btn-primary / --on-btn-primary; --ink stays for dots, swatches and ticks (rules with no text colour).
// The same guard keeps a labelled green/red fill on --green-fill / --red-fill: the plain hues stay
// for dots, lamps and edges, which carry no word.
// And a hue as a word or a small glyph is its -strong tier: no rule sets `color:` to a plain --red,
// --green, --amber or --blue unless its role is listed below as one that passes.
import { globSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const TOKENS = readFileSync('src/styles/01-tokens.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** the declarations of the first block opened by `head` (blocks in 01-tokens.css do not nest) */
function block(head: string): Map<string, string> {
  const start = TOKENS.indexOf(head)
  if (start < 0) throw new Error(`no block ${head}`)
  const body = TOKENS.slice(TOKENS.indexOf('{', start) + 1, TOKENS.indexOf('\n}', start))
  return new Map([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]))
}

const DAY = block(':root {')
const NIGHT = new Map([...DAY, ...block(':root[data-theme="night"] {')])
const THEMES = { day: DAY, night: NIGHT } as const
type Theme = keyof typeof THEMES

type Rgba = [r: number, g: number, b: number, a: number]

/** a token's colour in a theme, following var() chains; only hex and rgba() are expected here */
function colour(theme: Theme, token: string): Rgba {
  const raw = THEMES[theme].get(token)
  if (raw === undefined) throw new Error(`${token} is not declared`)
  const ref = /^var\((--[\w-]+)\)$/.exec(raw)
  if (ref) return colour(theme, ref[1])
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(raw)
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map(c => c + c).join('') : hex[1]
    return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)).concat(1) as Rgba
  }
  const rgba = /^rgba?\(([^)]+)\)$/.exec(raw)
  if (rgba) {
    const [r, g, b, a = 1] = rgba[1].split(',').map(Number)
    return [r, g, b, a]
  }
  throw new Error(`${token}: cannot read «${raw}»`)
}

/** `fg` laid over `bg` at `share` (alpha × share), the way a tint or a translucent glass lands */
const over = ([r, g, b, a]: Rgba, [R, G, B]: Rgba, share = 1): Rgba => {
  const k = a * share
  return [r * k + R * (1 - k), g * k + G * (1 - k), b * k + B * (1 - k), 1]
}

const luminance = ([r, g, b]: Rgba) => {
  const lin = (v: number) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

const contrast = (a: Rgba, b: Rgba) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** the backgrounds an ink tier stands on, solid */
const grounds = (t: Theme) => ({
  surface: colour(t, '--surface'),
  canvas: colour(t, '--canvas-bg'),
  glass: over(colour(t, '--glass'), colour(t, '--map-bg')),
})

const round = (n: number) => Math.round(n * 100) / 100

const RAIL = readFileSync('src/styles/04b-rail.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** the text colour 04b-rail.css gives the rule whose selector is exactly `selector` – a token, or
 *  a token mixed into transparent (`color-mix(in srgb, var(--t) N%, transparent)`) */
function railKey(theme: Theme, selector: string): Rgba {
  const rule = [...RAIL.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, sel]) => sel.trim() === selector)
  const value = rule && /(?:^|[;\s])color\s*:\s*([^;]+);/.exec(rule[2])?.[1].trim()
  if (!value) throw new Error(`04b-rail.css: no colour for ${selector}`)
  const token = /^var\((--[\w-]+)\)$/.exec(value)
  if (token) return colour(theme, token[1])
  const mix = /^color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, transparent\)$/.exec(value)
  if (!mix) throw new Error(`04b-rail.css: cannot read «${value}» (${selector})`)
  const [r, g, b, a] = colour(theme, mix[1])
  return [r, g, b, a * Number(mix[2]) / 100]
}

describe('token contrast (WCAG AA)', () => {
  it('measures what it says', () => {
    expect(round(contrast([0, 0, 0, 1], [255, 255, 255, 1]))).toBe(21)
    // the sweep's hand-computed number for the old night --ink-faint on --surface
    expect(round(contrast([0x76, 0x82, 0x9a, 1], [0x23, 0x2c, 0x3a, 1]))).toBe(3.64)
  })

  for (const theme of ['day', 'night'] as const) {
    describe(theme, () => {
      it('the ink tiers read on every ground', () => {
        const low: string[] = []
        for (const ink of ['--ink', '--ink-dim', '--ink-faint']) {
          for (const [name, bg] of Object.entries(grounds(theme))) {
            const c = contrast(colour(theme, ink), bg)
            if (c < 4.5) low.push(`${ink} on ${name}: ${round(c)}`)
          }
        }
        expect(low).toEqual([])
      })

      it('--ink-faint stays a visible step under --ink-dim', () => {
        const bg = colour(theme, '--surface')
        const dim = contrast(colour(theme, '--ink-dim'), bg)
        const faint = contrast(colour(theme, '--ink-faint'), bg)
        expect(dim / faint).toBeGreaterThanOrEqual(1.25)
      })

      it('a word on a fill reads', () => {
        const pairs: [fg: string, bg: string, floor: number][] = [
          ['--on-btn-primary', '--btn-primary', 4.5],
          ['--on-accent-ink', '--ink-fill', 4.5],
          ['--on-here', '--here-fill', 4.5],
          ['--on-fill', '--blue', 4.5],
          ['--on-amber', '--amber', 4.5],
          ['--surface', '--ink-faint', 4.5],
          ['--on-fill', '--green-fill', 4.5],
          ['--on-fill', '--red-fill', 4.5],
        ]
        const low = pairs
          .map(([fg, bg, floor]) => [fg, bg, floor, contrast(colour(theme, fg), colour(theme, bg))] as const)
          .filter(([, , floor, c]) => c < floor)
          .map(([fg, bg, floor, c]) => `${fg} on ${bg}: ${round(c)} < ${floor}`)
        expect(low).toEqual([])
      })

      // «where you are» is a PLACE in the bar, so the pill itself has to stand off the rail's glass –
      // at night the raised --ink-fill did not (1.4:1, hill climb r13)
      it('the «where you are» pill stands off the rail', () => {
        expect(contrast(colour(theme, '--here-fill'), grounds(theme).glass)).toBeGreaterThanOrEqual(2)
      })

      it('a strong hue reads on its own 16 % tint', () => {
        const low: string[] = []
        for (const hue of ['red', 'amber', 'blue', 'green']) {
          const tint = over(colour(theme, `--${hue}`), colour(theme, '--surface'), 0.16)
          const c = contrast(colour(theme, `--${hue}-strong`), tint)
          if (c < 4.5) low.push(`--${hue}-strong on --${hue}-16: ${round(c)}`)
        }
        expect(low).toEqual([])
      })

      // a hue as TEXT is its -strong tier wherever a word stands: bare on a sheet, the stage or a
      // bar, and on the hue's 12 % tag tint (Checklists.module · .cl-when)
      it('a strong hue reads as plain text', () => {
        const low: string[] = []
        for (const hue of ['red', 'amber', 'green']) {
          const text = colour(theme, `--${hue}-strong`)
          const tag = over(colour(theme, `--${hue}`), colour(theme, '--surface'), 0.12)
          for (const [name, bg] of Object.entries({ ...grounds(theme), [`--${hue}-12`]: tag })) {
            const c = contrast(text, bg)
            if (c < 4.5) low.push(`--${hue}-strong on ${name}: ${round(c)}`)
          }
        }
        expect(low).toEqual([])
      })

      // the rails' shortcut letter (04b-rail · .rail-key) in the tile's corner, on every state of
      // the tile under it: white on the view bar's light-blue «Ebenen» wash was unreadable (owner
      // shot 18.11.2026, «B»). The letter's colour per tile is READ from 04b-rail.css (`railKey`),
      // so a rule that goes back to the ink tile's white fails here. --press and --sel-wash are
      // color-mix() tokens, laid on by hand. A DISABLED tile is not held here: its letter wears the
      // glyph's --ink and the button's --disabled opacity dims both alike (2.75:1 by day, like the
      // glyph – WCAG 1.4.11 exempts an inactive control).
      it('the rail\'s corner letter reads on every tile state', () => {
        const glass = grounds(theme).glass
        const hover = over(colour(theme, '--hover'), glass)
        const press = (bg: Rgba) => over(colour(theme, '--ink'), bg, 0.09)
        const wash = over(colour(theme, '--blue'), glass, 0.14)
        const resting = railKey(theme, '.rail-key')
        const inkTile = railKey(theme, ':is(.nav-item, .vrail-tool).on .rail-key')
        const washTile = railKey(theme, '.vrail-nbtn.on .rail-key')
        const states: [state: string, letter: Rgba, tile: Rgba][] = [
          ['resting', resting, glass],
          ['hovered', resting, hover],
          ['pressed', resting, press(hover)],
          ['ink tile', inkTile, colour(theme, '--here-fill')],
          ['ink tile hovered', inkTile, colour(theme, '--here-fill-hover')],
          ['wash tile', washTile, wash],
          ['wash tile pressed', washTile, press(wash)],
        ]
        const low = states.map(([state, fg, bg]) => [state, contrast(over(fg, bg), bg)] as const)
          .filter(([, c]) => c < 3).map(([state, c]) => `${state}: ${round(c)}`)
        expect(low).toEqual([])
      })

      // «Gespeichert» on the Einsatz card (13-incident · .ip-card-pill.ip-status-synced). The card's
      // tile is `color-mix(--ink 4 %, --fill-soft)` over the menu's --surface; laid on in turn it
      // lands within a level of the measured pixel (#ebeaec by day).
      it('«Gespeichert» reads on the Einsatz card', () => {
        const tile = over(colour(theme, '--fill-soft'), over(colour(theme, '--ink'), colour(theme, '--surface'), 0.04))
        const pill = over(colour(theme, '--green'), tile, 0.16)
        expect(round(contrast(colour(theme, '--green-strong'), pill))).toBeGreaterThanOrEqual(4.5)
      })
    })
  }
})

/** every CSS rule that fills with `var(<token>)` AND sets a text colour – a label on that fill */
function labelledFills(token: string): string[] {
  const fill = new RegExp(`(?:^|[;\\s])background(?:-color)?\\s*:\\s*var\\(${token}\\)\\s*(?:;|$)`)
  const offenders: string[] = []
  for (const file of globSync('src/**/*.css').sort()) {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (fill.test(body) && /(?:^|[;\s])color\s*:/.test(body)) offenders.push(`${file}: ${selector.trim()}`)
    }
  }
  return offenders
}

describe('one primary', () => {
  it('no control is filled with --ink', () => {
    expect(labelledFills('--ink'), 'a filled control wears --btn-primary / --on-btn-primary (01-tokens)').toEqual([])
  })
})

describe('labelled green / red fills', () => {
  it('a word on green or red stands on --green-fill / --red-fill', () => {
    expect([...labelledFills('--green'), ...labelledFills('--red')], 'use --green-fill / --red-fill (01-tokens)').toEqual([])
  })
})

/** every `color:` declaration's whole value (any case, `!important` and all) – not `border-color` or
 *  `background-color`, whose name has a `-` before it */
const COLOR_DECL = /(?:^|[;{\s])color\s*:([^;{}]*)/gi
/** a plain state hue anywhere in that value – the value itself, a var() fallback
 *  (`var(--x, var(--blue))`), a function (`color-mix(in srgb, var(--blue) 100%, white)`); the token
 *  function name is not case-sensitive, the token name is, and `--blue-strong` is not `--blue` */
const PLAIN_HUE_REF = /[vV][aA][rR]\(\s*--(red|green|amber|blue)\s*[,)]/g
/** the plain hues one `color:` declaration names, each once, in order */
const plainHues = (css: string) => [...css.matchAll(COLOR_DECL)]
  .flatMap(m => [...new Set([...m[1].matchAll(PLAIN_HUE_REF)].map(r => r[1]))])

/** every such declaration, as `file: selector · hue` – one entry per declaration – and, per file, how
 *  many the plain text holds, so a rule the selector scan cannot see (CSS nesting) still shows up */
function plainHueText(): { found: string[]; unseen: string[] } {
  const found: string[] = []
  const unseen: string[] = []
  for (const file of globSync('src/**/*.css').sort()) {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    let seen = 0
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      for (const hue of plainHues(body)) {
        found.push(`${file}: ${selector.trim().replace(/\s+/g, ' ')} · ${hue}`)
        seen++
      }
    }
    if (plainHues(css).length !== seen) unseen.push(file)
  }
  return { found, unseen }
}

// The plain hue as a colour that PASSES in its role. Day contrast on its real ground (UI sweep
// 29.11.2026, round 2: the Anwesenheit's «Zeiten» was 3.7:1, the Tafel's ➘ 4.4:1, before they took
// the -strong tier). A glyph of 20px and more is held to 3:1 (WCAG 1.4.11), like large text.
// Plain --blue is 4.6:1 on --surface and the day --glass (they are the same white) and clears 4.5
// there even as a word; it is 4.1:1 on --canvas-bg and 4.0–4.2:1 on its own tints and the --blue-8
// row wash, where a word or a small glyph takes --blue-strong (UI sweep follow-ups, 29.11.2026).
// A drawing's own colour (an edit handle, a pin, a crosshair) keeps its blue (ui-conventions ·
// Text on colour). Each entry covers ONE declaration: the same selector again (in a media query,
// say) fails.
const ON_WHITE = 'on --surface / the day --glass: 4.6:1 (night 5.3)'
const PLAIN_HUE_PASSES: Record<string, string> = {
  'src/admin/admin.css: .adm-offer.blue .adm-offer-ic · blue': 'a 20px glyph on the offer\'s 7 % tint: 4.2:1',
  'src/admin/admin.css: .adm-rankmap-note > .i · blue': 'a 20px glyph on the note\'s 7 % tint: 4.2:1',
  'src/admin/planAlignment.css: .adm-align-settings .uslider · blue': 'the slider\'s fill and thumb (currentColor), no word',
  'src/components/Atemschutz.module.css: .stepInput · blue': 'the typed 28px figure on the stepper\'s --fill-soft slot: 4.2:1',
  'src/components/Atemschutz.module.css: .teamSearchWant > :global(.i) · blue': `the search glyph of the field that starts the form, ${ON_WHITE}`,
  'src/components/BuildingFloat.module.css: :global(.wb-scale-chip.arm).hazard > svg:first-child · amber':
    'the ⚠ on the lit chip\'s dark plate: 6.3:1 by day (--amber-strong would be 2.5), 3.1:1 at night beside its word',
  'src/components/GeorefMode.module.css: .cross · blue': 'a georef crosshair on the plan – a drawing\'s mark, not chrome',
  'src/components/GeorefMode.module.css: .fixedTarget · blue': 'the fixed georef crosshair on the plan – a drawing\'s mark',
  'src/components/TafelFormPage.module.css: .sig · blue': 'a written signature on the form – a drawing, not chrome',
  'src/components/karte/Karte.module.css: .glyph.ein · red': 'a 22px glyph in its 44px tile on --surface: 4.2:1',
  'src/components/karte/Karte.module.css: .glyph.pin · red': 'a 22px glyph in its 44px tile on --surface: 4.2:1',
  'src/styles/07-toolrail.css: .coord-read.aiming .cr-hint · blue': `the aiming readout's 12.5px hint, ${ON_WHITE}`,
  'src/styles/09-whiteboard.css: .pp-pin.hover · blue': 'a 22px pin over the map pane – a mark on the map',
  'src/styles/09-whiteboard.css: .pp-pin:hover · blue': 'a 22px pin over the map pane – a mark on the map',
  'src/styles/09-whiteboard.css: .pp-pin.on · blue': 'a 22px pin over the map pane – a mark on the map',
  'src/styles/09-whiteboard.css: .wb-vins · blue': 'the Plan\'s insert-a-node handle – a drawing\'s own colour',
  'src/styles/11-measure.css: .draw-lock-chip:hover · blue': `the hovered 20px padlock, ${ON_WHITE}`,
  'src/styles/11-measure.css: .draw-lock-chip.holding · blue': `the held 20px padlock, ${ON_WHITE}`,
  'src/styles/11-measure.css: .measure-insert · blue': 'the map\'s insert-a-node handle – a drawing\'s own colour',
  'src/styles/11-measure.css: .draw-grow · blue': 'the «Linie verlängern» handle – a drawing\'s own colour',
  'src/styles/11-measure.css: .node-del.tone-connect .node-del-face · blue': `the 20px paperclip on its chip, ${ON_WHITE}`,
  'src/styles/11-measure.css: .node-del.tone-unlock .node-del-face · blue': `the 20px padlock on its chip, ${ON_WHITE}`,
  'src/styles/13-incident.css: .or-dot.or-ready · green': 'a status dot ● beside the word it marks – a lamp',
  'src/styles/14-intake.css: .mp-pin · red': 'the 30px map pin with its drop shadow – a mark on the map, not chrome',
  'src/styles/18-audio.css: .ap-draft-t · blue': `a draft's 11px time, ${ON_WHITE}`,
}

describe('the plain-hue scan', () => {
  it('reads a hue behind a fallback or inside a function', () => {
    expect(plainHues('.a { color: var(--missing, var(--blue)); }')).toEqual(['blue'])
    expect(plainHues('.a { color: color-mix(in srgb, var(--blue) 100%, white); }')).toEqual(['blue'])
    expect(plainHues('.a { color: var(--red) !important }')).toEqual(['red'])
    expect(plainHues('.a { COLOR: VAR(--blue); }')).toEqual(['blue'])
    expect(plainHues('.a { color: var(--BLUE); }')).toEqual([])
  })
  it('leaves the strong tier and the other colour properties alone', () => {
    expect(plainHues('.a { color: var(--blue-strong); border-color: var(--blue); background-color: var(--red); }')).toEqual([])
  })
})

describe('a hue as text', () => {
  const { found, unseen } = plainHueText()
  const listed = Object.keys(PLAIN_HUE_PASSES)

  it('the scan sees every plain-hue colour declaration', () => {
    expect(unseen, 'a declaration outside a flat rule (CSS nesting?) – teach plainHueText to read it').toEqual([])
  })

  it('a word or a small glyph wears the -strong tier', () => {
    // each listed entry covers one declaration; the rest – and a second one of a listed rule – fail
    const rest = [...found]
    for (const rule of listed) { const i = rest.indexOf(rule); if (i >= 0) rest.splice(i, 1) }
    expect(rest, 'use --red-strong / --green-strong / --amber-strong / --blue-strong (01-tokens)').toEqual([])
  })

  // so the list only shrinks: a rule fixed or gone takes its line with it
  it('every listed rule still wears the plain hue', () => {
    expect(listed.filter(rule => !found.includes(rule))).toEqual([])
  })
})
