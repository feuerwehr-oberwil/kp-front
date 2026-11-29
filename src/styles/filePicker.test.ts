// Every file input in the app stays RENDERED: iOS Safari opens no file chooser for an input that is
// `display: none` (the `hidden` attribute is that too), so `input.click()` from the button beside it
// is a silent no-op on the iPhone and iPad (02-base · `.file-picker`; UI sweep 29.11.2026). Two
// shapes pass:
//   · opened by a button – `.file-picker` with `tabIndex={-1}` and `aria-hidden`: the button is the
//     control, the input stays out of the tab order and the accessibility tree;
//   · the direct child of its `<label>` – `.file-picker` WITHOUT either: the label is the button and
//     the input its keyboard way in (02-base · `label > .file-picker`).
// The admin's clipped classes (`.adm-file-hidden` / `.adm-brand-file`) are a third, rendered shape.
// The inputs are read with the TypeScript parser – attribute VALUES, and the style object's keys
// whether written `display` or `"display"` – so neither quoting nor a ref callback's `=>` hides one.
import { globSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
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
 *  `x && {…}` too, or a `'none'` anywhere in the display value (`busy ? 'none' : undefined`) – with
 *  the key written as an identifier or a string literal */
function hidesByStyle(style: ReturnType<typeof valueOf> | undefined): boolean {
  if (typeof style !== 'object') return false
  const saysNone = (node: ts.Node): boolean =>
    (ts.isStringLiteralLike(node) && node.text === 'none') || (ts.forEachChild(node, saysNone) ?? false)
  let hides = false
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
      && node.name.text === 'display' && saysNone(node.initializer)) hides = true
    ts.forEachChild(node, visit)
  }
  visit(style)
  return hides
}

/** every `<input type="file" …>` in the app's modules, with its attributes' values and whether it
 *  is the direct child of a `<label>` */
function fileInputs(sources = globSync('src/**/*.tsx').filter(p => !p.endsWith('.test.tsx') && !basename(p).startsWith('.x-'))
  .map(f => ({ f, text: readFileSync(f, 'utf8') }))
  // parse only what can hold a file input: the parser over all of src/ took 5+ s on a loaded CI box.
  // `type` written as a variable was never read (valueOf returns the expression), so nothing is lost.
  .filter(({ text }) => text.includes('<input') && /['"`]file['"`]/.test(text))) {
  const found: { at: string; attrs: Map<string, ReturnType<typeof valueOf>>; inLabel: boolean }[] = []
  for (const { f, text } of sources) {
    const src = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node: ts.Node) => {
      if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(src) === 'input') {
        const attrs = new Map(node.attributes.properties.filter(ts.isJsxAttribute).map(a => [a.name.getText(src), valueOf(a)]))
        // `{ready && <input …/>}` / `{a ? <input …/> : null}` still renders as the label's direct child
        let parent = (ts.isJsxSelfClosingElement(node) ? node : node.parent).parent
        while (ts.isJsxExpression(parent) || ts.isBinaryExpression(parent) || ts.isConditionalExpression(parent) || ts.isParenthesizedExpression(parent)) parent = parent.parent
        const inLabel = ts.isJsxElement(parent) && parent.openingElement.tagName.getText(src) === 'label'
        if (attrs.get('type') === 'file') found.push({ at: `${f}:${src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1}`, attrs, inLabel })
      }
      ts.forEachChild(node, visit)
    }
    visit(src)
  }
  return found
}

/** the inputs that break the rule, as `file:line` */
const offenders = (inputs: ReturnType<typeof fileInputs>) => inputs.filter(({ attrs, inLabel }) => {
  const hidden = attrs.get('hidden')
  if (hidesByStyle(attrs.get('style')) || (hidden !== undefined && hidden !== false)) return true
  const cls = attrs.get('className')
  if (cls === 'adm-file-hidden' || cls === 'adm-brand-file') return false
  const ariaHidden = attrs.get('aria-hidden')
  const outOfReach = attrs.get('tabIndex') === -1 && (ariaHidden === true || ariaHidden === 'true')
  const reachable = !attrs.has('tabIndex') && !attrs.has('aria-hidden')
  return !(cls === 'file-picker' && (inLabel ? reachable : outOfReach))
}).map(i => i.at)

it('renders every file input: .file-picker (tabIndex -1, aria-hidden; bare inside its label) or the clipped admin class', () => {
  const inputs = fileInputs()
  expect(inputs.length).toBeGreaterThan(0) // the glob still reaches the source
  expect(offenders(inputs)).toEqual([])
})

it('reads hiding however it is written (eight ways)', () => {
  const ok = `className="file-picker" tabIndex={-1} aria-hidden`
  const cases = [
    `<input type='file' hidden />`,
    `<input type="file" ${ok} hidden={true} />`,
    `<input type="file" ${ok} style={{ "display": "none" }} />`,
    `<input type={'file'} ${ok} style={{ display: 'none' }} />`,
    `<input ref={(el) => { x = el }} type="file" className="adm-file-hidden" style={{ display: "none" }} />`,
    `<input type="file" className="file-picker" tabIndex={-1} />`,
    `<input type="file" ${ok} style={busy ? { display: 'none' } : undefined} />`,
    `<input type="file" ${ok} style={{ display: busy ? 'none' : undefined }} />`,
  ]
  for (const text of cases) expect(offenders(fileInputs([{ f: 'case.tsx', text }])), text).toHaveLength(1)
  expect(offenders(fileInputs([{ f: 'case.tsx', text: `<input type="file" ${ok} />` }]))).toEqual([])
})

it('lets a label-wrapped picker be the keyboard way in, and only there', () => {
  const offend = (text: string) => offenders(fileInputs([{ f: 'case.tsx', text }]))
  expect(offend(`<label className="ip-btn"><span>Foto</span><input type="file" className="file-picker" /></label>`)).toEqual([])
  expect(offend(`<label>{ready && <input type="file" className="file-picker" />}</label>`)).toEqual([])
  // inside its label it must stay reachable – out of the tab order, the label has no keyboard way in
  expect(offend(`<label><input type="file" className="file-picker" tabIndex={-1} aria-hidden /></label>`)).toHaveLength(1)
  // a bare picker outside a label is a second tab stop beside the button that opens it
  expect(offend(`<div><input type="file" className="file-picker" /></div>`)).toHaveLength(1)
})
