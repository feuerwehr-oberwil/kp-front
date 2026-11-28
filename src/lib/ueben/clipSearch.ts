// «Üben» player: search over the clips – their titles and what the narrator says (the step
// sentences in each clip's WebVTT). UebenPlayer loads the sentences with useClipTexts once the
// search field is used, then calls `searchClips` per keystroke; a hit plays its clip from `at`.
//
// Pure module: no React, no DOM, so the site build (src/ueben-site) bundles it too.

import { matchesQuery, searchQuery } from '../search'
import { allClips, type Clip, type ClipManifest } from './clips'

/** One spoken sentence: where it starts in the clip (seconds) and its text, markup removed. */
export interface Cue { t: number; text: string }

/** The cues of one of OUR WebVTT files (scripts/ueben-publish.mjs · toVtt): blocks of an id line,
 *  a «00:00:06.700 --> …» line and the text, words marked only with <b>. */
export function parseVtt(vtt: string): Cue[] {
  const cues: Cue[] = []
  for (const block of vtt.replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.split('\n')
    const at = lines.findIndex((l) => l.includes('-->'))
    if (at < 0) continue
    const m = /^(\d+):(\d{2}):(\d{2})\.(\d{3})/.exec(lines[at].trim())
    if (!m) continue
    const text = lines.slice(at + 1).join(' ').replace(/<[^>]+>/g, '').trim()
    if (text) cues.push({ t: +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000, text })
  }
  return cues
}

/** A hit: the clip, where to start it, and the sentence that matched (absent = the title did). */
export interface ClipHit { clip: Clip; at: number; cue?: string }

/**
 * The clips that match `raw`, in watching order, one hit per clip: its first sentence that
 * matches, else its title (played from the start). Umlaut- and case-neutral like every search in
 * the app (lib/search). `texts` = the cues per clip id; a clip without them is matched by title.
 */
export function searchClips(m: ClipManifest, texts: ReadonlyMap<string, readonly Cue[]>, raw: string): ClipHit[] {
  const q = searchQuery(raw)
  if (!q) return []
  return allClips(m).flatMap((clip): ClipHit[] => {
    const cue = texts.get(clip.id)?.find((c) => matchesQuery(q, c.text))
    if (cue) return [{ clip, at: cue.t, cue: cue.text }]
    return matchesQuery(q, clip.title) ? [{ clip, at: 0 }] : []
  })
}
