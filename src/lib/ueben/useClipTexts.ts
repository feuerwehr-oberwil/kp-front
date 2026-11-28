// «Üben» player: the spoken sentences of every clip, for the search (clipSearch). UebenPlayer
// calls `useClipTexts(base, manifest, wanted)` with `wanted` true once the search field is used, so
// a member who never searches never loads the subtitle files. One fetch per clip's .vtt, all at
// once; a file that fails only leaves its clip findable by title.

import { useEffect, useState } from 'react'
import { allClips, clipUrl, type ClipManifest } from './clips'
import { parseVtt, type Cue } from './clipSearch'

/** The cues per clip id once loaded (empty until then). */
export function useClipTexts(base: string, manifest: ClipManifest | undefined, wanted: boolean): ReadonlyMap<string, readonly Cue[]> {
  const [texts, setTexts] = useState<ReadonlyMap<string, readonly Cue[]>>(new Map())
  useEffect(() => {
    if (!wanted || !manifest) return
    let live = true
    const withVtt = allClips(manifest).flatMap((c) => (c.vtt ? [{ id: c.id, url: clipUrl(base, c.vtt) }] : []))
    void Promise.all(withVtt.map(async ({ id, url }) => {
      try {
        const res = await fetch(url)
        return res.ok ? [id, parseVtt(await res.text())] as const : null
      } catch { return null }
    })).then((pairs) => {
      if (live) setTexts(new Map(pairs.filter((p) => p !== null)))
    })
    return () => { live = false }
  }, [base, manifest, wanted])
  return texts
}
