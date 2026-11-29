// Every admin file input stays RENDERED: iOS Safari opens no file chooser for an input that is
// `display: none`, so `input.click()` from the button beside it is a silent no-op on the iPad the
// Kommandant fills /admin in with (UI sweep 29.11.2026). An input opened by a button wears
// 02-base · `.file-picker`, out of the tab order and the accessibility tree – the button is the
// control. (`.adm-file-hidden` / `.adm-brand-file` are the other rendered shape: clipped in place.)
// The inputs are read with the TypeScript parser – attribute VALUES, and the style object's keys
// whether written `display` or `"display"` – so neither quoting nor a ref callback's `=>` hides one.
import { globSync, readFileSync } from 'node:fs'
import ts from 'typescript'
import { expect, it } from 'vitest'

/** what a JSX attribute says: a string, a number, `true` for a bare attribute, else the expression */
function valueOf(attr: ts.JsxAttribute): string | number | boolean | ts.Expression {
  const init = attr.initializer
  if (!init) return true
  if (ts.isStringLiteral(init)) return init.text
  const expr = ts.isJsxExpression(init) ? init.expression : undefined
  if (!expr) return true
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text
  if (ts.isNumericLiteral(expr)) return Number(expr.text)
  if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(expr.operand)) return -Number(expr.operand.text)
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return true
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return false
  return expr
}

/** `style={{ display: 'none' }}` anywhere in the style expression – a branch of `busy ? {…} : …` or
 *  `x && {…}` too – with the key written as an identifier or a string literal */
function hidesByStyle(style: ReturnType<typeof valueOf> | undefined): boolean {
  if (typeof style !== 'object') return false
  let hides = false
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
      && node.name.text === 'display' && ts.isStringLiteralLike(node.initializer) && node.initializer.text === 'none') hides = true
    ts.forEachChild(node, visit)
  }
  visit(style)
  return hides
}

/** every `<input type="file" …>` in the admin's modules, with its attributes' values */
function fileInputs(sources = globSync('src/admin/**/*.tsx').filter(p => !p.endsWith('.test.tsx'))
  .map(f => ({ f, text: readFileSync(f, 'utf8') }))) {
  const found: { at: string; attrs: Map<string, ReturnType<typeof valueOf>> }[] = []
  for (const { f, text } of sources) {
    const src = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node: ts.Node) => {
      if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(src) === 'input') {
        const attrs = new Map(node.attributes.properties.filter(ts.isJsxAttribute).map(a => [a.name.getText(src), valueOf(a)]))
        if (attrs.get('type') === 'file') found.push({ at: `${f}:${src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1}`, attrs })
      }
      ts.forEachChild(node, visit)
    }
    visit(src)
  }
  return found
}

/** the inputs that break the rule, as `file:line` */
const offenders = (inputs: ReturnType<typeof fileInputs>) => inputs.filter(({ attrs }) => {
  const hidden = attrs.get('hidden')
  if (hidesByStyle(attrs.get('style')) || (hidden !== undefined && hidden !== false)) return true
  const cls = attrs.get('className')
  if (cls === 'adm-file-hidden' || cls === 'adm-brand-file') return false
  const ariaHidden = attrs.get('aria-hidden')
  return !(cls === 'file-picker' && attrs.get('tabIndex') === -1 && (ariaHidden === true || ariaHidden === 'true'))
}).map(i => i.at)

it('renders every admin file input: .file-picker (tabIndex -1, aria-hidden) or the clipped admin class', () => {
  const inputs = fileInputs()
  expect(inputs.length).toBeGreaterThanOrEqual(11)
  expect(offenders(inputs)).toEqual([])
})

it('reads hiding however it is written (seven ways)', () => {
  const ok = `className="file-picker" tabIndex={-1} aria-hidden`
  const cases = [
    `<input type='file' hidden />`,
    `<input type="file" ${ok} hidden={true} />`,
    `<input type="file" ${ok} style={{ "display": "none" }} />`,
    `<input type={'file'} ${ok} style={{ display: 'none' }} />`,
    `<input ref={(el) => { x = el }} type="file" className="adm-file-hidden" style={{ display: "none" }} />`,
    `<input type="file" className="file-picker" tabIndex={-1} />`,
    `<input type="file" ${ok} style={busy ? { display: 'none' } : undefined} />`,
  ]
  for (const text of cases) expect(offenders(fileInputs([{ f: 'case.tsx', text }])), text).toHaveLength(1)
  expect(offenders(fileInputs([{ f: 'case.tsx', text: `<input type="file" ${ok} />` }]))).toEqual([])
})
