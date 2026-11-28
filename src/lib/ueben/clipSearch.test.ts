import { describe, expect, it } from 'vitest'
import { parseManifest } from './clips'
import { parseVtt, searchClips } from './clipSearch'

const vtt = `WEBVTT

1
00:00:06.700 --> 00:00:11.300
Die Seite <b>Trupps</b> öffnest du links.

2
00:01:02.300 --> 00:01:11.800
<b>Eingangsdruck</b> und <b>Funkkanal</b> stehen schon
auf den Werten deiner Feuerwehr.
`

const manifest = parseManifest({
  chapters: [
    { n: 1, title: 'Wasser', clips: [{ id: 'wasser-zubring', n: 1, title: 'Die Zubringerleitung', video: 'a.mp4', dur: 90, steps: [] }] },
    { n: 2, title: 'Trupps', clips: [
      { id: 'trupps-anmelden', n: 1, title: 'Trupp anmelden', video: 'b.mp4', dur: 94, steps: [] },
      { id: 'trupps-notfall', n: 2, title: 'Notfall', video: 'c.mp4', dur: 80, steps: [] },
    ] },
  ],
})

describe('clipSearch', () => {
  it('reads our WebVTT: start in seconds, markup gone, lines joined', () => {
    expect(parseVtt(vtt)).toEqual([
      { t: 6.7, text: 'Die Seite Trupps öffnest du links.' },
      { t: 62.3, text: 'Eingangsdruck und Funkkanal stehen schon auf den Werten deiner Feuerwehr.' },
    ])
  })

  it('finds a spoken word and starts at its sentence; a title hit starts at 0; one hit per clip', () => {
    const texts = new Map([['trupps-anmelden', parseVtt(vtt)]])
    expect(searchClips(manifest, texts, 'funkkanal').map((h) => [h.clip.id, h.at])).toEqual([['trupps-anmelden', 62.3]])
    expect(searchClips(manifest, texts, 'Zubringer')).toEqual([{ clip: manifest.chapters[0].clips[0], at: 0 }])
    expect(searchClips(manifest, texts, 'trupp').map((h) => h.clip.id)).toEqual(['trupps-anmelden'])
  })

  it('is umlaut-neutral and finds nothing for an empty query', () => {
    const texts = new Map([['trupps-anmelden', parseVtt(vtt)]])
    expect(searchClips(manifest, texts, 'oeffnest')).toHaveLength(1)
    expect(searchClips(manifest, texts, '  ')).toEqual([])
  })
})
