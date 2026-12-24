import { describe, expect, it } from 'vitest'
import type { Trupp } from '../types'
import { deriveTruppLive } from './atemschutz'
import { truppInside, truppOut, truppPhase } from './truppPhase'

const at = (status: Trupp['status'], exitTime?: string) => ({ status, exitTime })
const OUT = '2026-12-22T10:00:00.000Z'

describe('truppPhase', () => {
  it('every status is exactly one of ready, inside, out', () => {
    const where = (t: ReturnType<typeof at>) => [truppPhase(t), truppInside(t), truppOut(t)]
    expect(where(at('angemeldet'))).toEqual(['angemeldet', false, false])
    expect(where(at('aktiv'))).toEqual(['aktiv', true, false])
    expect(where(at('rueckzug'))).toEqual(['rueckzug', true, false])
    expect(where(at('raus', OUT))).toEqual(['raus', false, true])
  })

  it('an old or broken record: an exit is an exit, and no known status is a crew inside, still watched', () => {
    expect(truppPhase(at('aktiv', OUT))).toBe('raus')
    expect(truppPhase(at('raus'))).toBe('raus')
    expect(truppInside(at('ueberfaellig'))).toBe(true)
    // the workspace loader lets a crew without a status through (lib/workspace)
    const stored = { id: 'T1', name: 'Keller', members: [], entryTime: '2026-12-22T09:00:00.000Z', lastContactTime: '2026-12-22T09:00:00.000Z', entryPressureBar: 300, status: null } as unknown as Trupp
    expect(deriveTruppLive(stored, Date.parse('2026-12-22T10:00:00.000Z'), 10, 60)).toMatchObject({ status: 'ueberfaellig', sinceContactSec: 3600 })
  })
})
