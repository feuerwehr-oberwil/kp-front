// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { TafelPageStrip } from './TafelPageStrip'
import { formAnno, newFormPage, pageTitles, type FormAnno } from '../lib/boardForm'
import { BUNDLED_TEMPLATES } from '../lib/boardTemplates'
import { SKIZZE } from '../lib/tafelPages'
import { newPhotoPage } from '../lib/tafelPhoto'
import type { BoardTemplate } from '../lib/boardTemplate'

afterEach(cleanup)

const FKS = BUNDLED_TEMPLATES[0]
const pageOf = (id: string, at: string): FormAnno => formAnno(newFormPage(FKS, FKS.pages.find((p) => p.id === id)!, {}, at))

// owner, 10.10. evening
describe('the page strip', () => {
  const pages = [pageOf('ef', '2026-10-10T09:00:00Z'), pageOf('konzept', '2026-10-10T09:01:00Z'), pageOf('konzept', '2026-10-10T09:02:00Z')]
  it('numbers the second Konzept, and «+ Seite» lists only page titles — a repeatable one stays on offer', async () => {
    const onAdd = vi.fn()
    render(<TafelPageStrip pages={pages} titles={pageTitles(pages)} current={SKIZZE} templates={BUNDLED_TEMPLATES} readOnly={false} onPick={() => {}} onAdd={onAdd} />)
    const strip = screen.getByTestId('tafel-strip')
    expect([...strip.querySelectorAll('button[aria-pressed]')].map((b) => b.textContent)).toEqual(['Skizze', 'Erste Führung', 'Konzept', 'Konzept 2'])
    const add = screen.getByRole('button', { name: 'Seite hinzufügen' })
    expect(add.getAttribute('title')).toBe('Seite hinzufügen')
    await act(async () => { fireEvent.click(add) })
    const items = screen.getAllByRole('menuitem')
    // no «FKS – Erste Führung» heading, just the pages
    expect(document.body.textContent).not.toMatch(/FKS – Erste Führung/)
    const konzept = items.find((i) => i.textContent?.startsWith('Konzept'))!
    expect(konzept.textContent).not.toMatch(/schon da/)
    expect(items.find((i) => i.textContent?.startsWith('Erste Führung'))!.textContent).toMatch(/schon da/)
    await act(async () => { fireEvent.click(konzept) })
    expect(onAdd).toHaveBeenCalledWith(FKS, expect.objectContaining({ id: 'konzept', repeatable: true }))
  })

  it('keeps the add action named when toolbar labels are off', () => {
    const props = { pages, current: SKIZZE, templates: BUNDLED_TEMPLATES, readOnly: false, onPick: vi.fn(), onAdd: vi.fn() }
    const { rerender } = render(<TafelPageStrip {...props} labelled />)
    expect(screen.getByRole('button', { name: 'Seite hinzufügen' }).textContent).toBe('Seite')
    rerender(<TafelPageStrip {...props} labelled={false} />)
    expect(screen.getByRole('button', { name: 'Seite hinzufügen' }).textContent).toBe('')
  })

  it('a photo page is no template page: a station page with its very ids is still on offer', async () => {
    const station: BoardTemplate = { ...FKS, id: 'kp-foto', pages: [{ ...FKS.pages[0], id: 'foto', title: 'Fotodoku', repeatable: false }] }
    const photo = [formAnno(newPhotoPage({ row: 'j1' }, '2026-12-05T09:00:00Z'))]
    render(<TafelPageStrip pages={photo} titles={pageTitles(photo)} current={SKIZZE} templates={[station]} readOnly={false} onPick={() => {}} onAdd={() => {}} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Seite hinzufügen' })) })
    expect(screen.getAllByRole('menuitem').find((i) => i.textContent?.startsWith('Fotodoku'))?.textContent).not.toMatch(/schon da/)
  })
})
