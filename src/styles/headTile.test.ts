// The head tiles are ONE recipe in three sheets (head-tile mock, owner pick A, 29.11.2026;
// docs/ui-conventions.md · the button spec): `.head-tile` (13-incident), Atemschutz · `.headTile`,
// SurfaceControls · `.iconBtn`. Until then the Trupps tiles and the filter tiles darkened their
// edge under a pointer while the Material tile washed grey, and the Trupps edge was an inset ring.
// This pins what must stay one: the edge, the hover, and no `background` shorthand in a tile's
// hover (it resets the press wash, which those hovers outrank – `.head-tile.amber` lost it).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const SHEETS = {
  'src/styles/13-incident.css': 'head-tile',
  'src/components/Atemschutz.module.css': 'headTile',
  'src/components/SurfaceControls.module.css': 'iconBtn',
} as const

/** every innermost `selector { body }` of a sheet, comments out (an @media's rules come one by one) */
const rules = (file: string) =>
  [...readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, selector, body]) => ({ selector: selector.trim(), body: body.trim().replace(/;\s*$/, '') }))

/** the tile's base rule and the classes that ride on it (`composes: headTile`, `.iconBtnOn`, …) */
const tileRules = (file: string, tile: string) => {
  const all = rules(file)
  const riders = all.filter((r) => /^\.\w+$/.test(r.selector) && r.body.includes(`composes: ${tile}`)).map((r) => r.selector.slice(1))
  const names = new RegExp(`\\.(?:${[tile, ...riders].join('|')})(?![\\w-])`)
  return { all, base: all.find((r) => r.selector === `.${tile}`)!, hovers: all.filter((r) => names.test(r.selector) && r.selector.includes(':hover')) }
}

describe.each(Object.entries(SHEETS))('%s', (file, tile) => {
  const { base, hovers } = tileRules(file, tile)

  it('draws the edge as ONE 1px --glass-edge border, never an inset ring', () => {
    expect(base.body).toMatch(/(?:^|;)\s*border: 1px solid var\(--glass-edge\)/)
    expect(base.body).not.toMatch(/box-shadow/)
  })

  it('hovers with THE button\'s grey wash alone – the ink and the edge stay', () => {
    const plain = hovers.find((r) => r.selector.startsWith(`.${tile}:hover`))
    expect(plain?.body).toBe('background-color: var(--hover-strong)')
  })

  it('never sets the `background` shorthand or a ring in a tile\'s hover', () => {
    expect(hovers.filter((r) => /(?:^|;)\s*background:|box-shadow/.test(r.body)).map((r) => r.selector)).toEqual([])
  })
})
