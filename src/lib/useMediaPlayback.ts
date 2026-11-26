import { useEffect, useRef } from 'react'

/**
 * The ref for a media element that stays on the given speed and sound, for a player that draws
 * its own bar instead of the native controls. UebenPlayer:
 * `const videoRef = useMediaPlayback<HTMLVideoElement>(rate, muted)`, then `<video ref={videoRef}>`
 * – a `…Ref` name, so the React Compiler reads it as a ref. It sets both when a value changes; a
 * new `src` on the same element keeps them.
 */
export function useMediaPlayback<T extends HTMLMediaElement>(rate: number, muted: boolean) {
  const media = useRef<T>(null)
  useEffect(() => {
    const m = media.current
    if (!m) return
    m.playbackRate = rate
    m.muted = muted
  }, [rate, muted])
  return media
}
