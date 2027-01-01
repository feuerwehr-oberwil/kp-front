import { describe, expect, it } from 'vitest'
import { followFacts, isHose, shortLineArrow } from './followLine'
import type { Drawing, Trupp } from '../types'

const line = (p: Partial<Drawing> = {}): Drawing => ({ id: 'l1', kind: 'line', coords: [[7, 47], [8, 48]], ...p })

describe('isHose', () => {
  it.each<[string, Partial<Drawing>, boolean]>([
    ['a bare stroke', {}, false],
    ['a numbered line', { lineNo: 1 }, true],
    ['a line with a name of its own', { label: 'Zubringer' }, true],
    ['a line with an end on something', { startAttachment: { target: { kind: 'object', id: 'tlf' }, routing: 'direct' } }, true],
    ['a Wand, whatever it carries', { role: 'wand', lineNo: 1 }, false],
    ['a Fläche', { kind: 'area', content: 'S' }, false],
  ])('%s', (_what, p, yes) => expect(isHose(line(p))).toBe(yes))
})

describe('followFacts', () => {
  const trupp = { id: 't1', name: 'Muster Anna', lineId: 'l1' } as Trupp

  it('names the Leitung, then device, storey and the Trupp on it', () => {
    expect(followFacts(line({ lineNo: 1, content: 'S', floorTag: 2, label: 'Nordseite' }), [trupp]))
      .toEqual({ title: 'Leitung 1', facts: ['Schaum', '2. OG', 'Muster A.', 'Nordseite'] })
  })
  it('says nothing twice, and only what is known', () => {
    expect(followFacts(line({ content: 'S' }), [])).toEqual({ title: 'Schaum', facts: [] })
  })
  it('takes the storey a Plan passes, and the plain person where no Trupp works', () => {
    expect(followFacts(line({ lineNo: 3, person: 'Beispiel Beat' }), [], 0)).toEqual({ title: 'Leitung 3', facts: ['EG', 'Beispiel B.'] })
  })
})

describe('shortLineArrow', () => {
  it('points the way the line was drawn, from its middle', () => {
    const east = shortLineArrow([[7, 47], [7.001, 47]], 64)
    expect(east?.deg).toBeCloseTo(90)
    expect(east?.at[0]).toBeCloseTo(7.0005, 6)
    expect(shortLineArrow([[7, 47.001], [7, 47]], 64)?.deg).toBeCloseTo(180)
  })
  it('hands over at the first whole zoom where the line is twice the gap long', () => {
    // 0.001° of longitude is 512 · 2^z / 360 000 px: 93.2 px at zoom 16, 186.4 px at 17
    expect(shortLineArrow([[7, 47], [7.001, 47]], 64)?.until).toBe(17)
  })
  it('has nothing to say about a line without length', () => expect(shortLineArrow([[7, 47], [7, 47]], 64)).toBeNull())
})
