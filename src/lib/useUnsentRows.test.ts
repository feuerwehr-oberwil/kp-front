// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { idbSet } from './idb'
import { useUnsentRows } from './useUnsentRows'

it('reads the unsent Verlauf rows of the Einsatz it is asked for, and never shows another one\'s', async () => {
  await idbSet('kp-journal-held:u1:login', { rows: [], latestSeq: 0, outbox: [{ id: 'a1' }, { id: 'a2' }], dead: [{ id: 'a3' }] })
  const { result, rerender } = renderHook(({ id }) => useUnsentRows(id), { initialProps: { id: 'held' } })
  expect(result.current).toBeNull()
  await waitFor(() => expect(result.current).toBe(3))
  // another Einsatz: unknown until its own read answers, then its own count
  rerender({ id: 'empty' })
  expect(result.current).toBeNull()
  await waitFor(() => expect(result.current).toBe(0))
})
