import { describe, expect, it } from 'vitest'
import { activeCueText, cueParts } from './useCueLine'

const cue = (text: string) => ({ text }) as unknown as TextTrackCue

describe('activeCueText', () => {
  it('shows one line where two cues touch: the later one', () => {
    expect(activeCueText([cue('Ein Tipp auf <b>Ton freigeben</b>.'), cue('Für dieses Video …')])).toBe('Für dieses Video …')
  })
  it('is null between cues', () => {
    expect(activeCueText([])).toBeNull()
    expect(activeCueText(null)).toBeNull()
  })
})

describe('cueParts', () => {
  it('marks the <b> words and keeps the rest as text', () => {
    expect(cueParts('Ein Tipp auf <b>Ton freigeben</b> gibt ihn frei.')).toEqual([
      { text: 'Ein Tipp auf ', bold: false },
      { text: 'Ton freigeben', bold: true },
      { text: ' gibt ihn frei.', bold: false },
    ])
  })
  it('never turns other markup into elements', () => {
    expect(cueParts('<i>x</i>')).toEqual([{ text: '<i>x</i>', bold: false }])
  })
})
