// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { BoardAnno } from '../types'
import { useNoteTyping } from './useNoteTyping'

const note = (text: string): BoardAnno => ({ id: 'n', kind: 'text', text, x: 0.5, y: 0.5 })
const setup = () => {
  const said: string[] = []
  const props = (annos: BoardAnno[], sheet = 'eg') => ({
    annos, sheet, checkpoint: () => said.push('step'),
    emit: (_op: string, p: Record<string, unknown>) => { said.push(`edit ${String(p.planId)}`) },
    log: vi.fn((_i: string, _t: string, at: { planId: string }) => { said.push(`row ${at.planId}`) }),
  })
  const { result, rerender, unmount } = renderHook(useNoteTyping, { initialProps: props([note('')]) })
  /** the sheet as it stands after the write */
  const show = (annos: BoardAnno[], sheet?: string) => rerender(props(annos, sheet))
  return { said, typing: () => result.current, show, unmount }
}

describe('useNoteTyping · the field on the sheet', () => {
  it('is one step, one edit and one row, and its end is said once', () => {
    const { said, typing, show } = setup()
    for (const t of ['a', 'ab']) { typing().typeInField('n', t); show([note(t)]) }
    typing().endField('n', 'ab'); typing().endField('n', 'ab')
    expect(said).toEqual(['step', 'edit eg', 'row eg'])
  })

  it('gone without a blur: settled after the commit, with no row once the Notiz is gone too', () => {
    const left = setup()
    left.typing().typeInField('n', 'a'); left.typing().fieldWent('n'); left.show([note('a')])
    expect(left.said).toEqual(['step', 'edit eg', 'row eg'])
    const removed = setup()
    removed.typing().typeInField('n', 'a'); removed.typing().fieldWent('n'); removed.show([])
    expect(removed.said).toEqual(['step'])
  })

  it('left with its sheet: written on the sheet it was typed on', () => {
    const { said, typing, show } = setup()
    typing().typeInField('n', 'a'); show([note('a')])
    typing().leaveSheet()
    show([], 'og')
    expect(said).toEqual(['step', 'edit eg', 'row eg'])
  })
})

describe('useNoteTyping · the panel', () => {
  it('writes its row on the sheet the typing began on, and says whether a session was open', () => {
    const { said, typing, show } = setup()
    typing().typeInPanel(note('')); typing().typeInPanel(note('a'))
    show([note('ab')], 'og')
    expect(typing().endPanel(note('ab'), 'ab')).toBe(true)
    expect(typing().endPanel(note('ab'), 'ab')).toBe(false)
    expect(said).toEqual(['step', 'edit og', 'row eg'])
  })

  it('a ↶ over the session: no row, and what is typed next is an edit of its own', () => {
    const { said, typing } = setup()
    typing().typeInPanel(note('')); typing().steppedOver()
    typing().typeInPanel(note('')); typing().steppedOver()
    typing().endPanel(note('a'), 'a')
    expect(said).toEqual(['step', 'step', 'edit eg'])
  })

  it('no row for a Notiz that is being removed, or no longer holds the text', () => {
    const { said, typing } = setup()
    typing().typeInPanel(note('')); typing().endPanel(note('a'), 'a', { row: false })
    typing().typeInPanel(note('')); typing().endPanel(note('older'), 'a')
    expect(said).toEqual(['step', 'edit eg', 'step', 'edit eg'])
  })
})
