import { describe, expect, it } from 'vitest'
import type { Trupp } from '../types'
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

  it('the two fields disagree (an old or broken record): an exit is an exit, a stored «überfällig» is a crew inside', () => {
    expect(truppPhase(at('aktiv', OUT))).toBe('raus')
    expect(truppPhase(at('raus'))).toBe('raus')
    expect(truppInside(at('ueberfaellig'))).toBe(true)
  })
})
