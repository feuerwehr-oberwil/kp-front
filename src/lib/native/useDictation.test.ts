import { describe, expect, it } from 'vitest'
import { putIn } from './useDictation'

describe('putIn', () => {
  it('puts what was heard at the caret, with spaces only where words touch', () => {
    expect(putIn('', 0, 'Brand im Dachstock')).toEqual({ text: 'Brand im Dachstock', caret: 18 })
    expect(putIn('Rauch', 5, 'im Treppenhaus')).toEqual({ text: 'Rauch im Treppenhaus', caret: 20 })
    expect(putIn('Rauch gemeldet', 5, 'im Keller')).toEqual({ text: 'Rauch im Keller gemeldet', caret: 15 })
    expect(putIn('Rauch  gemeldet', 6, 'dicht')).toEqual({ text: 'Rauch dicht gemeldet', caret: 11 })
  })
})
