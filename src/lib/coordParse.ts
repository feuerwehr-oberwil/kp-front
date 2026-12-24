// Typed coordinates → a point. The three fields that search an address ask this first: the search
// of «Karte & Objekte», «Adresse» of the Einsatz form and the admin's «Lage korrigieren». A text
// that reads as a coordinate is shown as one result row and never goes to the address service; it
// needs no network.
//
// Taken: what the app prints (`fmtLV95`, `fmtWGS`, the copied line «LV95 … · WGS84 …»), the same
// digits with other marks or none, LV03, WGS84 in decimal degrees and in degrees with minutes and
// seconds. There is no rule for order or system: inside Switzerland the ranges do not overlap, so
// each text has one reading. LV95 and LV03 count only inside their Swiss range. WGS84 counts
// anywhere when the text says that it is a pair of angles: two numbers with a decimal point (as
// `fmtWGS` prints them), degree marks or hemisphere letters. Other bare numbers count only inside
// Switzerland («12 34» is no point). The distance in the row is the guard against a typing error.
// Half a pair, one number or any other word gives null: the text stays an address search.

import type { LngLat } from '../types'
import { lv95ToWgs84, wgs84ToLV95 } from './geo'
import { M_PER_DEG_LAT, mPerDegLng } from './metresPerDegree'

const between = (v: number, lo: number, hi: number) => v >= lo && v <= hi
// LV95 inside Switzerland – the window the admin's station centre names (copy.admin · centerLv95OutOfRange)
const isE = (v: number) => between(v, 2_480_000, 2_840_000)
const isN = (v: number) => between(v, 1_070_000, 1_300_000)
const inSwitzerland = (lat: number, lng: number) => between(lat, 45.8, 47.9) && between(lng, 5.9, 10.5)

/** LV95 metres → the point that the app prints as exactly these metres. `lv95ToWgs84` alone comes
 *  back up to 5 m off through `wgs84ToLV95` (both are approximations), and the row, the pin's panel
 *  and the Einsatz's «Adresse» must show the digits that were typed. */
function fromLV95(e: number, n: number): LngLat {
  let [lng, lat] = lv95ToWgs84(e, n)
  for (let i = 0; i < 3; i++) {
    const [e2, n2] = wgs84ToLV95(lng, lat)
    lng += (e - e2) / mPerDegLng(lat)
    lat += (n - n2) / M_PER_DEG_LAT
  }
  return [lng, lat]
}

/** two numbers in metres → the point, when they are LV95 or LV03 (LV95 less 2 000 000 / 1 000 000)
 *  inside Switzerland, in either order */
function fromMetres(a: number, b: number): LngLat | null {
  for (const [e, n] of [[a, b], [b, a]]) {
    if (isE(e) && isN(n)) return fromLV95(e, n)
    if (isE(e + 2_000_000) && isN(n + 1_000_000)) return fromLV95(e + 2_000_000, n + 1_000_000)
  }
  return null
}

/** two angles → the point. `hemi` holds the two hemisphere letters in typed order («NE», «EN»,
 *  «SW» …). Without letters a pair inside Switzerland reads in either order, any other pair
 *  latitude first, as `fmtWGS` prints it. */
function fromDegrees(a: number, b: number, hemi: string): LngLat | null {
  const latFirst = hemi ? 'NS'.includes(hemi[0]) : !inSwitzerland(b, a)
  const lat = (latFirst ? a : b) * (hemi.includes('S') ? -1 : 1)
  const lng = (latFirst ? b : a) * (hemi.includes('W') ? -1 : 1)
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [lng, lat] : null
}

const num = (s: string) => Number(s.replace(',', '.'))
// 5 to 7 digits before the decimal mark, bare or in groups of three («2'608'086», «608 086.5»)
const METRES = /^(\d{1,3}(?:['., ]\d{3}){1,2}|\d{5,7})(?:[.,](\d+))?$/
const metres = ([, whole, rest = '0']: RegExpExecArray) => Number(`${whole.replace(/\D/g, '')}.${rest}`)
const DEGREES = /^-?\d{1,3}(?:[.,]\d+)?$/
// degrees, then minutes and seconds when they are given: «47°31'48"», «47°31.8'», «47.53°»
const ANGLE = /(-?\d+(?:[.,]\d+)?)\s*°\s*(?:(\d+(?:[.,]\d+)?)\s*'\s*)?(?:(\d+(?:[.,]\d+)?)\s*"\s*)?/g

/** one system's half of the text (the copied line holds two) */
function parsePart(part: string): LngLat | null {
  // the system names and single hemisphere letters go (O = Ost); any other word is an address
  let hemi = ''
  let word = false
  const s = part
    .replace(/[\u2019\u2032]/g, "'").replace(/[\u201d\u2033]/g, '"').replace(/[\u00a0\u202f]/g, ' ').replace(/\u00ba/g, '°')
    .replace(/LV\s?95|LV\s?03|WGS\s?84/gi, ' ')
    .replace(/\p{L}+/gu, (w) => {
      const h = w.toUpperCase().replace(/^O$/, 'E')
      if (/^[NSEW]$/.test(h)) hemi += h; else word = true
      return ' '
    })
    .trim()
  // the letters or a sign say the hemisphere, not both
  if (word || (hemi && (s.includes('-') || !/^(?:[NS][EW]|[EW][NS])$/.test(hemi)))) return null

  if (s.includes('°')) {
    // 60 minutes or seconds and more are a typing error, not a point further on
    const angles = [...s.matchAll(ANGLE)].map(([, d, m = '0', sec = '0']) => (num(m) < 60 && num(sec) < 60
      ? (d.startsWith('-') ? -1 : 1) * (Math.abs(num(d)) + num(m) / 60 + num(sec) / 3600) : NaN))
    return angles.length === 2 && !/[^\s,;/]/.test(s.replace(ANGLE, '')) ? fromDegrees(angles[0], angles[1], hemi) : null
  }

  // Every gap between two runs of digits may be the one between the two numbers: «47,5 7,5» and
  // «2 608 086 1 264 369» do not say which. A reading counts when both sides are whole numbers.
  // A lone comma between two bare whole angles is a decimal comma: «47,7» is one number.
  const runs = [...s.matchAll(/\d+/g)]
  const angles: LngLat[] = []
  for (let k = 1; k < runs.length; k++) {
    const end = runs[k - 1].index + runs[k - 1][0].length
    const start = runs[k].index - (s[runs[k].index - 1] === '-' ? 1 : 0)
    const gap = s.slice(end, start)
    if (start === end || !/^\s*[,;/]?\s*$/.test(gap)) continue
    const a = s.slice(0, end), b = s.slice(start)
    const ma = METRES.exec(a), mb = METRES.exec(b)
    const flat = ma && mb && fromMetres(metres(ma), metres(mb))
    if (flat) return flat
    const oneNumber = gap === ',' && /^\d+$/.test(a) && /^\d+$/.test(b)
    const at = !oneNumber && DEGREES.test(a) && DEGREES.test(b) && fromDegrees(num(a), num(b), hemi)
    // outside Switzerland a pair needs hemisphere letters or two decimal points: «12 34» is no point
    if (at && (inSwitzerland(at[1], at[0]) || hemi || (a.includes('.') && b.includes('.')))) angles.push(at)
  }
  // «47,5,7» has two readings in degrees: the one inside Switzerland counts, else none does
  const swiss = angles.filter(([lng, lat]) => inSwitzerland(lat, lng))
  const one = swiss.length ? swiss : angles
  return one.length === 1 ? one[0] : null
}

/** The point a typed text names, as WGS84 `[lng, lat]` – or null when the text is no coordinate
 *  pair. Call it on the raw text of a search field before the address search. */
export function parseCoordinate(text: string): LngLat | null {
  // «LV95 … · WGS84 …» names one point twice: each half must read, and the first is the point.
  // A word beside a pair («Pumpwerk · 47.53 7.54») stays an address search.
  const points = text.split(/·|(?=WGS|LV)/i).filter((part) => part.trim()).map(parsePart)
  return points.every(Boolean) ? points[0] ?? null : null
}
