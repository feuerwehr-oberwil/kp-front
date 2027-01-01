// @vitest-environment jsdom
// The lane's measured values land on the elements that read them, never on <html> (perf sweep 2,
// 29.11.2026: on <html> a Meldung arriving restyled the whole page) – and every stylesheet rule
// that reads one stands on an element that wears the reader's ref, or it reads the 0px fallback.
import { readFileSync } from 'node:fs'
import { act, cleanup, render } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { dockWidth, readsStrip, readsStripAndDock, stripHeight } from './laneVars'

afterEach(() => { cleanup(); stripHeight.set(null); dockWidth.set(null) })

describe('a published value', () => {
  it('stands on every reader, reaches one that mounts later, and leaves with its reader', () => {
    let show: (on: boolean) => void = () => {}
    const Page = () => {
      const [late, setLate] = useState(false)
      show = setLate
      return <><div data-testid="a" ref={readsStrip} />{late && <div data-testid="b" ref={readsStripAndDock} />}</>
    }
    const { getByTestId, queryByTestId } = render(<Page />)
    stripHeight.set('61px')
    const a = getByTestId('a')
    expect(a.style.getPropertyValue('--ml-h')).toBe('61px')
    expect(a.hasAttribute('data-ml-reader')).toBe(true)
    expect(document.documentElement.style.getPropertyValue('--ml-h')).toBe('')
    dockWidth.set('92px')
    expect(a.style.getPropertyValue('--dock-w')).toBe('') // not a reader of the column
    act(() => show(true))
    const b = getByTestId('b')
    expect(b.style.getPropertyValue('--ml-h')).toBe('61px')
    expect(b.style.getPropertyValue('--dock-w')).toBe('92px')
    stripHeight.set(null)
    expect(a.style.getPropertyValue('--ml-h')).toBe('')
    stripHeight.set('80px')
    act(() => show(false))
    expect(queryByTestId('b')).toBeNull()
    expect(b.style.getPropertyValue('--ml-h')).toBe('')
    expect(b.hasAttribute('data-ml-reader')).toBe(false)
  })

  it('writes only what changed', () => {
    const { getByTestId } = render(<div data-testid="a" ref={readsStrip} />)
    const a = getByTestId('a')
    let writes = 0
    const set = a.style.setProperty.bind(a.style)
    a.style.setProperty = (...args: Parameters<CSSStyleDeclaration['setProperty']>) => { writes++; set(...args) }
    stripHeight.set('61px'); stripHeight.set('61px')
    expect(writes).toBe(1)
  })
})

/* Every rule that READS one of the lane's values, by the element it stands on, and the file whose
 * element wears the ref. A new rule fails here until its element is listed – and wears the ref. */
const READERS: Record<string, string[]> = {
  '[data-ml-reader]': [], // the derived values are declared on every reader (08-toasts, 15-mobile)
  '.as-link-shell': ['IncidentWorkspace.tsx'],
  '.toaster': ['lib/ui.tsx'],
  ':is(.ml, .toaster, .wb-nearby-banner)': ['components/Meldeleiste.tsx', 'lib/ui.tsx', 'components/Whiteboard.tsx'],
  '.loadPill': ['components/karte/KarteApp.tsx'],
  ':is(.tb-share, .tb-gps, .phone-wx)': ['components/TopBar.tsx', 'workspace/MapControls.tsx'],
  '.wb-nearby-banner': ['components/Whiteboard.tsx'],
  '.measure-panel': ['components/MeasurePanel.tsx'],
  '.library.belowStrip': ['components/karte/KarteApp.tsx'],
  '.pop': ['components/BuildingFloat.tsx'],
  '.anchor > .card': ['components/PersonsChip.tsx', 'components/MagazinChip.tsx'],
  ':where(.shell)': ['components/AnwesenheitView.tsx', 'components/AtemschutzView.tsx', 'components/MittelView.tsx',
    'components/ChecklistsView.tsx', 'components/ReportPreflight.tsx', 'components/karte/KarteApp.tsx'],
}
const SHEETS = ['styles/08-toasts.css', 'styles/09-whiteboard.css', 'styles/15-mobile.css', 'components/MeasurePanel.module.css',
  'components/karte/Karte.module.css', 'components/BuildingFloat.module.css', 'components/PersonsChip.module.css',
  'components/Surface.module.css']
const src = (path: string) => readFileSync(`${process.cwd()}/src/${path}`, 'utf8')

describe('the readers', () => {
  it('every rule reading the lane\'s values stands on a listed reader, and each wears the ref', () => {
    const found = new Set<string>()
    for (const sheet of SHEETS) {
      const css = src(sheet).replace(/\/\*[\s\S]*?\*\//g, '')
      for (const [, sel] of css.matchAll(/([^{};]+)\{[^{}]*var\(--(?:ml-h|ml-push|under-alert|dock-w)\b[^{}]*\}/g)) {
        const subject = Object.keys(READERS).find((r) => sel.trim().endsWith(r))
        expect(subject, `${sheet}: «${sel.trim()}» reads a lane value – list its element in READERS`).toBeDefined()
        found.add(subject!)
      }
    }
    expect([...found].sort()).toEqual(Object.keys(READERS).sort())
    for (const files of Object.values(READERS)) {
      for (const f of files) expect(src(f), f).toMatch(/\b(readsStrip|readsDock|readsStripAndDock|linkShellRef)\b/)
    }
  })
})
