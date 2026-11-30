import { afterEach, describe, expect, it } from 'vitest'
import { applyLocale } from '../config/copy'
import { FORMEN_ORDER } from './shapes'
import { shapeHits, symbolMatchesQuery, vehicleHits } from './symbolSearch'
import type { SymbolMeta } from '../types'

const sym = (name: string, cat: string): SymbolMeta => ({ name, cat, svg: '<svg/>' })

const tafel = sym('FW Gefahr Tafel', 'Gefahren')
const ueberflur = sym('SI Ueberflurhydrant', 'Wasser')
const feuer = sym('VKF Feuer', 'Schadenlage')
const luefter = sym('VKF Luefter mobil', 'Fahrzeuge / Mittel')

describe('symbolMatchesQuery', () => {
  it('matches the raw transliterated key and the umlaut display name', () => {
    expect(symbolMatchesQuery(sym('VKF Sanitaetshilfsstelle', 'Personen / Sanität'), 'sanitaet')).toBe(true)
    expect(symbolMatchesQuery(sym('VKF Sanitaetshilfsstelle', 'Personen / Sanität'), 'sanität')).toBe(true)
  })

  it('matches configured synonyms (Gefahrentafel via UN / ADR / Gefahrgut)', () => {
    expect(symbolMatchesQuery(tafel, 'un')).toBe(true)
    expect(symbolMatchesQuery(tafel, 'ADR')).toBe(true)
    expect(symbolMatchesQuery(tafel, 'gefahrgut')).toBe(true)
    expect(symbolMatchesQuery(tafel, 'kemler')).toBe(true)
  })

  it('matches the category heading, so "wasser" finds the Hydranten', () => {
    expect(symbolMatchesQuery(ueberflur, 'wasser')).toBe(true)
    expect(symbolMatchesQuery(feuer, 'wasser')).toBe(false)
  })

  it('is umlaut-tolerant in both directions for aliases', () => {
    // alias "Belüftung" — found by both the umlaut and the transliterated spelling
    expect(symbolMatchesQuery(luefter, 'belüftung')).toBe(true)
    expect(symbolMatchesQuery(luefter, 'belueftung')).toBe(true)
  })

  it('finds the Absperrung pair via Behelf-Schadenplatz terms, umlaut-tolerant', () => {
    const absperrung = sym('FW Absperrung', 'Führung')
    const sperreUeberwacht = sym('VKF Verkehrssperre ueberwacht', 'Führung')
    expect(symbolMatchesQuery(absperrung, 'absperrung')).toBe(true)
    expect(symbolMatchesQuery(absperrung, 'sperrzone')).toBe(true)
    expect(symbolMatchesQuery(sperreUeberwacht, 'überwachung')).toBe(true)
    expect(symbolMatchesQuery(sperreUeberwacht, 'ueberwachung')).toBe(true)
    expect(symbolMatchesQuery(sperreUeberwacht, 'bewacht')).toBe(true)
  })

  it('matches vehicle jargon like TLF', () => {
    expect(symbolMatchesQuery(sym('VKF Fahrzeug', 'Fahrzeuge / Mittel'), 'tlf')).toBe(true)
  })

  it('never matches an empty query', () => {
    expect(symbolMatchesQuery(feuer, '')).toBe(false)
    expect(symbolMatchesQuery(feuer, '   ')).toBe(false)
  })
})

// owner picks UX journeys M·9 + M·10 (25.11.2026): «TLF» finds the station's own TLF
describe('vehicleHits', () => {
  const fleet = ['TLF', 'ADL', 'HLF', 'KoWa', 'ELW', 'MGV']
  it('finds the Bezeichnungen the query names, in the list order', () => {
    expect(vehicleHits(fleet, 'TLF')).toEqual(['TLF'])
    expect(vehicleHits(fleet, 'kowa')).toEqual(['KoWa'])
    expect(vehicleHits(fleet, 'L')).toEqual(['TLF', 'ADL', 'HLF', 'ELW'])
  })
  it('finds nothing for an empty query or an unconfigured list', () => {
    expect(vehicleHits(fleet, '  ')).toEqual([])
    expect(vehicleHits(undefined, 'TLF')).toEqual([])
  })
})

// Manuel 30.11.2026: «Pfeil», «Rechteck», «Rotation» and the heading «Formen» found nothing
describe('shapeHits', () => {
  afterEach(async () => { await applyLocale() })

  it('finds a Form by its name, umlaut- and typo-tolerant', () => {
    expect(shapeHits(FORMEN_ORDER, 'Pfeil')).toEqual(['arrow'])
    expect(shapeHits(FORMEN_ORDER, 'rechteck')).toEqual(['square'])
    expect(shapeHits(FORMEN_ORDER, 'Rotation')).toEqual(['rotation'])
    expect(shapeHits(FORMEN_ORDER, 'rechtek')).toEqual(['square'])
  })

  it('finds every Form by the «Formen» heading, in their order', () => {
    expect(shapeHits(FORMEN_ORDER, 'Formen')).toEqual(['arrow', 'square', 'rotation'])
  })

  it('finds them in another locale by its words and by the German ones', async () => {
    await applyLocale('en')
    expect(shapeHits(FORMEN_ORDER, 'rectangle')).toEqual(['square'])
    expect(shapeHits(FORMEN_ORDER, 'shapes')).toEqual(['arrow', 'square', 'rotation'])
    expect(shapeHits(FORMEN_ORDER, 'Pfeil')).toEqual(['arrow'])
  })

  it('finds nothing for an empty query or an unrelated word', () => {
    expect(shapeHits(FORMEN_ORDER, ' ')).toEqual([])
    expect(shapeHits(FORMEN_ORDER, 'Hydrant')).toEqual([])
  })
})
