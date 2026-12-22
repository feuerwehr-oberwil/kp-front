// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useEffect, type ReactNode } from 'react'
import { FIRST_READS_MAX_MS, FirstReads, useFirstRead, useFirstReads } from './firstReads'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** the page with one card per read under it */
const page = (reads: Promise<unknown>[]) => {
  let ready = false
  function Card({ read }: { read: Promise<unknown> }) {
    const firstRead = useFirstRead()
    useEffect(() => { firstRead(read) }, [firstRead, read])
    return null
  }
  function Page({ children }: { children?: ReactNode }) {
    const r = useFirstReads()
    useEffect(() => { ready = r.ready })
    return <FirstReads value={r.register}>{reads.map((read, i) => <Card key={i} read={read} />)}{children}</FirstReads>
  }
  renderHook(() => null, { wrapper: Page })
  return () => ready
}

describe('useFirstReads', () => {
  it('is ready once every card’s read is over, a failed one included', async () => {
    let answer = () => {}
    const ready = page([Promise.reject(new Error('offline')), new Promise<void>((resolve) => { answer = resolve })])
    await act(async () => {})
    expect(ready()).toBe(false)
    await act(async () => { answer() })
    expect(ready()).toBe(true)
  })

  it('stops waiting for a read that stalls', async () => {
    const ready = page([new Promise(() => {})])
    await act(async () => { await vi.advanceTimersByTimeAsync(FIRST_READS_MAX_MS - 1) })
    expect(ready()).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(ready()).toBe(true)
  })
})
