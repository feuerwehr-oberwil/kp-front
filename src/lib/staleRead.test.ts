import { describe, expect, it } from 'vitest'
import { STALE_READ_MS, createStaleRead } from './staleRead'

const opened = 1_000_000

describe('staleRead – «Lage vom …» while the reads of an Einsatz fail', () => {
  it('says nothing for a short gap, then the time of the last good read', () => {
    const read = createStaleRead(opened)
    expect(read.answered(opened + 5_000)).toBeNull()
    expect(read.failed(opened + 10_000)).toBeNull()
    expect(read.failed(opened + 10_000 + STALE_READ_MS - 1)).toBeNull()
    expect(read.failed(opened + 10_000 + STALE_READ_MS)).toBe(opened + 5_000)
  })

  it('an answer in between starts the clock again', () => {
    const read = createStaleRead(opened)
    read.failed(opened)
    read.answered(opened + STALE_READ_MS - 1)
    expect(read.failed(opened + STALE_READ_MS)).toBeNull()
  })

  it('one answer among the failures moves the time and keeps the line; the second in a row ends it', () => {
    const read = createStaleRead(opened)
    read.failed(opened)
    read.failed(opened + STALE_READ_MS)
    const once = opened + 60_000
    expect(read.answered(once)).toBe(once)
    expect(read.failed(once + 2_000)).toBe(once)
    expect(read.answered(once + 4_000)).toBe(once + 4_000)
    expect(read.answered(once + 6_000)).toBeNull()
  })

  // the device has own edits to send: the server answers, its Lage is not taken over
  it('an answer without the Lage starts the clock again and leaves the time of the Lage alone', () => {
    const read = createStaleRead(opened)
    read.failed(opened)
    read.reached()
    expect(read.failed(opened + STALE_READ_MS)).toBeNull()
    expect(read.failed(opened + 2 * STALE_READ_MS)).toBe(opened)
    read.reached()
    expect(read.reached()).toBeNull()
  })

  it('counts from the open when no read ever got through', () => {
    const read = createStaleRead(opened)
    read.failed(opened + 1_000)
    expect(read.failed(opened + 1_000 + STALE_READ_MS)).toBe(opened)
  })
})
