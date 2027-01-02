// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { noteKpRueckDerived, type KpRueckLink } from './incidents'
import { useKpRueckReport } from './useKpRueckReport'

vi.mock('./incidents', () => ({ noteKpRueckDerived: vi.fn(async () => undefined) }))
const note = vi.mocked(noteKpRueckDerived)
const link = (): KpRueckLink => ({ status: 'linked', number: 14, as_of: null, silent: false, report_open: null })
const settle = () => act(() => vi.advanceTimersByTimeAsync(3000))
const start = (props: Partial<Parameters<typeof useKpRueckReport>[0]> = {}) => {
  const base = { id: 'i1', link: link(), enabled: true, open: 3, leader: null, ...props }
  const hook = renderHook((p: Parameters<typeof useKpRueckReport>[0]) => useKpRueckReport(p), { initialProps: base })
  return { ...hook, next: (more: Partial<typeof base>) => hook.rerender({ ...base, link: link(), ...more }) }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks() })

it('says its values once, and again only when its own values change', async () => {
  const { next } = start()
  await settle()
  next({})
  await settle()
  expect(note.mock.calls).toEqual([['i1', { report_open: 3, leader: null }]])
  next({ open: 2, leader: 'Muster Anna' })
  await settle()
  expect(note).toHaveBeenLastCalledWith('i1', { report_open: 2, leader: 'Muster Anna' })
})

it('says its values before the two are connected, and again after it was no Einsatz for KP Rück', async () => {
  const { next } = start({ link: { ...link(), status: 'asking' }, leader: 'Muster Anna' })
  await settle()
  expect(note.mock.calls).toEqual([['i1', { report_open: 3, leader: 'Muster Anna' }]])
  next({ leader: 'Muster Anna' })
  await settle()
  expect(note).toHaveBeenCalledTimes(1)
  next({ link: null, leader: 'Muster Anna' })
  next({ link: { ...link(), status: 'asking' }, leader: 'Muster Anna' })
  await settle()
  expect(note).toHaveBeenCalledTimes(2)
})

it('tries again on its own', async () => {
  note.mockRejectedValueOnce(new Error('offline'))
  start()
  await settle()
  expect(note).toHaveBeenCalledTimes(1)
  await act(() => vi.advanceTimersByTimeAsync(30_000))
  expect(note).toHaveBeenCalledTimes(2)
})

it('says a value it returned to while the one between was still on its way', async () => {
  const { next } = start()
  await settle()
  let arrive = () => {}
  note.mockImplementationOnce(() => new Promise((done) => { arrive = () => done(undefined) }))
  next({ open: 2 })
  await settle()
  next({ open: 3 })
  arrive()
  await settle()
  expect(note).toHaveBeenLastCalledWith('i1', { report_open: 3, leader: null })
})

it('sends the latest values only after the request under way, and cuts a name the server would refuse', async () => {
  let arrive = () => {}
  note.mockImplementationOnce(() => new Promise((done) => { arrive = () => done(undefined) }))
  const { next } = start()
  await settle()
  next({ open: 2 })
  await settle()
  next({ open: 1, leader: 'x'.repeat(300) })
  await settle()
  expect(note).toHaveBeenCalledTimes(1)
  await act(async () => arrive())
  expect(note.mock.calls.slice(1)).toEqual([['i1', { report_open: 1, leader: 'x'.repeat(200) }]])
})

it.each([{ link: null }, { enabled: false }, { link: { ...link(), status: 'released' as const } }])(
  'is quiet without a connection or the right to write', async (props) => {
    start(props)
    await settle()
    expect(note).not.toHaveBeenCalled()
  })
