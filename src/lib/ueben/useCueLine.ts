import { useEffect, useRef, useState } from 'react'

/**
 * The subtitle line of a player that draws its own captions. UebenPlayer:
 * `const [trackRef, cue] = useCueLine(subs)`, then `<track ref={trackRef} …>` inside the video and
 * `{cue && <p>{cueParts(cue).map(…)}</p>}` over it. `cue` is the text of the cue active now while
 * `subs` is on, else null. The track stays in 'hidden' mode, so the browser never paints a cue: its
 * renderer, re-armed on every render, left the previous cue standing beside the next one in WebKit
 * (owner, 27.11.2026). Only an iPhone's own full screen (the video alone) gets the browser's cues
 * while `subs` is on – it cannot show ours.
 */
export function useCueLine(subs: boolean) {
  const trackRef = useRef<HTMLTrackElement>(null)
  const [cue, setCue] = useState<string | null>(null)
  useEffect(() => {
    const el = trackRef.current
    const track = el?.track
    const video = el?.parentElement
    if (!track || !video) return
    track.mode = 'hidden'
    const read = () => setCue(activeCueText(track.activeCues))
    const nativeOn = () => { track.mode = subs ? 'showing' : 'hidden' }
    const nativeOff = () => { track.mode = 'hidden' }
    read()
    track.addEventListener('cuechange', read)
    video.addEventListener('webkitbeginfullscreen', nativeOn)
    video.addEventListener('webkitendfullscreen', nativeOff)
    return () => {
      track.removeEventListener('cuechange', read)
      video.removeEventListener('webkitbeginfullscreen', nativeOn)
      video.removeEventListener('webkitendfullscreen', nativeOff)
    }
  }, [subs])
  return [trackRef, subs ? cue : null] as const
}

/** The text of the latest active cue, or null – ONE line, also where two cues touch. */
export function activeCueText(cues: ArrayLike<TextTrackCue> | null): string | null {
  const last = cues && cues.length ? cues[cues.length - 1] : null
  return last && 'text' in last ? String(last.text) : null
}

/** A cue's text in parts: our captions mark words only with <b>…</b>; everything else is text. */
export function cueParts(text: string): { text: string; bold: boolean }[] {
  return text.split(/(<b>.*?<\/b>)/).filter(Boolean).map((part) =>
    part.startsWith('<b>') ? { text: part.slice(3, -4), bold: true } : { text: part, bold: false })
}
