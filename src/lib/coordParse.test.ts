import { afterEach, describe, expect, it } from 'vitest'
import { applyLocale } from '../config/copy'
import { parseCoordinate } from './coordParse'
import { fmtLV95, fmtWGS, haversineM, wgs84ToLV95 } from './geo'
import type { LngLat } from '../types'

// a field north of the demo village: LV95 2'608'086 / 1'264'369 = WGS84 47.53000, 7.54601
const E = 2_608_086, N = 1_264_369
const lv95 = (text: string) => {
  const at = parseCoordinate(text)
  return at && wgs84ToLV95(at[0], at[1]).map(Math.round)
}
/** the parsed point lies within `m` metres of `[lng, lat]` */
const near = (text: string, to: LngLat, m = 2) => {
  const at = parseCoordinate(text)
  expect(at, text).not.toBeNull()
  expect(haversineM(at!, to), text).toBeLessThan(m)
}

describe('parseCoordinate', () => {
  it.each([
    "2'608'086 / 1'264'369", // as fmtLV95 prints it
    '2’608’086 / 1’264’369', // the typographic apostrophe of de-CH
    '2\u202f608\u202f086 / 1\u202f264\u202f369', // fr-CH groups with U+202F
    '2 608 086 1 264 369',
    '2.608.086 / 1.264.369',
    '2608086 1264369',
    '2608086,1264369',
    '2608086/1264369',
    '2608086; 1264369',
    "2'608'086.40, 1'264'368.75", // as map.geo.admin.ch prints it
    'LV95 2608086 1264369',
    'E 2608086 N 1264369',
    '2608086 E / 1264369 N',
    '1264369 2608086', // N first
    "  2'608'086 / 1'264'369  ",
  ])('reads LV95 «%s» to the metre', (text) => {
    expect(lv95(text)).toEqual([E, N])
  })

  it.each([
    '608086 264369',
    "608'086 / 264'369",
    '608 086 264 369',
    '264369 608086', // N first
    'LV03 608086 / 264369',
  ])('reads LV03 «%s» as LV95 less 2 000 000 / 1 000 000', (text) => {
    expect(lv95(text)).toEqual([E, N])
  })

  it.each([
    '47.53000, 7.54601', // as fmtWGS prints it
    '47.53 7.54601',
    '7.54601 47.53', // longitude first: inside Switzerland the ranges do not overlap
    '47,53 7,54601', // decimal comma
    '47,53, 7,54601',
    '47,53,7,54601',
    '47.53/7.54601',
    'WGS84 47.53000, 7.54601',
    '47.53 N 7.54601 E',
    'N 47.53 E 7.54601',
    '7.54601 O 47.53 N', // Ost
    '47.53° N, 7.54601° E',
    '47°31\'48" N 7°32\'45.64" E',
    '47°31′48″ N 7°32′45.64″ E', // the primes of a phone's compass
    '47° 31\' 48" 7° 32\' 45.64"',
    '7°32\'45.64" E 47°31\'48" N',
    '47°31.8\' N 7°32.7607\' E', // degrees with decimal minutes
  ])('reads WGS84 «%s»', (text) => {
    near(text, [7.54601, 47.53])
  })

  it('reads the line that «Koordinaten kopieren» writes, by its LV95 half', () => {
    expect(lv95("LV95 2'608'086 / 1'264'369 · WGS84 47.53000, 7.54601")).toEqual([E, N])
    expect(lv95("LV95 2'608'086 / 1'264'369 WGS84 47.53000, 7.54601")).toEqual([E, N])
  })

  describe('prints of the app come back in every language', () => {
    afterEach(async () => { await applyLocale('de-CH') })
    it.each(['de-CH', 'fr-CH', 'it-CH', 'en-CH'])('%s', async (locale) => {
      await applyLocale(locale)
      const at: LngLat = [7.54601, 47.53]
      expect(fmtLV95(...parseCoordinate(fmtLV95(...at))!)).toBe(fmtLV95(...at))
      expect(fmtWGS(...parseCoordinate(fmtWGS(...at))!)).toBe(fmtWGS(...at))
    })
  })

  it('takes LV95 and LV03 only inside their Swiss range', () => {
    expect(lv95('2480000 1070000')).toEqual([2_480_000, 1_070_000])
    expect(lv95('2840000 1300000')).toEqual([2_840_000, 1_300_000])
    expect(lv95('480000 70000')).toEqual([2_480_000, 1_070_000])
    expect(lv95('840000 300000')).toEqual([2_840_000, 1_300_000])
    for (const text of ['2479999 1070000', '2840001 1300000', '2480000 1069999', '2840000 1300001', '479999 70000', '840000 300001', '2608086 264369']) {
      expect(parseCoordinate(text), text).toBeNull()
    }
  })

  it('takes WGS84 outside Switzerland when the text says it is a pair: decimal points, letters or degree marks', () => {
    near('52.52000, 13.40500', [13.405, 52.52]) // latitude first, as fmtWGS prints it
    near('40.71, -74.01', [-74.01, 40.71])
    near('13.405 E 52.52 N', [13.405, 52.52])
    near('33.92 S 18.42 E', [18.42, -33.92])
    near('52° 13°', [13, 52])
    for (const text of ['12 34', '52, 13', '52.5 13', '91.5, 10.5', '91 N 10 E', '-33.92 S 18.42 E']) expect(parseCoordinate(text), text).toBeNull()
    expect(parseCoordinate('52,5,13')).toBeNull() // 52 / 5.13 or 52.5 / 13: nobody can say
    near('47,5,7', [7, 47.5]) // 47 / 5.7 or 47.5 / 7: inside Switzerland one of the two readings is left
  })

  it.each([
    '',
    '2608086', // half a pair
    "2'608'086 /",
    '47.53',
    '47.53,',
    '4104', // a postal code
    '12',
    '4104 12',
    'Schlossgasse 9',
    'Schlossgasse 9, 9999 Musterdorf',
    'Weg 47 7', // a word that is no system name
    'A 47.5 7.5',
    '47.5 N 7.5', // one letter for two numbers
    '47.5 N 7.5 N',
    '24.12.2026',
    '10:02',
    '061 401 22 33',
    '47.5-7.5',
    '47.53 7.54 400',
    '47°31\'48" N',
    '47,53', // one number with a decimal comma, not 47 / 53
    '47,7', // … also where the pair would lie inside Switzerland
    '47°75\' N 7°32\' E', // 75 minutes
    'Pumpwerk · 47.53 7.54', // a word beside a pair
    'Pumpwerk LV95 2608086 1264369',
  ])('leaves «%s» to the address search', (text) => {
    expect(parseCoordinate(text)).toBeNull()
  })
})
