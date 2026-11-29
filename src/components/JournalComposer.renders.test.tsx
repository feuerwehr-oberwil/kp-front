// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { JournalComposer } from './JournalComposer'
import { clearAllDrafts } from '../lib/draftKeep'

/*
 * What ONE keystroke in the Journaleintrag costs its two menus (perf sweep 2, 29.11.2026, block
 * 17c): they re-rendered on every key – two Base UI menu trees, 28 components a key on the KP
 * phone. The Menu stand-in below counts its renders; a key must cost none, a menu choice its own.
 */
const menuRenders = vi.hoisted(() => ({ n: 0 }))
vi.mock('../lib/overlays', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../lib/overlays')>()
  return { ...mod, Menu: (p: Parameters<typeof mod.Menu>[0]) => { menuRenders.n++; return mod.Menu(p) } }
})

afterEach(() => { cleanup(); clearAllDrafts() })
beforeEach(() => { menuRenders.n = 0 })

const OPEN = [{ id: 'p1', text: 'Absperrmaterial Kreuzung', urgent: true, createdAt: '2026-06-24T03:00:00.000Z' }]

it('typing the sentence renders neither menu again', () => {
  render(<JournalComposer onSubmit={() => {}} onClose={() => {}} openPendenzen={OPEN} onLinkPendenz={() => {}} />)
  const box = screen.getByRole('textbox')
  menuRenders.n = 0
  for (const v of ['L', 'La', 'Lag', 'Lage', 'Lage u', 'Lage un']) fireEvent.change(box, { target: { value: v } })
  expect(menuRenders.n).toBe(0)
})

it('a menu choice still shows on its button', async () => {
  render(<JournalComposer onSubmit={() => {}} onClose={() => {}} />)
  const ring = document.querySelector('.jc-open') as HTMLButtonElement
  fireEvent.click(ring)
  fireEvent.click(await screen.findByRole('menuitem', { name: /Dringend/ }))
  expect(ring.dataset.state).toBe('2')
})
