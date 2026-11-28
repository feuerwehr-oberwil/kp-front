import { describe, expect, it } from 'vitest'
import { neighbours, parseManifest, segments, startClip, ManifestError, type ClipManifest } from './clips'

const manifest: ClipManifest = parseManifest({
  chapters: [
    { n: 1, title: 'Tafel', clips: [
      { id: 'tafel-skizze', n: 1, title: 'Die Skizze', video: 'a.mp4', dur: 72, steps: [3, 20, 50] },
      { id: 'tafel-seiten', n: 2, title: 'Seiten ausfüllen', video: 'b.mp4', dur: 73, steps: [2] },
    ] },
    { n: 2, title: 'Trupps', clips: [{ id: 'trupps-anmelden', n: 1, title: 'Trupp anmelden', video: 'c.mp4', dur: 84, steps: [] }] },
  ],
})

describe('clips', () => {
  it('reads a chapter\'s optional section headings', () => {
    const m = parseManifest({ chapters: [{ n: 1, title: 'Start', sections: [{ title: 'Erste Schritte', from: 1 }], clips: [] }] })
    expect(m.chapters[0].sections).toEqual([{ title: 'Erste Schritte', from: 1 }])
    expect(manifest.chapters[0].sections).toBeUndefined()
    expect(() => parseManifest({ chapters: [{ n: 1, title: 'Start', sections: [{ title: 'X' }], clips: [] }] })).toThrow(ManifestError)
  })

  it('opens on the wanted clip, then its chapter for a merged-away id, then the first unseen one', () => {
    const seen = new Set(['tafel-skizze'])
    expect(startClip(manifest, seen, 'trupps-anmelden')?.id).toBe('trupps-anmelden')
    expect(startClip(manifest, seen, 'trupps-gone')?.id).toBe('trupps-anmelden')
    expect(startClip(manifest, seen)?.id).toBe('tafel-seiten')
    expect(startClip(manifest, new Set(['tafel-skizze', 'tafel-seiten', 'trupps-anmelden']))?.id).toBe('tafel-skizze')
  })

  it('steps across chapter ends to the next and previous clip', () => {
    expect(neighbours(manifest, 'tafel-seiten')).toMatchObject({ prev: { id: 'tafel-skizze' }, next: { id: 'trupps-anmelden' } })
    expect(neighbours(manifest, 'trupps-anmelden').next).toBeUndefined()
  })

  it('cuts the bar at the end of the intro and at each caption', () => {
    // the intro (0–3 s) is its own segment, so the first caption gets a mark
    expect(segments(manifest.chapters[0].clips[0])).toEqual([{ start: 0, end: 3 }, { start: 3, end: 20 }, { start: 20, end: 50 }, { start: 50, end: 72 }])
    expect(segments(manifest.chapters[1].clips[0])).toEqual([{ start: 0, end: 84 }])
    // a caption right at the start opens the bar – no sliver of an intro
    expect(segments({ steps: [0.4, 10], dur: 30 })).toEqual([{ start: 0, end: 10 }, { start: 10, end: 30 }])
  })

  it('refuses a manifest with a missing field, naming where', () => {
    expect(() => parseManifest({ chapters: [{ n: 1, title: 'Tafel', clips: [{ id: 'x', n: 1, title: 'X', dur: 3, steps: [] }] }] }))
      .toThrow(new ManifestError('chapters[0].clips[0].video: expected a string'))
  })
})
