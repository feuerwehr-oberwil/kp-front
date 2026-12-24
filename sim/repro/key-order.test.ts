// Plain tests for the key order of the server's copy (Level A, property A11). No fast-check, no
// simulator: three blobs and one call of the merge. The server stores the blob as JSONB, which
// re-sorts the keys of every object (shorter keys first, then by bytes), so `theirs` arrives with
// another key order than the copy this device built.
//
//   pnpm exec vitest run sim/repro/key-order.test.ts
//
// `it.fails`: a case that a known defect still fails. The fix of the defect removes the mark.
import { describe, expect, it } from 'vitest'
import { mergeWorkspace } from '../../src/lib/mergeWorkspace'
import { PAGE } from '../arb'

type Blob = Record<string, unknown>
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
/** The blob as PostgreSQL's JSONB hands it back: keys by length, then by bytes. */
const byJsonbOrder = (a: string, b: string): number => Buffer.byteLength(a) - Buffer.byteLength(b) || Buffer.compare(Buffer.from(a), Buffer.from(b))
const jsonb = (v: unknown): unknown => (Array.isArray(v) ? v.map(jsonb)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort(byJsonbOrder).map((k) => [k, jsonb((v as Blob)[k])])) : v)

describe('a Messpunkt reading and the key order of its values', () => {
  // One reading with two gases, in the order of the preset: o2 first, then co. JSONB hands back
  // co first. ⚠️ The preset of the app (CO, Ex, O₂, H₂S) is already in JSONB order, so these two
  // cases need a preset with another order of gases: a trap for a later preset, not a case of today.
  const reading = { t: 1_000, v: { o2: '20.9', co: '5' } }
  const point = (label: string, readings: unknown[]) => ({
    objects: [{ id: 'mp1', entity: { id: 'mp1', kind: 'symbol', layer: 'lage', coord: [7.5, 47.5], symbol: 'Messpunkt', label, readings } }],
  })
  const readingsOf = (out: Blob) => ((out.objects as { entity: { readings: unknown[] } }[])[0]).entity.readings

  it('control: with the same key order on the server, an undone reading stays gone', () => {
    const base = point('M1', [reading])
    const mine = point('M1', []) // this device took the reading back (↶)
    const theirs = point('M1 Nord', [reading]) // another device renamed the point meanwhile
    expect(readingsOf(mergeWorkspace(json(base), json(mine), json(theirs)))).toEqual([])
  })

  it.fails('an undone reading stays gone when the server copy has its keys re-sorted', () => {
    const base = point('M1', [reading]) // the ancestor: the blob this device pushed
    const mine = point('M1', [])
    const theirs = jsonb(point('M1 Nord', [reading])) as Blob // the same state, as JSONB hands it back
    expect(readingsOf(mergeWorkspace(json(base), json(mine), json(theirs)))).toEqual([])
  })

  it('control: with the same key order on the server, a reading whose answer was lost is in the history one time', () => {
    const base = point('M1', [])
    const mine = point('M1', [reading])
    const theirs = point('M1 Nord', [reading])
    expect(readingsOf(mergeWorkspace(json(base), json(mine), json(theirs)))).toHaveLength(1)
  })

  it.fails('a reading whose answer was lost is in the history one time, not two, when the server copy has its keys re-sorted', () => {
    const base = point('M1', []) // the push of the reading was stored, its answer was lost
    const mine = point('M1', [reading])
    const theirs = jsonb(point('M1 Nord', [reading])) as Blob // the server holds it; another device renamed the point
    expect(readingsOf(mergeWorkspace(json(base), json(mine), json(theirs)))).toHaveLength(1)
  })
})

describe('a Tafel line and the key order of its fields', () => {
  // A problem line with a Stichwort, as boardForm · putLine builds it: { id, text, trend, tag }.
  // JSONB hands back { id, tag, text, trend }: every line with a Stichwort is concerned.
  const page = (lines: unknown[], t?: Record<string, number>) => ({
    objects: [{ id: 'pg1', sheet: { planId: 'tafel', anno: { id: 'pg1', kind: 'form', x: 0, y: 0, form: {
      v: 1, tpl: { id: 'tpl', version: 1, title: 'Seite' }, page: PAGE, at: '2026-07-06T10:00:00.000Z',
      values: { quad: { lines: { box: lines } }, txt: { fields: { f1: 'x' } } }, ...(t ? { t } : {}),
    } } } }],
  })
  const line = (text: string) => ({ id: 'l1', text, trend: 'up', tag: 'Gas' })
  const merged = (base: Blob, mine: Blob, theirs: Blob) => {
    const conflicts: string[] = []
    const out = mergeWorkspace(json(base), json(mine), json(theirs), undefined, undefined, { onFormConflict: (c) => conflicts.push(c.key) })
    const form = (out.objects as { sheet: { anno: { form: { values: { quad: { lines: { box: { text: string }[] } } } } } } }[])[0].sheet.anno.form
    return { text: form.values.quad.lines.box[0]?.text, conflicts }
  }

  it('control: only the other device changed the line – its text stands, no conflict row', () => {
    const base = page([line('Rauch')], { 'l|quad|box|l1': 5 })
    const mine = { ...page([line('Rauch')], { 'l|quad|box|l1': 5, 'f|txt|f1': 9 }) } // this device wrote another cell
    const theirs = page([line('Rauch im Keller')], { 'l|quad|box|l1': 5 }) // …the other one corrected the line, same stamp (clock of the cell kept)
    expect(merged(base, mine, theirs)).toEqual({ text: 'Rauch im Keller', conflicts: [] })
  })

  // green: in this direction the re-sorted line is the one that changed, so the false «changed» does no harm
  it('only the other device changed the line, the server copy has its keys re-sorted – its text stands, no conflict row', () => {
    const base = page([line('Rauch')], { 'l|quad|box|l1': 5 })
    const mine = { ...page([line('Rauch')], { 'l|quad|box|l1': 5, 'f|txt|f1': 9 }) }
    const theirs = jsonb(page([line('Rauch im Keller')], { 'l|quad|box|l1': 5 })) as Blob
    expect(merged(base, mine, theirs)).toEqual({ text: 'Rauch im Keller', conflicts: [] })
  })

  it('control: this device changed the line, the other one another cell – no conflict row', () => {
    const base = page([line('Rauch')], { 'l|quad|box|l1': 5 })
    const mine = page([line('Rauch im Keller')], { 'l|quad|box|l1': 9 })
    const theirs = page([line('Rauch')], { 'l|quad|box|l1': 5, 'f|txt|f1': 8 })
    ;(theirs.objects[0].sheet.anno.form.values.txt.fields as { f1: string }).f1 = 'y'
    expect(merged(base, mine, theirs)).toEqual({ text: 'Rauch im Keller', conflicts: [] })
  })

  it.fails('this device changed the line, the other one another cell, the server copy has its keys re-sorted – no conflict row', () => {
    const base = page([line('Rauch')], { 'l|quad|box|l1': 5 })
    const mine = page([line('Rauch im Keller')], { 'l|quad|box|l1': 9 })
    const other = page([line('Rauch')], { 'l|quad|box|l1': 5, 'f|txt|f1': 8 })
    ;(other.objects[0].sheet.anno.form.values.txt.fields as { f1: string }).f1 = 'y'
    expect(merged(base, mine, jsonb(other) as Blob)).toEqual({ text: 'Rauch im Keller', conflicts: [] })
  })

  // The stamp of this device's edit is OLDER than the stamp the line had. The line is in this
  // device's key order in the ancestor, so this device wrote it last and the stamp 5 is its own:
  // its estimate of the server clock stepped back between its two edits (lib/serverClock). Only
  // this device changed the line, so its text must stand whatever the stamps say.
  const behind = () => {
    const base = page([line('Rauch')], { 'l|quad|box|l1': 5 })
    const mine = page([line('Rauch im Keller')], { 'l|quad|box|l1': 3 })
    const other = page([line('Rauch')], { 'l|quad|box|l1': 5, 'f|txt|f1': 8 })
    ;(other.objects[0].sheet.anno.form.values.txt.fields as { f1: string }).f1 = 'y'
    return { base, mine, other }
  }

  it('control: this device changed the line with a clock that stepped back – its text stands', () => {
    const { base, mine, other } = behind()
    expect(merged(base, mine, other).text).toBe('Rauch im Keller')
  })

  it.fails('this device changed the line with a clock that stepped back, the server copy has its keys re-sorted – its text stands', () => {
    const { base, mine, other } = behind()
    expect(merged(base, mine, jsonb(other) as Blob).text).toBe('Rauch im Keller')
  })
})

describe('a hose that follows a vehicle by GPS and the key order of its fields', () => {
  // lib/gpsReturn · followerOnlyChange: «a hand's change beats a machine-only change», no conflict row
  const hose = (coords: number[][], lastSafe: number[], color: string) => ({
    objects: [{ id: 'd1', drawing: {
      id: 'd1', kind: 'line', coords, color,
      startAttachment: { target: { kind: 'object', id: 'v1', live: true }, routing: 'direct', gps: { state: 'continuous', confirmedAt: [7.5, 47.5], lastSafe } },
    } }],
  })
  const merged = (base: Blob, mine: Blob, theirs: Blob) => {
    const conflicts: string[] = []
    const out = mergeWorkspace(json(base), json(mine), json(theirs), undefined, undefined, { onFormConflict: (c) => conflicts.push(c.key) })
    const d = (out.objects as { drawing: { coords: number[][]; color: string } }[])[0].drawing
    return { coords: d.coords, color: d.color, conflicts }
  }
  const base = hose([[7.5, 47.5], [7.6, 47.6]], [7.6, 47.6], '#f00')
  const mine = hose([[7.5, 47.5]], [7.6, 47.6], '#00f') // a hand cut the line back and recoloured it
  const follower = hose([[7.5, 47.5], [7.6, 47.6], [7.7, 47.7]], [7.7, 47.7], '#f00') // the other device's follower traced on

  it('control: the hand\'s change stands whole and no conflict row is written', () => {
    expect(merged(base, mine, follower)).toEqual({ coords: [[7.5, 47.5]], color: '#00f', conflicts: [] })
  })

  it.fails('the hand\'s change stands whole and no conflict row is written when the server copy has its keys re-sorted', () => {
    expect(merged(base, mine, jsonb(follower) as Blob)).toEqual({ coords: [[7.5, 47.5]], color: '#00f', conflicts: [] })
  })
})
