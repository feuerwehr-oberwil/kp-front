// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyLocale, getCopy } from './index'
import { getAdminCopy, loadAdminCopy } from './admin'

// The admin texts are a part of their own (./admin.ts): the field app must not reach them, and
// /admin must still show them in the station's language.

const SRC = join(__dirname, '..', '..')

const resolveLocal = (from: string, spec: string): string | null => {
  if (!spec.startsWith('.')) return null // a package
  const base = resolve(dirname(from), spec)
  for (const p of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
    if (/\.tsx?$/.test(p) && existsSync(p)) return p
  }
  return null // a css module, an asset, a `?worker&url`
}

/** The modules a file loads at run time: its value imports and re-exports and every `import()`
 *  (a lazy chunk is precached like the rest). Type-only imports are erased, so they do not count. */
const parsed = new Map<string, string[]>()
function runtimeImports(file: string): string[] {
  const hit = parsed.get(file)
  if (hit) return hit
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, false)
  const specs: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const c = node.importClause
      const typeOnly = !!c && (c.isTypeOnly || (!c.name && !!c.namedBindings && ts.isNamedImports(c.namedBindings)
        && c.namedBindings.elements.length > 0 && c.namedBindings.elements.every((e) => e.isTypeOnly)))
      if (!typeOnly && ts.isStringLiteral(node.moduleSpecifier)) specs.push(node.moduleSpecifier.text)
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly && ts.isStringLiteral(node.moduleSpecifier)) {
      specs.push(node.moduleSpecifier.text)
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [arg] = node.arguments
      if (arg && ts.isStringLiteralLike(arg)) specs.push(arg.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  const out = specs.flatMap((s) => resolveLocal(file, s) ?? [])
  parsed.set(file, out)
  return out
}

/** Every module reachable from `entry` (paths relative to src/), each with the module that first
 *  imported it, never walking into `stop`. */
function reachable(entry: string, stop?: string): Map<string, string | null> {
  const seen = new Map<string, string | null>()
  const todo: [string, string | null][] = [[join(SRC, entry), null]]
  while (todo.length) {
    const [f, from] = todo.pop()!
    const rel = relative(SRC, f).replaceAll('\\', '/')
    if (rel === stop || seen.has(rel)) continue
    seen.set(rel, from)
    for (const next of runtimeImports(f)) todo.push([next, rel])
  }
  return seen
}

/** «main.tsx → … → `rel`»: how the walk got there, for the failure message. */
function chain(graph: Map<string, string | null>, rel: string): string {
  const path = [rel]
  for (let at = graph.get(rel); at; at = graph.get(at)) path.unshift(at)
  return path.join(' → ')
}

const isAdminCopy = (rel: string) => /^config\/copy\/(\w+\/)?admin\.ts$/.test(rel)

describe('the field app never loads the admin texts', () => {
  it('nothing reachable from main.tsx, outside the admin entry, is an admin copy module', () => {
    const field = reachable('main.tsx', 'admin/AdminApp.tsx')
    expect(field.has('config/copy/de.ts')).toBe(true) // the walk does reach the copy
    expect([...field.keys()].filter(isAdminCopy).map((rel) => chain(field, rel))).toEqual([])
  }, 30_000) // parses the field graph with the TS compiler – ~2 s idle, more on a loaded box

  it('the admin entry does reach them', () => {
    expect([...reachable('admin/AdminApp.tsx').keys()].filter(isAdminCopy).sort()).toEqual([
      'config/copy/admin.ts', 'config/copy/de/admin.ts', 'config/copy/en/admin.ts', 'config/copy/fr/admin.ts', 'config/copy/it/admin.ts',
    ])
  }, 30_000)
})

describe('the admin texts follow the station language', () => {
  afterEach(async () => {
    await applyLocale('de-CH')
    await loadAdminCopy()
  })

  it('German by default, beside the field catalogue', () => {
    expect(getAdminCopy().admin.shell.verwaltung).toBe('Verwaltung')
    expect(getAdminCopy().modes.map).toBe(getCopy().modes.map)
  })

  it('a French station gets the French admin part', async () => {
    await applyLocale('fr-CH')
    await loadAdminCopy()
    expect(getAdminCopy().admin.shell.verwaltung).toBe('Administration')
    expect(getAdminCopy().modes.map).toBe(getCopy().modes.map)
  })

  it('follows a catalogue that lands after the admin rendered (boot budget passed)', async () => {
    await loadAdminCopy()
    expect(getAdminCopy().admin.shell.verwaltung).toBe('Verwaltung')
    await applyLocale('fr')
    await vi.waitFor(() => expect(getAdminCopy().admin.shell.verwaltung).toBe('Administration'))
    expect(getAdminCopy().modes.map).toBe('Carte')
  })

  it('stays German when its overlay cannot load', async () => {
    vi.resetModules()
    let tried = 0
    // the load the catalogue change starts is the only one: a second import of the mocked overlay
    // got the real module here (vitest, after resetModules)
    vi.doMock('./it/admin', () => ({ get adminCopy(): never { tried++; throw new Error('offline') } }))
    try {
      const index = await import('./index')
      const admin = await import('./admin')
      await index.applyLocale('it')
      await vi.waitFor(() => expect(tried).toBe(1))
      await new Promise((r) => setTimeout(r, 0))
      expect(index.getCopy().modes.map).not.toBe('Karte') // the field catalogue is Italian
      expect(admin.getAdminCopy().admin.shell.verwaltung).toBe('Verwaltung')
    } finally {
      vi.doUnmock('./it/admin')
      vi.resetModules()
    }
  })

  it('follows the language actually shown: German admin texts when the field overlay fell back', async () => {
    vi.resetModules()
    vi.doMock('./fr', () => { throw new Error('offline') })
    try {
      const index = await import('./index')
      const admin = await import('./admin')
      await index.applyLocale('fr')
      await admin.loadAdminCopy()
      expect(admin.getAdminCopy().admin.shell.verwaltung).toBe('Verwaltung')
    } finally {
      vi.doUnmock('./fr')
      vi.resetModules()
    }
  })
})
