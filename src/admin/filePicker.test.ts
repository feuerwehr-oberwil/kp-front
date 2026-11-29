// Every admin file input stays RENDERED: iOS Safari opens no file chooser for an input that is
// `display: none`, so `input.click()` from the button beside it is a silent no-op on the iPad the
// Kommandant fills /admin in with (UI sweep 29.11.2026). An input opened by a button wears
// 02-base · `.file-picker`, out of the tab order and the accessibility tree – the button is the
// control. (`.adm-file-hidden` / `.adm-brand-file` are the other rendered shape: clipped in place.)
// The inputs are found with the TypeScript parser: a regex over the tag stops at the `=>` of a ref
// callback and silently skips that input.
import { globSync, readFileSync } from 'node:fs'
import ts from 'typescript'
import { expect, it } from 'vitest'

/** every `<input type="file" …>` in the admin's modules, as attribute name → source text */
function fileInputs() {
  const found: { at: string; attrs: Map<string, string> }[] = []
  for (const f of globSync('src/admin/**/*.tsx').filter(p => !p.endsWith('.test.tsx'))) {
    const src = ts.createSourceFile(f, readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node: ts.Node) => {
      if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(src) === 'input') {
        const attrs = new Map(node.attributes.properties.filter(ts.isJsxAttribute)
          .map(a => [a.name.getText(src), a.initializer?.getText(src) ?? 'true']))
        if (attrs.get('type') === '"file"') found.push({ at: `${f}:${src.getLineAndCharacterOfPosition(node.pos).line + 1}`, attrs })
      }
      ts.forEachChild(node, visit)
    }
    visit(src)
  }
  return found
}

it('renders every admin file input: .file-picker (tabIndex -1, aria-hidden) or the clipped admin class', () => {
  const inputs = fileInputs()
  expect(inputs.length).toBeGreaterThanOrEqual(11)
  const bad = inputs.filter(({ attrs }) => {
    const cls = attrs.get('className') ?? ''
    if (/display:\s*['"]none['"]/.test(attrs.get('style') ?? '') || attrs.has('hidden')) return true
    if (/^"(adm-file-hidden|adm-brand-file)"$/.test(cls)) return false
    return !(cls === '"file-picker"' && attrs.get('tabIndex') === '{-1}' && attrs.has('aria-hidden'))
  })
  expect(bad.map(b => b.at)).toEqual([])
})
