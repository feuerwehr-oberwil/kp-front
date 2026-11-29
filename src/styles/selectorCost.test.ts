// Selector shapes that make a slow phone restyle the whole page, held as a static count (perf
// sweep 27.11.2026). Measured in Chromium at 390×844, CPU ÷4: ONE rule of the shape
// «a `:has()` on an ancestor, over a subject with no class of its own» –
//   .modalStack.is-kb:has(.teamSearch input:focus) .stack > :not(:has(> .team))
// – turned every key typed into the Meldung composer into a recalc of ~890 elements (~30 ms),
// though no Trupp form was open. The same rule with a class on its subject (`.stack >
// .searchHides`) costs nothing measurable: Blink then restyles only the elements that carry it.
// A new rule of the shape fails here; name the subject by a class instead.
// A SECOND shape (29.11.2026, the KP phone's Rapport tab): «a sibling combinator over a subject
// with nothing to key on» – `.status > * + *`, or inside a `:not()`, `X:not([data-tab] ~ *)`.
// Blink kept seven such rules in one shared invalidation set that restyled every element below a
// parent that got a child: each surface switch restyled the whole page (~950 elements on a phone
// Rapport, ~750 on the Checkliste; Chromium trace, invalidation tracking). In the trace that set
// held the sibling rules whose left side has no class, id or attribute (`* + *`, `i + *`) or a
// structural pseudo-class (`:not(:last-child) + *`), and any sibling inside `:not()`; a `+ *` after
// a plain class (`.label + *`) was not in it. Name the subject (`:where(…)` keeps the
// specificity), or say `:not(:first-child)` for `* + *`.
import { globSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/** the top-level pieces of `s` split at any character in `seps`, outside (…) and […] */
function splitTop(s: string, seps: string): string[] {
  const out: string[] = []
  let depth = 0, cur = ''
  for (const ch of s) {
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    if (depth === 0 && seps.includes(ch)) { out.push(cur); cur = ''; continue }
    cur += ch
  }
  out.push(cur)
  return out.map((p) => p.trim()).filter(Boolean)
}

/** Whether a compound selector names something Blink can key an invalidation on: a class, id,
 *  attribute or tag outside `:not()` / `:has()`. A `:global()`, `:is()` or `:where()` keys it when
 *  EVERY alternative does – `:where(span, *)` still matches anything. */
function keyed(compound: string): boolean {
  let s = compound
  // drop the arguments of the pseudo-classes that do not key the subject
  for (let prev = ''; prev !== s;) { prev = s; s = s.replace(/:(?:not|has)\((?:[^()]|\([^()]*\))*\)/g, '') }
  const list = /:(?:global|is|where|-webkit-any)\(((?:[^()]|\([^()]*\))*)\)/g
  if ([...s.matchAll(list)].some((m) => splitTop(m[1], ',').every(keyed))) return true
  return /[.#[]|^[a-z]/i.test(s.replace(list, '').replace(/::?[a-z-]+(\([^()]*\))?/gi, ''))
}

/** Whether one complex selector has a `:has()` in a compound before its subject, and a subject
 *  that is not keyed. */
export function restylesWholePage(selector: string): boolean {
  const compounds = splitTop(selector.replace(/\s*([>+~])\s*/g, ' ').replace(/\s+/g, ' '), ' ')
  if (compounds.length < 2) return false
  const subject = compounds[compounds.length - 1]
  return compounds.slice(0, -1).some((c) => c.includes(':has(')) && !keyed(subject)
}

/** the complex selectors nested in `selector`'s `:not()`, `:is()`, `:where()` and `:has()` */
function nested(selector: string): string[] {
  const out: string[] = []
  for (const m of selector.matchAll(/:(?:not|is|where|has|-webkit-any)\(/g)) {
    let depth = 1, i = m.index + m[0].length
    const from = i
    for (; i < selector.length && depth > 0; i++) depth += selector[i] === '(' ? 1 : selector[i] === ')' ? -1 : 0
    out.push(...splitTop(selector.slice(from, i - 1), ','))
  }
  return out
}

/** Whether a compound gives Blink a sibling key: a class, id or attribute of its own (outside
 *  `:not()` / `:has()`), and no structural pseudo-class, whose matching moves with every insertion. */
function siblingKey(compound: string): boolean {
  if (/:(?:first|last|only)-child|:nth-/.test(compound)) return false
  let s = compound
  for (let prev = ''; prev !== s;) { prev = s; s = s.replace(/:(?:not|has)\((?:[^()]|\([^()]*\))*\)/g, '') }
  return /[.#[]/.test(s)
}

/** Whether a `+` or `~` stands before a compound that is not keyed – where the compound before it
 *  gives no sibling key, or anywhere inside a nested selector (`:not()`, `:is()`, `:has()` …). */
export function siblingOverUniversal(selector: string, inside = false): boolean {
  const tokens = splitTop(selector.replace(/\s*([>+~])\s*/g, ' $1 ').replace(/\s+/g, ' '), ' ')
  const here = tokens.some((t, i) => (t === '+' || t === '~') && i + 1 < tokens.length && !keyed(tokens[i + 1])
    && (inside || i === 0 || !siblingKey(tokens[i - 1])))
  return here || nested(selector).some((n) => siblingOverUniversal(n, true))
}

/** every complex selector of a stylesheet (comments and at-rule preludes left out) */
function selectors(raw: string): string[] {
  const css = raw.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...css.matchAll(/([^{};]+)\{/g)]
    .map((m) => m[1].trim())
    .filter((p) => p && !p.startsWith('@'))
    .flatMap((p) => splitTop(p, ','))
}

describe('restylesWholePage', () => {
  it('finds the shape the composer paid for, and only that', () => {
    expect(restylesWholePage('.modalStack:global(.is-kb):has(.teamSearch input:focus) .stack > :not(:has(> .team))')).toBe(true)
    expect(restylesWholePage('.stack:has(.teamSearch input:focus) > *')).toBe(true)
    expect(restylesWholePage('.a:has(.x)\n  .b > :not(.c)')).toBe(true) // a line break is a combinator too
    expect(restylesWholePage('.modalStack:global(.is-kb):has(.teamSearch input:focus) .stack > .searchHides')).toBe(false)
    expect(restylesWholePage('.modalStack:global(.is-kb):has(.teamSearch input:focus) .modalFoot')).toBe(false)
    expect(restylesWholePage(':root:has(.ml) .toaster')).toBe(false)
    expect(restylesWholePage('.wb:has(.x) :is(.a, .b)')).toBe(false)
    expect(restylesWholePage('.stack > :not(:has(> .team))')).toBe(false) // no :has() above the subject
  })
})

describe('no stylesheet restyles the whole page from a :has()', () => {
  it('has no rule of the shape', () => {
    const found = globSync('src/**/*.css', { cwd: process.cwd() }).sort()
      .flatMap((f) => selectors(readFileSync(f, 'utf8')).filter(restylesWholePage).map((s) => `${f}: ${s}`))
    expect(found).toEqual([])
  })
})

describe('siblingOverUniversal', () => {
  it('finds a universal subject behind a sibling combinator, at any depth', () => {
    expect(siblingOverUniversal('.status > * + *')).toBe(true)
    expect(siblingOverUniversal('.name:not(:last-child) + *')).toBe(true)
    expect(siblingOverUniversal('.legend i + *')).toBe(true)
    expect(siblingOverUniversal('.body[data-phone-tab="w"] [data-tab="w"]:not([data-tab="w"] ~ *, :has([data-tab="w"]) ~ *)')).toBe(true)
    expect(siblingOverUniversal('.status > :where(:not(:first-child))')).toBe(false)
    expect(siblingOverUniversal('.legend i + :where(i)')).toBe(false)
    expect(siblingOverUniversal('.status > * + :where(span, *)')).toBe(true) // one universal alternative is enough
    expect(siblingOverUniversal('[data-tab="w"]:not([data-tab="w"] ~ :where([data-tab="w"]))')).toBe(false)
    expect(siblingOverUniversal('.ml-row ~ .ml-row')).toBe(false)
    expect(siblingOverUniversal('.row > .label + *')).toBe(false) // a plain class before it keys it
    expect(siblingOverUniversal(':nth-child(2n+1)')).toBe(false) // a `+` inside an argument is no combinator
  })
})

describe('no stylesheet keeps a sibling combinator over a universal subject', () => {
  it('has no rule of the shape', () => {
    const found = globSync('src/**/*.css', { cwd: process.cwd() }).sort()
      .flatMap((f) => selectors(readFileSync(f, 'utf8')).filter((x) => siblingOverUniversal(x)).map((s) => `${f}: ${s}`))
    expect(found).toEqual([])
  })
})
