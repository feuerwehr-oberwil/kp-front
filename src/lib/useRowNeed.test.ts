import { describe, expect, it } from 'vitest'
import { rowNeed } from './useRowNeed'

describe('rowNeed', () => {
  it('adds the items, the gaps between them and both paddings, rounded up', () => {
    // French «Effacer · Maintenant · OK» in THE button, 8px gaps, the popover's 12px padding
    expect(rowNeed([84.4, 132.2, 57], '8px', '12px', '12px')).toBe(314)
  })

  it('has no gap for a single item and nothing for none', () => {
    expect(rowNeed([57], '8px', '12px', '12px')).toBe(81)
    expect(rowNeed([], '8px', '12px', '12px')).toBe(24)
  })

  it('counts a length that does not parse as 0 (a DOM without layout)', () => {
    expect(rowNeed([0, 0], 'normal', '', '')).toBe(0)
  })
})
