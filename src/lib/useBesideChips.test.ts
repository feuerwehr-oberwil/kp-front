import { describe, expect, it } from 'vitest'
import { besideChips } from './useBesideChips'

describe('the action bar beside the chip row', () => {
  it('stays in the middle while the chips end before it', () => {
    expect(besideChips(590, 330, 400, 960)).toEqual({ shift: 0, raise: false })
  })
  it('moves right by what the chips reach into it', () => {
    expect(besideChips(590, 330, 518, 960)).toEqual({ shift: 101, raise: false })
  })
  it('goes one line up where the view bar leaves no room on the right', () => {
    expect(besideChips(512, 330, 518, 820)).toEqual({ shift: 0, raise: true })
  })
})
