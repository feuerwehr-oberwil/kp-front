// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Entity } from '../types'
import { useEntityTyping } from './useEntityTyping'
import { useUndoableDoc } from './useUndoableDoc'
import type { Doc } from './workspace'

const at = { coord: [7.6, 47.5] as [number, number], layer: 'lage' }
const note = (label: string): Entity => ({ id: 'n', kind: 'note', label, ...at })
const vehicle: Entity = { id: 'v', kind: 'symbol', label: 'TLF', ...at }

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const setup = (over: { locked?: boolean } = {}) => {
  const rows: string[] = [], edits: unknown[] = []
  let inField = false
  const { result } = renderHook(() => {
    const doc = useUndoableDoc<Doc>({ entities: [note('Alt'), vehicle], drawings: [] }, false)
    return { doc, ...useEntityTyping({
      ...doc, locked: false, inEditorField: () => inField, emit: (_op, p) => { edits.push(p) }, log: (text) => { rows.push(text) }, ...over,
    }) }
  })
  const run = (fn: (h: typeof result.current) => void) => act(() => fn(result.current))
  const label = (id: string) => result.current.doc.doc.entities.find((e) => e.id === id)?.label
  return { rows, edits, run, label, field: (on: boolean) => { inField = on } }
}

it('a symbol\'s typed name is one step and one edit; an end with nothing typed writes nothing', () => {
  const { edits, run, label } = setup()
  run((h) => expect(h.nameTextEnd('v', 'TLF')).toBe(false))
  run((h) => h.nameTextLive('v', 'TLF 1')); run((h) => h.nameTextLive('v', 'TLF 16'))
  run((h) => expect(h.nameTextEnd('v', 'TLF 16')).toBe(true))
  expect(edits).toEqual([{ id: 'v', patch: { label: 'TLF 16' } }])
  run((h) => h.doc.undo())
  expect(label('v')).toBe('TLF')
})

it('a Notiz ends only its own session, and writes its row then', () => {
  const { rows, edits, run } = setup()
  run((h) => h.noteTextLive('n', 'Neu'))
  run((h) => h.noteTextEnd('other', 'Neu'))
  expect(edits).toEqual([])
  run((h) => h.noteTextEnd('n', 'Neu')); run((h) => h.noteTextEnd('n', 'Neu'))
  expect(edits).toHaveLength(1)
  expect(rows).toEqual([expect.stringContaining('Neu')])
})

it('nobody types a Notiz on a locked Karte', () => {
  const { run, label } = setup({ locked: true })
  run((h) => h.noteTextLive('n', 'Neu'))
  expect(label('n')).toBe('Alt')
})

it('the row of an edit waits while the caret is in a field, then names the change from where it began', () => {
  const { rows, run, field } = setup()
  field(true)
  run((h) => h.entityEdited(vehicle, { ...vehicle, label: 'TLF 1' }))
  act(() => { vi.advanceTimersByTime(9000) })
  run((h) => h.entityEdited({ ...vehicle, label: 'TLF 1' }, { ...vehicle, label: 'TLF 16' }))
  expect(rows).toEqual([])
  field(false)
  act(() => { vi.advanceTimersByTime(9000) })
  expect(rows).toHaveLength(1)
  expect(rows[0]).toContain('TLF 16')
})
